import 'dart:math' as math;

import 'package:meta/meta.dart';

import '../pose/pose_analysis.dart';
import '../pose/pose_metrics.dart';
import 'bar_line_detector.dart';
import 'bar_line_tracker.dart';
import 'bar_speed_analysis.dart';
import 'gray_frame.dart';
import 'plate_detector.dart';
import 'plate_track_selector.dart';
import 'plate_tracker.dart';
import 'plate_ellipse_scale.dart';
import 'pose_bar_guide.dart';

/// What [BarSpeedSession.finish] concluded: an analysis, or why not (with the
/// best circle seen, to pre-place the user's marker).
typedef BarSpeedSessionResult = ({
  BarSpeedAnalysis? analysis,
  int? lostAtMs,
  PlateCircle? suggestion,
  BarLineCandidate? barSuggestion,
  Map<String, Object?> diagnostics,

  /// Nothing was believable: the first reading that was rejected (its
  /// reason in `diagnostics.rejectedWhy`), to show what was followed.
  BarSpeedAnalysis? rejectedReading,
});

/// A bar line being followed, and the heights of its two ends over time.
class _Line {
  _Line(this.line, this.tracker) {
    final (l, r) = tracker.seedSamples;
    left.add(l);
    right.add(r);
  }
  final BarLineCandidate line;
  BarLineTracker tracker;
  final left = <PlateSample>[];
  final right = <PlateSample>[];
  int? lostAt;
  bool pruned = false;

  /// Lost while moving: searched for again since then (ms).
  int? searchingSince;
  int recoveries = 0;
}

/// The work of one bar speed run, frame by frame (pure: runs in the app's
/// worker isolate, in tests, and in the replay harness on real videos).
///
/// - Manual plate ([seed]): one tracker on the marked plate.
/// - Manual bar ([barSeed]): one tracker on each marked bar end.
/// - Auto: on the first frame (then every [_retryEvery] frames, [_maxAttempts]
///   times) plate-sized circles AND long horizontal lines are looked for;
///   every circle and both ends of every line are tracked. [finish] keeps
///   what moved: a plate (side view, scale = its diameter) or a bar whose
///   two ends moved together (front / back view, plates edge-on, scale = the
///   bar's length, tilt measured).
class BarSpeedSession {
  BarSpeedSession({
    this.seed,
    this.barSeed,
    required this.plateDiameterM,
    this.barLengthM = BarSpeedAnalysis.defaultBarLengthM,
    this.pose,
    this.expectedReps,
    this.bench = false,
  });

  /// A bench press: the weight hides the hands, so plates are judged by
  /// where the lifter lies, not by their wrists (see `PoseBarGuide.benchFit`).
  final bool bench;

  final PlateCircle? seed;
  final BarLineCandidate? barSeed;
  final double plateDiameterM;
  final double barLengthM;

  /// The lifter's keypoints over the video, when known: the bar is the thing
  /// moving with their hands (see `PoseBarGuide`).
  final List<PoseFrame>? pose;

  /// The reps the athlete logged for the set, when known: with the reps the
  /// keypoints count, it picks between readings that are all plausible.
  final int? expectedReps;

  /// Readings compared at most when a rep count is known (a plate reading
  /// measures its rim: ~0.5 s each).
  static const _maxReadings = 3;

  bool get _manual => seed != null || barSeed != null;

  static const _retryEvery = 15;
  static const _maxAttempts = 6;
  static const _maxCandidates = 6;
  static const _maxLines = 4;

  /// A bar seen from the front fills the frame: prefer it over circles
  /// (a head or a ring moving with the squat is round too).
  static const _frontBarMinLength = 0.45;

  final _trackers = <PlateTracker>[];
  final _tracks = <List<PlateSample>>[];
  final _starts = <PlateCircle>[];
  final _lostAt = <int?>[];
  final _pruned = <bool>[];
  final _lines = <_Line>[];
  final _candidates = <Map<String, Object?>>[];
  final _lineCandidates = <Map<String, Object?>>[];
  int _frames = 0, _attempts = 0, _detectMs = 0;
  int? _startMs, _firstMs;
  int _width = 0, _height = 0;
  final _watch = Stopwatch()..start();

  /// A sparse copy of the frames (every [_keepStride]th, at most
  /// [_maxKept], thinned by half when full) to find the plate's rim around
  /// the chosen track at the end.
  final _kept = <GrayFrame>[];
  int _keepStride = 6;
  static const _maxKept = 90;

