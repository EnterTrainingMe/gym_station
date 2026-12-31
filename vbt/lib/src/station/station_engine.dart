import '../live/live_coach_engine.dart';
import '../live/live_cue_rule.dart';
import '../pose/pose_analysis.dart';
import '../pose/pose_metrics.dart';
import '../pose/set_range_detector.dart';

/// The gym station's side of the engine: one JSON message in, events out, so
/// the Pi runs the same rep counting as the phone (`bin/station_engine.dart`).
///
/// - `{type: start, lift: bench|squat|deadlift, aspect}` then frames
///   `{t, p}` → `armed` / `rep` / `phase` (`down`, `up`, `top`) events, `{type: stop}` → `summary`.
/// - `{type: range, aspect, durationMs, reps?, frames}` → `range`: where the set
///   of about `reps` reps is in a recording (`startMs` null = not found).
/// - `{type: count, lift?, aspect, durationMs, frames}` → `counts`: every rep
///   counter on one whole track (the offline evaluation).
class StationEngine {
  LiveCoachEngine? _live;
  String _phase = 'ready';

  List<Map<String, Object?>> handle(Map<String, dynamic> msg) {
    switch (msg['type']) {
      case 'start':
        _live = _engine(msg);
        _phase = 'ready';
        return const [];
      case 'stop':
        final live = _live;
        _live = null;
        if (live == null) return const [];
        return [
          {'type': 'summary', 'reps': live.reps, 'armedAtMs': live.armedAtMs},
        ];
      case 'count':
        return [_count(msg)];
      case 'range':
        return [_range(msg)];
      case null:
        final live = _live;
        if (live == null) return const [];
        final frame = PoseFrame.fromJson(msg);
        final out = <Map<String, Object?>>[
          for (final s in live.addFrame(frame))
            if (s is LiveArmedSignal)
              {'type': 'armed', 't': s.tMs}
            else if (s is LiveRepSignal)
              {'type': 'rep', 't': frame.tMs, 'reps': live.reps},
        ];
        // The phase the athlete is in, said when it changes (down / up / top), after the rep it ends.
        if (live.armedAtMs != null && live.phase != _phase) {
          _phase = live.phase;
          out.add({
            'type': 'phase',
            't': frame.tMs,
            'phase': _phase,
            'reps': live.reps,
          });
        }
        return out;
      default:
        return const [];
    }
  }

  static LiveCoachEngine? _engine(
    Map<String, dynamic> msg, {
    bool armAtStart = false,
  }) {
    final lift = LiveLift.tryParse(msg['lift'] as String?);
    if (lift == null) return null;
    return LiveCoachEngine(
      lift: lift,
      rules: const [],
      aspectRatio: (msg['aspect'] as num).toDouble(),
      armAtStart: armAtStart,
    );
  }

  static Map<String, Object?> _range(Map<String, dynamic> msg) {
    final durationMs = (msg['durationMs'] as num).toInt();
    final range = SetRangeDetector.detect(
      [
        for (final f in msg['frames'] as List)
          PoseFrame.fromJson(f as Map<String, dynamic>),
      ],
      aspectRatio: (msg['aspect'] as num).toDouble(),
      durationMs: durationMs,
      expectedReps: (msg['reps'] as num?)?.toInt(),
      // The station's recording stops when the set is marked done.
      doneAtMs: durationMs,
    );
    return {
      'type': 'range',
      'startMs': range?.startMs,
      'endMs': range?.endMs,
      'reps': range?.reps ?? 0,
    };
  }

  static Map<String, Object?> _count(Map<String, dynamic> msg) {
    final frames = [
      for (final f in msg['frames'] as List)
        PoseFrame.fromJson(f as Map<String, dynamic>),
    ];
    final duration = (msg['durationMs'] as num).toInt();
    // Trimmed videos start at the set: no start posture to wait for.
    final live = _engine(msg, armAtStart: true);
    for (final f in frames) {
      live?.addFrame(f);
    }
    return {
      'type': 'counts',
      'metrics': PoseMetrics.summarize(
        frames,
        durationMs: duration,
        aspectRatio: (msg['aspect'] as num).toDouble(),
      ).reps.length,
      'setRange':
          SetRangeDetector.detect(
            frames,
            aspectRatio: (msg['aspect'] as num).toDouble(),
            durationMs: duration,
          )?.reps ??
          0,
      'live': live?.reps,
    };
  }
}
