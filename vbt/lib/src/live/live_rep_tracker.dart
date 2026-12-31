import 'dart:math' as math;

import 'package:meta/meta.dart';

enum LiveRepEventType {
  /// The athlete has clearly reversed out of the bottom ([LiveRepEvent.atMs] =
  /// the lowest instant).
  bottom,

  /// ~45 % of the way back up: the earliest moment a concentric fault
  /// (hips shooting up, chest dropping) can be judged and still be useful.
  midConcentric,

  /// The rep is finished ([LiveRepEvent.atMs] = the highest instant).
  top,
}

@immutable
class LiveRepEvent {
  const LiveRepEvent({
    required this.type,
    required this.tMs,
    required this.atMs,
    required this.rep,
    this.eccentricStartMs,
    this.bottomMs,
    this.rom,
    this.bestRom,
  });

  final LiveRepEventType type;

  /// When the tracker noticed (the frame that triggered the event).
  final int tMs;

  /// The instant the event refers to (the turning point).
  final int atMs;

  /// 1-based rep number.
  final int rep;
  final int? eccentricStartMs;
  final int? bottomMs;

  /// Range of motion of this rep (torso lengths), on [LiveRepEventType.top].
  final double? rom;
  final double? bestRom;

  @override
  String toString() => 'LiveRepEvent(${type.name} rep $rep at $atMs, t $tMs)';
}

enum _State { idle, eccentric, concentric, top }

/// Online rep phases from one height signal (torso lengths, up positive): hips
/// for squats/deadlifts, wrists for the bench. Zigzag with hysteresis like
/// `PoseSignal.turningPoints`, but frame by frame, so events come out while the
/// set is going on. Works whether the lift starts at the top (squat, bench) or
/// at the bottom (deadlift from the floor).
///
/// A rep ends either when the athlete starts the next descent, or when they
/// stall near the top for [stallMs] (so the last rep also gets its `top`).
class LiveRepTracker {
  LiveRepTracker({
    this.initialDelta = 0.2,
    this.minDelta = 0.12,
    this.stallMs = 350,
    this.smoothing = 0.5,
  });

  /// Movement needed to call a reversal before any rep was measured.
  final double initialDelta;

  /// Floor of the adaptive hysteresis (35 % of the best range of motion).
  final double minDelta;
  final int stallMs;

  /// EMA weight of the newest sample.
  final double smoothing;

  _State _state = _State.idle;
  double? _h;
  int _rep = 0;
  double? _bestRom;

  double _max = double.negativeInfinity, _min = double.infinity;
  int _maxT = 0, _minT = 0;

  /// Last time the height was within [_plateauEps] of the top: where a descent
  /// starts. The top itself may be seconds earlier (holding the bar).
  int _leftTopT = 0;
  static const _plateauEps = 0.05;

  /// Height and time of the last real progress up: the smoothed signal keeps
  /// creeping towards its plateau, so a new max only counts past [_stallEps].
  double _stallH = double.negativeInfinity;
  int _stallT = 0;
  static const _stallEps = 0.03;

  /// The standing height the current rep started from (null for a deadlift's
  /// first pull from the floor).
  double? _topRef;
  int? _eccStartMs;
  double? _bottomH;
  int? _bottomMs;
  bool _midSent = false;

  int get reps => _rep;

  /// Where the athlete is in the rep right now: `ready` (before the first move), `down`, `up`, `top` (held at the top).
  String get phase => switch (_state) {
    _State.idle => 'ready',
    _State.eccentric => 'down',
    _State.concentric => 'up',
    _State.top => 'top',
  };

  /// The set's own typical range of motion replaces the best one seen (which a
  /// stray movement can inflate) as the base of the hysteresis.
  void calibrate(double rom) => _bestRom = rom;

  double? get bestRom => _bestRom;

  double get _delta {
    final best = _bestRom;
    return best == null ? initialDelta : math.max(minDelta, best * 0.35);
  }