  /// The tracked circle is "clearly smaller" than the rim found around it
  /// below this ratio.
  static const rimOverCircle = 0.8;
  PoseBarGuide? _guide;

  /// The samples of every plate candidate (replay / research).
  @visibleForTesting
  List<List<PlateSample>> get debugPlateTracks => _tracks;

  bool get _started => _trackers.isNotEmpty || _lines.isNotEmpty;

  bool get isDone => _started
      ? _lostAt.every((t) => t != null) && _lines.every((l) => l.lostAt != null)
      : (_manual ? _frames >= 1 : _attempts >= _maxAttempts);

  void add(GrayFrame frame) {
    _frames++;
    _firstMs ??= frame.tMs;
    _width = frame.width;
    _height = frame.height;
    if (!_started) {
      _begin(frame);
      return;
    }
    if (pose != null && _frames % _keepStride == 0) {
      // Same pixels, without the half-size copies the trackers cached on it.
      _kept.add(
        GrayFrame(
          tMs: frame.tMs,
          width: frame.width,
          height: frame.height,
          pixels: frame.pixels,
        ),
      );
      if (_kept.length > _maxKept) {
        for (var k = _kept.length - 1; k >= 0; k -= 2) {
          _kept.removeAt(k);
        }
        _keepStride *= 2;
      }
    }
    if (!_manual && _frames % _slowCheckEvery == 0) _markSlow();
    final skip = _frames % _slowStride != 0;
    for (var i = 0; i < _trackers.length; i++) {
      if (_lostAt[i] != null ||
          _searchingSince.containsKey(i) ||
          (_pruned[i] && skip)) {
        continue;
      }
      final before = _tracks[i].last;
      final sample = _trackers[i].track(frame);
      _tracks[i].add(sample);
      // Back to every frame as soon as it moves.
      if (_pruned[i] &&
          (sample.y - before.y).abs() > 0.05 * _trackers[i].radiusPx) {
        _pruned[i] = false;
      }
      if (_trackers[i].isLost) {
        final last = _tracks[i].lastWhere((s) => s.found);
        // A plate that was moving is searched for again (it blurs or spins
        // in a fast pull: the template stops matching); a still one is done.
        if (_moved(i)) {
          _searchingSince[i] = last.tMs;
        } else {
          _lostAt[i] = last.tMs;
        }
      }
    }
    _recover(frame);
    for (final l in _lines) {
      if (l.lostAt != null || l.searchingSince != null || (l.pruned && skip)) {
        continue;
      }
      final before = l.left.last.y;
      final (left, right) = l.tracker.track(frame);
      l.left.add(left);
      l.right.add(right);
      if (l.pruned && (left.y - before).abs() > 1) l.pruned = false;
      if (l.tracker.isLost) {
        final last = l.left.lastWhere((s) => s.found).tMs;
        // A bar that was moving is searched for again (like a plate).
        if (_barTravel(l) >= _lineRecoverMinTravelPx) {
          l.searchingSince = last;
        } else {
          l.lostAt = last;
        }
      }
    }
    _recoverLines(frame);
  }

  static const _lineRecoverMinTravelPx = 10.0;

  /// Lost moving bar lines: every 3rd frame for [recoverWindowMs], the
  /// longest-line detector; a line about as long, over the same part of the
  /// picture, nearest the height the hands took the bar to (else where it
  /// was lost), resumes the track.
  void _recoverLines(GrayFrame frame) {
    final searching = [
      for (final l in _lines)
        if (l.searchingSince != null) l,
    ];
    if (searching.isEmpty) return;
    for (final l in searching) {
      if (frame.tMs - l.searchingSince! > recoverWindowMs ||
          l.recoveries >= maxRecoveries) {
        l.lostAt = l.searchingSince;
        l.searchingSince = null;
      }
    }
    if (_frames % _recoverEvery != 0 ||
        _lines.every((l) => l.searchingSince == null)) {
      return;
    }
    _ensureLiveGuide(frame);
    final aspect = frame.width / frame.height;
    final found = BarLineDetector.detect(frame, maxCandidates: _maxLines);
    for (final l in _lines) {
      final since = l.searchingSince;
      if (since == null) continue;
      final lastL = l.left.lastWhere((s) => s.found);
      final lastR = l.right.lastWhere((s) => s.found);
      var y = (lastL.y + lastR.y) / 2;
      final g = _liveGuide;
      final then = g?.handsAt(since), now = g?.handsAt(frame.tMs);
      final guided = then != null && now != null;
      if (guided) y += now.$2 - then.$2;
      final length = l.line.lengthOf(aspect);
      final cx = (l.line.x1 + l.line.x2) / 2;
      BarLineCandidate? best;
      var bestD = (guided ? 0.06 : 0.1) * frame.height;
      for (final c in found) {
        final ratio = c.lengthOf(aspect) / length;
        if (ratio < 0.75 || ratio > 1.3) continue;
        if (((c.x1 + c.x2) / 2 - cx).abs() > 0.15) continue;
        final d = ((c.y1 + c.y2) / 2 * frame.height - y).abs();
        if (d < bestD) (best, bestD) = (c, d);
      }
      if (best == null) continue;
      try {
        // Same ends as before (the scale is the first line's length).
        final t = BarLineTracker.start(
          frame,
          BarLineCandidate(
            x1: l.line.x1,
            y1: best.y1,
            x2: l.line.x2,
            y2: best.y2,
            score: best.score,
          ),
        );
        l.tracker = t;
        final (a, b) = t.seedSamples;
        l.left.add(a);
        l.right.add(b);
        l.searchingSince = null;
        l.recoveries++;
      } on ArgumentError {
        // No ridge under it after all: keep searching.
      }
    }
  }

