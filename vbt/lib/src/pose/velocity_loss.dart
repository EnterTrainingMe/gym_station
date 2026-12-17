import 'pose_analysis.dart';

/// How tired a set looks from its bar speed, read from
/// [PoseSummary.velocityLossFromBestPercent]. The thresholds are the ones
/// JpecTrainer's prompt uses (`apps/mcp/src/ai_config/videoCoach.ts`): about
/// 20 % is a normal hard set, above 35 % is real fatigue or a breakdown.
enum VelocityLossLevel {
  /// Not enough timed reps to say, or little speed lost.
  none,

  /// A hard set: worth a word, not a warning.
  notable,

  /// The set went past useful fatigue: lighter next set, or stop.
  high;

  static const notablePercent = 20.0;
  static const highPercent = 35.0;

  /// Fewer timed reps than this and the loss is mostly noise (one slow rep
  /// out of two says nothing).
  static const minTimedReps = 3;

  static VelocityLossLevel ofPercent(double? percent) {
    if (percent == null || percent < notablePercent) return none;
    return percent >= highPercent ? high : notable;
  }
}

/// The set-level velocity loss worth telling the user about, or null when
/// there isn't one (too few timed reps, or below [VelocityLossLevel.notablePercent]).
({double percent, VelocityLossLevel level})? velocityLossAlertOf(
  PoseSummary summary,
) {
  final timed = summary.reps.where((r) => r.concentricMeanSpeed != null);
  if (timed.length < VelocityLossLevel.minTimedReps) return null;
  final percent = summary.velocityLossFromBestPercent;
  final level = VelocityLossLevel.ofPercent(percent);
  if (percent == null || level == VelocityLossLevel.none) return null;
  return (percent: percent, level: level);
}
