/// Metrics computed from set videos. Pure computation: frames in, numbers out.
///
/// - Pose: keypoint model, reps / tempo / angles / bar path / rep speed
///   ([PoseMetrics]), velocity loss, set range detection.
/// - Lift phases: snatch / clean / jerk / squat / bench / deadlift phases
///   from keypoints ([LiftPhaseDetector]).
/// - Bar speed (VBT): plate tracking on grayscale frames and the velocity
///   metrics computed from its trace.
/// - Live: online rep counting and coaching on a keypoint stream
///   ([LiveCoachEngine]).
///
/// Pure Dart (no Flutter import): the gym station compiles it for the Pi.
library;

export 'src/live/live_coach_engine.dart';
export 'src/live/live_cue_rule.dart';
export 'src/live/live_pose_features.dart';
export 'src/live/live_rep_tracker.dart';
export 'src/pose/coach_annotations.dart';
export 'src/pose/pose_analysis.dart';
export 'src/pose/pose_metrics.dart';
export 'src/pose/pose_signal.dart';
export 'src/pose/pose_skeleton.dart';
export 'src/pose/set_range_detector.dart';
export 'src/pose/velocity_loss.dart';
export 'src/phases/lift_family.dart';
export 'src/phases/lift_phase.dart';
export 'src/phases/lift_phase_detector.dart';
export 'src/bar_speed/bar_signal.dart';
export 'src/bar_speed/bar_speed_analysis.dart';
export 'src/bar_speed/gray_frame.dart';
export 'src/bar_speed/plate_tracker.dart';
export 'src/bar_speed/plate_detector.dart';
export 'src/bar_speed/plate_track_selector.dart';
export 'src/bar_speed/bar_speed_session.dart';
export 'src/bar_speed/bar_line_detector.dart';
export 'src/bar_speed/bar_line_tracker.dart';
export 'src/bar_speed/pose_bar_guide.dart';
export 'src/bar_speed/plate_ellipse_scale.dart';
export 'src/station/station_overlay.dart';