  void _ensureLiveGuide(GrayFrame frame) {
    if (_liveGuideTried) return;
    _liveGuideTried = true;
    if (pose case final p?) {
      _liveGuide = PoseBarGuide.of(p, width: frame.width, height: frame.height);
    }
  }

  void _begin(GrayFrame frame) {
    if (_manual) {
      if (_frames > 1) return; // the marked frame was unusable
      if (seed case final s?) _startOn(frame, s);
      if (barSeed case final b?) {
        _startLine(frame, b);
        _startEnds(frame, b);
      }
      return;
    }
    if ((_frames - 1) % _retryEvery != 0 || _attempts >= _maxAttempts) return;
    _attempts++;
    final w = Stopwatch()..start();
    final circles = PlateDetector.detect(frame, maxCandidates: _maxCandidates);
    final lines = BarLineDetector.detect(frame, maxCandidates: _maxLines);
    _detectMs += w.elapsedMilliseconds;
    for (final c in circles) {
      _candidates.add({...c.toJson(), 'atMs': frame.tMs});
      _startOn(frame, c.circle);
    }
    for (final l in lines) {
      _lineCandidates.add({...l.toJson(), 'atMs': frame.tMs});
      _startLine(frame, l);
    }
  }

  /// Lost tracks being searched for again: index → when last seen (ms).
  final _searchingSince = <int, int>{};
  final _recoveries = <int, int>{};
  PoseBarGuide? _liveGuide;
  bool _liveGuideTried = false;

  /// How long a lost plate is searched for, and on which frames.
  static const recoverWindowMs = 1500;
  static const _recoverEvery = 3;

  bool _moved(int i) =>
      PlateTrack(
        start: _starts[i],
        radiusPx: _trackers[i].radiusPx,
        samples: _tracks[i],
      ).verticalTravelPx >=
      _trackers[i].radiusPx;

  /// Circles of the lost plate's size, nearest to where it should be now:
  /// the hands' displacement since it was last seen (keypoints), else where
  /// it was. The circle detector doesn't care how the plate is turned.
  void _recover(GrayFrame frame) {
    if (_searchingSince.isEmpty) return;
    for (final e in _searchingSince.entries.toList()) {
      if (frame.tMs - e.value > recoverWindowMs ||
          (_recoveries[e.key] ?? 0) >= maxRecoveries) {
        _searchingSince.remove(e.key);
        _lostAt[e.key] = e.value;
      }
    }
    if (_searchingSince.isEmpty || _frames % _recoverEvery != 0) return;
    _ensureLiveGuide(frame);
    final circles = PlateDetector.detect(frame, maxCandidates: _maxCandidates);
    for (final e in _searchingSince.entries.toList()) {
      final i = e.key;
      final r0 = _starts[i].radius;
      final last = _tracks[i].lastWhere((s) => s.found);
      var (px, py) = (last.x, last.y);
      final g = _liveGuide;
      final then = g?.handsAt(last.tMs), now = g?.handsAt(frame.tMs);
      final guided = then != null && now != null;
      if (guided) {
        px += now.$1 - then.$1;
        py += now.$2 - then.$2;
      }
      PlateCircle? best;
      var bestD =
          (guided ? recoverRadiiGuided : recoverRadii) * r0 * frame.width;
      for (final c in circles) {
        final ratio = c.circle.radius / r0;
        if (ratio < 0.7 || ratio > 1.4) continue;
        final d = math.sqrt(
          math.pow(c.circle.cx * frame.width - px, 2) +
              math.pow(c.circle.cy * frame.height - py, 2),
        );
        if (d < bestD) (best, bestD) = (c.circle, d);
      }
      if (best == null) continue;
      try {
        final t = PlateTracker.start(
          frame,
          PlateCircle(cx: best.cx, cy: best.cy, radius: r0),
        );
        _trackers[i] = t;
        _tracks[i].add(t.seedSample);
        _searchingSince.remove(i);
        _recoveries[i] = (_recoveries[i] ?? 0) + 1;
      } on ArgumentError {
        // At the frame's edge: try again on a later frame.
      }
    }
  }