  /// Feeds one sample; null [height] (joint not seen) is skipped.
  List<LiveRepEvent> add(int tMs, double? height) {
    if (height == null) return const [];
    final prev = _h;
    final h = _h = prev == null ? height : prev + (height - prev) * smoothing;
    final out = <LiveRepEvent>[];
    final d = _delta;

    switch (_state) {
      case _State.idle:
        _track(tMs, h);
        if (h <= _max - d) {
          _startEccentric(_leftTopT, _max, tMs, h);
        } else if (h >= _min + d) {
          // Started from the bottom (a deadlift off the floor).
          _topRef = null;
          _eccStartMs = null;
          out.add(_bottom(tMs, _minT, _min, h));
        }
      case _State.eccentric:
        if (h < _min) {
          _min = h;
          _minT = tMs;
        }
        if (h >= _min + d) out.add(_bottom(tMs, _minT, _min, h));
      case _State.concentric:
        if (h > _max) {
          _max = h;
          _maxT = tMs;
        }
        if (h > _stallH + _stallEps) {
          _stallH = h;
          _stallT = tMs;
        }
        _markTop(tMs, h);
        final bottomH = _bottomH!;
        final ref = _topRef ?? (_bestRom == null ? null : bottomH + _bestRom!);
        if (!_midSent && ref != null && h >= bottomH + (ref - bottomH) * 0.45) {
          _midSent = true;
          out.add(
            LiveRepEvent(
              type: LiveRepEventType.midConcentric,
              tMs: tMs,
              atMs: tMs,
              rep: _rep + 1,
              eccentricStartMs: _eccStartMs,
              bottomMs: _bottomMs,
            ),
          );
        }
        final rose = _max - bottomH;
        final nearTop = ref == null || _max >= ref - math.max(0.1, rose * 0.25);
        if (h <= _max - d) {
          // Went back down without a pause at the top.
          out.add(_top(tMs));
          _startEccentric(_leftTopT, _max, tMs, h);
        } else if (rose >= d && nearTop && tMs - _stallT >= stallMs) {
          out.add(_top(tMs));
          _state = _State.top;
          _min = h;
          _minT = tMs;
        }
      case _State.top:
        if (h > _max) {
          _max = h;
          _maxT = tMs;
        }
        if (h < _min) {
          _min = h;
          _minT = tMs;
        }
        _markTop(tMs, h);
        if (h <= _max - d) _startEccentric(_leftTopT, _max, tMs, h);
    }
    return out;
  }

  void _track(int tMs, double h) {
    if (h > _max) {
      _max = h;
      _maxT = tMs;
    }
    if (h < _min) {
      _min = h;
      _minT = tMs;
    }
    _markTop(tMs, h);
  }

  void _markTop(int tMs, double h) {
    if (h >= _max - _plateauEps) _leftTopT = tMs;
  }

  void _startEccentric(int fromMs, double fromH, int tMs, double h) {
    _state = _State.eccentric;
    _topRef = fromH;
    _eccStartMs = fromMs;
    _min = h;
    _minT = tMs;
  }

  LiveRepEvent _bottom(int tMs, int atMs, double bottomH, double h) {
    _state = _State.concentric;
    _bottomH = bottomH;
    _bottomMs = atMs;
    _midSent = false;
    _max = h;
    _maxT = tMs;
    _stallH = h;
    _stallT = tMs;
    return LiveRepEvent(
      type: LiveRepEventType.bottom,
      tMs: tMs,
      atMs: atMs,
      rep: _rep + 1,
      eccentricStartMs: _eccStartMs,
      bottomMs: atMs,
    );
  }

  LiveRepEvent _top(int tMs) {
    _rep++;
    final rom = _max - _bottomH!;
    _bestRom = math.max(_bestRom ?? 0, rom);
    return LiveRepEvent(
      type: LiveRepEventType.top,
      tMs: tMs,
      atMs: _maxT,
      rep: _rep,
      eccentricStartMs: _eccStartMs,
      bottomMs: _bottomMs,
      rom: rom,
      bestRom: _bestRom,
    );
  }
}