  /// How far (in plate radii) from where it should be a plate may be found
  /// again: where the hands took it (keypoints), else where it was lost. Wider
  /// let tracks hop from plate to plate (9 resumes on one snatch).
  static const recoverRadiiGuided = 3.0, recoverRadii = 5.0;
  static const maxRecoveries = 8;

  void _startOn(GrayFrame frame, PlateCircle circle) {
    try {
      final t = PlateTracker.start(frame, circle);
      _trackers.add(t);
      _tracks.add([t.seedSample]);
      _starts.add(circle);
      _lostAt.add(null);
      _pruned.add(false);
      _startMs ??= frame.tMs;
    } on ArgumentError {
      // Too small / on the edge: not trackable.
    }
  }

  /// The marked bar ends also followed as points (a patch each, like a
  /// plate): the ridge tracker needs a thin bar under the line, which an
  /// oblique view across the plate and the arms doesn't show (video 800).
  void _startEnds(GrayFrame frame, BarLineCandidate b) {
    final before = _trackers.length;
    _startOn(frame, PlateCircle(cx: b.x1, cy: b.y1, radius: endPatchRadius));
    _startOn(frame, PlateCircle(cx: b.x2, cy: b.y2, radius: endPatchRadius));
    if (_trackers.length == before + 2) _ends = (before, before + 1);
  }

  /// Patch radius around a marked bar end (fraction of the width).
  static const endPatchRadius = 0.035;
  (int, int)? _ends;

  /// A marked bar shorter than this share of its length measured with the
  /// body (torso ≈ 0.5 m) is seen at an angle (or isn't tip to tip): its
  /// length can't be the scale.
  static const minBarLengthShare = 0.6;
  static const torsoM = 0.5;

  /// A bench rep goes from the chest to the arms' length: ~0.2–0.5 m. More
  /// than [benchMaxRomM] is a plate seen smaller than it is (a hub), or
  /// another circle.
  static const benchMaxRomM = 0.55;

  static String? _benchRangeProblem(BarSpeedAnalysis a) {
    for (final (i, r) in a.reps.indexed) {
      if (r.romM > benchMaxRomM) {
        return 'bench rep ${i + 1} range ${r.romM.toStringAsFixed(2)} m';
      }
    }
    return null;
  }

  void _startLine(GrayFrame frame, BarLineCandidate line) {
    try {
      _lines.add(_Line(line, BarLineTracker.start(frame, line)));
      _startMs ??= frame.tMs;
    } on ArgumentError {
      // Too short, or no ridge under it.
    }
  }

  BarSpeedSessionResult finish(Map<String, Object?> context) {
    final tracks = [
      for (var i = 0; i < _trackers.length; i++)
        PlateTrack(
          start: _starts[i],
          radiusPx: _trackers[i].radiusPx,
          samples: _tracks[i],
          stats: {
            ..._trackers[i].stats,
            if (_pruned[i]) 'slow': true,
            'recovered': ?_recoveries[i],
          },
        ),
    ];
    final aspect = _height == 0 ? 1.0 : _width / _height;
    final pose = this.pose;
    final guide = pose == null
        ? null
        : PoseBarGuide.of(pose, width: _width, height: _height);
    _guide = guide;
    final plateFits = [
      for (final t in tracks)
        bench ? guide?.benchFit(t.samples) : guide?.fit(t.samples),
    ];
    final lineFits = [
      for (final l in _lines)
        guide?.fit(
          PlateTrackSelector.mergePair(_end(l, true), _end(l, false)).centre,
        ),
    ];
    // Auto with a lifter who moves: only what moves with their hands can be
    // the bar (a plate on the rack, a light, another lifter can't).
    final handsGuided = !_manual && guide != null && guide.handsMove;
    final guided = handsGuided || (!_manual && guide != null && bench);
    bool plateOnBar(int i) => !guided || plateFits[i]!.onTheBar;
    bool lineOnBar(_Line l) =>
        !handsGuided || lineFits[_lines.indexOf(l)]!.onTheBar;
    final plateIndexes = [for (var i = 0; i < tracks.length; i++) i];
    final plateChoices = seed != null
        ? [if (plateIndexes.isNotEmpty) PlateTrackChoice(plateIndexes.first)]
        : barSeed != null
        ? const <PlateTrackChoice>[]
        : [
            for (final c in PlateTrackSelector.choices([
              for (final i in plateIndexes) tracks[i],
            ]))
              PlateTrackChoice(
                plateIndexes[c.primary],
                partner: c.partner == null ? null : plateIndexes[c.partner!],
              ),
          ].where((c) => plateOnBar(c.primary)).toList();
    if (guided) {
      plateChoices.sort(
        (a, b) =>
            plateFits[b.primary]!.merit.compareTo(plateFits[a.primary]!.merit),
      );
    }
    // Bars: both ends found, moving ≥ 8 cm (at the bar's own scale) and
    // together; most travel first.
    final barChoices = [
      for (final l in _lines)
        if (barSeed != null || (_barMoves(l, aspect) && lineOnBar(l))) l,
    ]..sort((a, b) => _barTravel(b).compareTo(_barTravel(a)));
    final barFirst =
        barChoices.isNotEmpty &&
        (plateChoices.isEmpty ||
            barChoices.first.line.lengthOf(aspect) >= _frontBarMinLength);

    final diagnostics = <String, Object?>{
      ...context,
      'mode': _manual ? 'manual' : 'auto',
      'frames': _frames,
      'frameSize': [_width, _height],
      'firstFrameMs': _firstMs,
      'detectAttempts': _attempts,
      'detectMs': _detectMs,
      'workerMs': _watch.elapsedMilliseconds,
      if (!_manual) 'candidates': _candidates,
      if (!_manual) 'lines': _lineCandidates,
      if (guide != null)
        'pose': {
          ...guide.toJson(),
          'plates': [for (final f in plateFits) f?.toJson()],
          'lines': [for (final f in lineFits) f?.toJson()],
          'guided': guided,
        },
      'tracks': [for (final t in tracks) t.summaryJson()],
      'barTracks': [
        for (final l in _lines)
          {
            ...l.line.toJson(),
            'travelPx': _r3(_barTravel(l)),
            'found': _r3(_end(l, true).foundFraction),
            'correlation': _r3(
              PlateTrackSelector.heightCorrelation(
                _end(l, true),
                _end(l, false),
              ),
            ),
            'lostAtMs': l.lostAt,
            if (l.recoveries > 0) 'recovered': l.recoveries,
            'slow': l.pruned,
            ...l.tracker.stats,
          },
      ],
    };
    var attempts = <(String, Object)>[
      if (barFirst) ...[for (final l in barChoices) ('bar', l)],
      for (final c in plateChoices) ('plate', c),
      if (!barFirst) ...[for (final l in barChoices) ('bar', l)],
    ];
    // With the lifter: what followed their hands longest and closest comes
    // first, plate or bar line alike — "a long line wins" picked a line lost
    // after 2 s over the near plate followed through a whole clean (795).
    if (guided) {
      PoseFit fitOf((String, Object) a) => a.$2 is _Line
          ? lineFits[_lines.indexOf(a.$2 as _Line)]!
          : plateFits[(a.$2 as PlateTrackChoice).primary]!;
      double coverage((String, Object) a) => fitOf(a).pairs * fitOf(a).merit;
      attempts = [...attempts]
        ..sort((a, b) => coverage(b).compareTo(coverage(a)));
    }
    // Marked bar ends: the ridge first, then the two points. Seen at an angle
    // (too short for a bar next to the lifter's body), the plate rim around
    // the nearer end gives the scale instead of the bar's length.
    final markedEnds = switch ((barSeed, _ends)) {
      (final _?, (final a, final b)) => (tracks[a], tracks[b]),
      _ => null,
    };
    final barTorsos = barSeed == null || guide == null
        ? null
        : barSeed!.lengthOf(aspect) * _width / guide.torsoPx;
    final oblique =
        barTorsos != null &&
        barTorsos < minBarLengthShare * barLengthM / torsoM;
    if (markedEnds != null) {
      attempts = oblique
          ? [('rim', markedEnds)]
          : [...attempts, ('ends', markedEnds)];
    }
    // Best reading first; one whose numbers can't be a barbell (a track that
    // slid onto something else) is skipped and recorded. When a rep count is
    // known (logged, or counted on the keypoints) the plausible readings are
    // compared and the one closest to it wins; order breaks ties. Never forced
    // to it: a logged count can be wrong, a rep can fail.
    final expected = _manual || (expectedReps ?? 0) <= 0 ? null : expectedReps;
    final poseReps = _manual || pose == null ? null : _poseRepCount(pose, _height == 0 ? null : _width / _height);
    final references = {?expected, ?poseReps};
    int gap(BarSpeedAnalysis a) => references.isEmpty
        ? 0
        : references.map((r) => (a.reps.length - r).abs()).reduce(math.min);
    final readings = <(BarSpeedAnalysis, int?)>[];
    BarSpeedAnalysis? firstRejected;
    final rejected = <Map<String, Object?>>[];
    for (final (kind, choice) in attempts) {
      final extra = <String, Object?>{
        if (rejected.isNotEmpty) 'rejected': [...rejected],
      };
      final BarSpeedAnalysis? analysis;
      final List<int> used;
      int? lineLost;
      if (choice is (PlateTrack, PlateTrack)) {
        used = [?_ends?.$1, ?_ends?.$2];
        analysis = kind == 'rim'
            ? _analyseNearEnd(choice, guide!, {
                ...diagnostics,
                ...extra,
                'barTorsos': _r3(barTorsos!),
              })
            : _analyseEnds(choice, aspect, {
                ...diagnostics,
                ...extra,
                'scale': 'bar',
              });
      } else if (choice is _Line) {
        used = const [];
        lineLost = choice.lostAt;
        analysis = _analyseBar(choice, aspect, {
          ...diagnostics,
          ...extra,
          'chosenLine': _lines.indexOf(choice),
          'scale': 'bar',
        });
      } else {
        final c = choice as PlateTrackChoice;
        used = [c.primary, ?c.partner];
        analysis = _analysePlate(tracks, c, {
          ...diagnostics,
          ...extra,
          'chosen': c.primary,
          'partner': c.partner,
          'scale': 'plate',
        });
      }
      final why = analysis == null
          ? (kind == 'rim'
                ? 'bar seen at an angle, no plate rim found'
                : 'under 1 s tracked')
          : analysis.implausibility ??
                (bench ? _benchRangeProblem(analysis) : null);
      if (why != null) {
        rejected.add({'kind': kind, 'tracks': used, 'why': why});
        if (analysis != null) {
          firstRejected ??= analysis.withDiagnostics({'rejectedWhy': why});
        }
        continue;
      }
      int? lostAtMs = lineLost;
      for (final i in used) {
        final t = _lostAt[i];
        if (t != null && (lostAtMs == null || t < lostAtMs)) lostAtMs = t;
      }
      readings.add((analysis!, lostAtMs));
      if (gap(analysis) == 0 || readings.length >= _maxReadings) break;
    }
    if (readings.isNotEmpty) {
      var (analysis, lostAtMs) = readings.first;
      for (final r in readings.skip(1)) {
        if (gap(r.$1) < gap(analysis)) (analysis, lostAtMs) = r;
      }
      if (references.isNotEmpty) {
        analysis = analysis.withDiagnostics({
          'repCheck': {
            'expected': expected,
            'pose': poseReps,
            'readings': [for (final r in readings) r.$1.reps.length],
          },
        });
      }
      return (
        analysis: analysis,
        lostAtMs: lostAtMs,
        suggestion: null,
        barSuggestion: null,
        rejectedReading: null,
        diagnostics: analysis.diagnostics ?? diagnostics,
      );
    }
    final best = plateChoices.isNotEmpty
        ? tracks[plateChoices.first.primary].start
        : (plateIndexes.isEmpty ? null : tracks[plateIndexes.first].start);
    // The longest line seen: where to put the bar handles if the user marks it.
    final lines = [..._lines]
      ..sort(
        (a, b) => b.line.lengthOf(aspect).compareTo(a.line.lengthOf(aspect)),
      );
    return (
      analysis: null,
      lostAtMs: null,
      suggestion: best,
      barSuggestion: lines.isEmpty ? null : lines.first.line,
      rejectedReading: firstRejected,
      diagnostics: {...diagnostics, 'rejected': rejected},
    );
  }

  /// Reps the keypoints count over the set (the "angles & tempo" count), or
  /// null when they find none.
  static int? _poseRepCount(List<PoseFrame> frames, double? aspectRatio) {
    if (frames.length < 3) return null;
    final n = PoseMetrics.summarize(
      frames,
      durationMs: frames.last.tMs - frames.first.tMs,
      aspectRatio: aspectRatio,
    ).reps.length;
    return n == 0 ? null : n;
  }

  static const _slowCheckEvery = 30;
  static const _slowStride = 3;

  /// Candidates that have barely moved so far (< ¼ of the travel that counts
  /// as moving) are followed on every 3rd frame only — the rack, the floor
  /// and the light are most of the work — and back on every frame as soon as
  /// they move. Never dropped: the bar can stay still for seconds while the
  /// athlete sets up (seen on a real snatch).
  void _markSlow() {
    final aspect = _height == 0 ? 1.0 : _width / _height;
    for (var i = 0; i < _trackers.length; i++) {
      if (_lostAt[i] != null || _pruned[i]) continue;
      final travel = PlateTrack(
        start: _starts[i],
        radiusPx: _trackers[i].radiusPx,
        samples: _tracks[i],
      ).verticalTravelPx;
      final need = PlateTrackSelector.minTravelRadii * _trackers[i].radiusPx;
      if (travel < need / 4) _pruned[i] = true;
    }
    for (final l in _lines) {
      if (l.lostAt != null || l.pruned) continue;
      final need = 0.08 / barLengthM * l.line.lengthOf(aspect) * _width;
      if (_barTravel(l) < need / 4) l.pruned = true;
    }
  }

  static double _r3(double v) => (v * 1000).roundToDouble() / 1000;

  PlateTrack _end(_Line l, bool left) => PlateTrack(
    start: PlateCircle(
      cx: left ? l.line.x1 : l.line.x2,
      cy: left ? l.line.y1 : l.line.y2,
      radius: 0,
    ),
    radiusPx: 1,
    samples: left ? l.left : l.right,
  );

  double _barTravel(_Line l) =>
      (_end(l, true).verticalTravelPx + _end(l, false).verticalTravelPx) / 2;

  bool _barMoves(_Line l, double aspect) {
    final a = _end(l, true), b = _end(l, false);
    if (a.foundFraction < PlateTrackSelector.minFound ||
        b.foundFraction < PlateTrackSelector.minFound) {
      return false;
    }
    final lengthPx = l.line.lengthOf(aspect) * _width;
    final minTravelPx = 0.08 / barLengthM * lengthPx;
    return _barTravel(l) >= minTravelPx &&
        PlateTrackSelector.heightCorrelation(a, b) >= 0.9;
  }

  BarSpeedAnalysis? _analysePlate(
    List<PlateTrack> tracks,
    PlateTrackChoice choice,
    Map<String, Object?> diagnostics,
  ) {
    final primary = tracks[choice.primary];
    final partnerIndex = choice.partner;
    var samples = primary.samples;
    List<(int, double)>? tilt;
    var radius = primary.radiusPx;
    double? barSpan;
    var seedCircle = primary.start;
    final rim = <String, Object?>{};
    // Side view: the tracked circle may be the hub, a sleeve end or a far
    // plate — measure the plate's rim (an ellipse when the camera is oblique)
    // around it, sized against the lifter's body.
    if (partnerIndex == null && _guide != null) {
      final g = _guide!;
      final e = PlateEllipseScale.around(
        _kept,
        primary.samples,
        torsoPx: g.torsoPx,
      );
      final circleTorsos = 2 * radius / g.torsoPx;
      rim.addAll({
        'rim': e?.toJson(),
        'circleTorsos': _r3(circleTorsos),
        if (e != null) 'rimTorsos': _r3(e.diameterPx / g.torsoPx),
      });
      // The circle itself when it is already the plate (measured on every
      // frame, tighter); the rim when the circle is clearly smaller (a hub,
      // a sleeve end: 800, 799).
      final useRim = e != null && 2 * radius < rimOverCircle * e.diameterPx;
      rim['rimUsed'] = useRim;
      if (useRim) radius = e.diameterPx / 2;
    }
    if (partnerIndex != null) {
      final partner = tracks[partnerIndex];
      final merged = PlateTrackSelector.mergePair(primary, partner);
      samples = merged.centre;
      tilt = merged.tilt;
      radius = (primary.radiusPx + partner.radiusPx) / 2;
      final a = primary.start, b = partner.start;
      barSpan = (a.cx - b.cx).abs();
      seedCircle = PlateCircle(
        cx: (a.cx + b.cx) / 2,
        cy: (a.cy + b.cy) / 2,
        radius: (a.radius + b.radius) / 2,
      );
    }
    return BarSpeedAnalysis.compute(
      samples: samples,
      radiusPx: radius,
      seed: seedCircle,
      seedMs: _startMs ?? 0,
      plateDiameterM: plateDiameterM,
      tiltSamples: tilt,
      view: partnerIndex == null ? 'side' : 'front',
      mode: _manual ? 'manual' : 'auto',
      frameAspect: _height == 0 ? null : _width / _height,
      barSpan: barSpan,
      diagnostics: {...diagnostics, ...rim},
    );
  }

  /// The marked ends followed as points, scale = the bar's length.
  BarSpeedAnalysis? _analyseEnds(
    (PlateTrack, PlateTrack) ends,
    double aspect,
    Map<String, Object?> diagnostics,
  ) {
    final b = barSeed!;
    final merged = PlateTrackSelector.mergePair(ends.$1, ends.$2);
    final length = b.lengthOf(aspect);
    return BarSpeedAnalysis.compute(
      samples: merged.centre,
      radiusPx: length * _width / 2,
      seed: PlateCircle(
        cx: (b.x1 + b.x2) / 2,
        cy: (b.y1 + b.y2) / 2,
        radius: length / 2,
      ),
      seedMs: _startMs ?? 0,
      plateDiameterM: barLengthM,
      tiltSamples: merged.tilt,
      view: 'front',
      mode: 'manual',
      frameAspect: aspect,
      barSpan: (b.x2 - b.x1).abs(),
      scaleSource: 'bar',
      diagnostics: {...diagnostics, 'barLine': b.toJson(), 'barEnds': 'points'},
    );
  }

  /// A bar marked at an angle: the end nearer the camera (the bigger plate
  /// rim around it), measured like a plate seen from the side.
  BarSpeedAnalysis? _analyseNearEnd(
    (PlateTrack, PlateTrack) ends,
    PoseBarGuide guide,
    Map<String, Object?> diagnostics,
  ) {
    PlateTrack? end;
    PlateEllipse? rim;
    for (final t in [ends.$1, ends.$2]) {
      final e = PlateEllipseScale.around(
        _kept,
        t.samples,
        torsoPx: guide.torsoPx,
      );
      if (e != null && (rim == null || e.diameterPx > rim.diameterPx)) {
        (end, rim) = (t, e);
      }
    }
    if (end == null || rim == null) return null;
    return BarSpeedAnalysis.compute(
      samples: end.samples,
      radiusPx: rim.diameterPx / 2,
      seed: PlateCircle(
        cx: end.start.cx + rim.dx / _width,
        cy: end.start.cy + rim.dy / _height,
        radius: rim.diameterPx / 2 / _width,
      ),
      seedMs: _startMs ?? 0,
      plateDiameterM: plateDiameterM,
      view: 'side',
      mode: 'manual',
      frameAspect: _height == 0 ? null : _width / _height,
      diagnostics: {
        ...diagnostics,
        'barLine': barSeed!.toJson(),
        'barEnds': 'nearEnd',
        'rim': rim.toJson(),
        'rimTorsos': _r3(rim.diameterPx / guide.torsoPx),
        'scale': 'plate',
      },
    );
  }

  /// Scale = the bar's length: its detected (or marked) ends are
  /// [barLengthM] apart. Expressed as a "plate" of that diameter so the maths
  /// (and a later rescale) are the same.
  BarSpeedAnalysis? _analyseBar(
    _Line l,
    double aspect,
    Map<String, Object?> diagnostics,
  ) {
    final merged = PlateTrackSelector.mergePair(_end(l, true), _end(l, false));
    final length = l.line.lengthOf(aspect); // fraction of the width
    final lengthPx = length * _width;
    return BarSpeedAnalysis.compute(
      samples: merged.centre,
      radiusPx: lengthPx / 2,
      seed: PlateCircle(
        cx: (l.line.x1 + l.line.x2) / 2,
        cy: (l.line.y1 + l.line.y2) / 2,
        radius: length / 2,
      ),
      seedMs: _startMs ?? 0,
      plateDiameterM: barLengthM,
      tiltSamples: merged.tilt,
      view: 'front',
      mode: _manual ? 'manual' : 'auto',
      frameAspect: aspect,
      barSpan: math.max(0, l.line.x2 - l.line.x1),
      scaleSource: 'bar',
      diagnostics: {...diagnostics, 'barLine': l.line.toJson()},
    );
  }
}
