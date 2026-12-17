import 'pose_analysis.dart';

/// The bones drawn between landmarks, shared by the live overlay painter and
/// the still frames sent to the coach so both show the same skeleton.
const List<(int, int)> kPoseBones = [
  (PoseLandmarkIndex.leftShoulder, PoseLandmarkIndex.rightShoulder),
  (PoseLandmarkIndex.leftShoulder, PoseLandmarkIndex.leftElbow),
  (PoseLandmarkIndex.leftElbow, PoseLandmarkIndex.leftWrist),
  (PoseLandmarkIndex.rightShoulder, PoseLandmarkIndex.rightElbow),
  (PoseLandmarkIndex.rightElbow, PoseLandmarkIndex.rightWrist),
  (PoseLandmarkIndex.leftShoulder, PoseLandmarkIndex.leftHip),
  (PoseLandmarkIndex.rightShoulder, PoseLandmarkIndex.rightHip),
  (PoseLandmarkIndex.leftHip, PoseLandmarkIndex.rightHip),
  (PoseLandmarkIndex.leftHip, PoseLandmarkIndex.leftKnee),
  (PoseLandmarkIndex.leftKnee, PoseLandmarkIndex.leftAnkle),
  (PoseLandmarkIndex.rightHip, PoseLandmarkIndex.rightKnee),
  (PoseLandmarkIndex.rightKnee, PoseLandmarkIndex.rightAnkle),
];

/// Landmarks worth a dot (the joints the metrics read).
const List<int> kPoseJoints = [
  PoseLandmarkIndex.leftShoulder,
  PoseLandmarkIndex.rightShoulder,
  PoseLandmarkIndex.leftElbow,
  PoseLandmarkIndex.rightElbow,
  PoseLandmarkIndex.leftWrist,
  PoseLandmarkIndex.rightWrist,
  PoseLandmarkIndex.leftHip,
  PoseLandmarkIndex.rightHip,
  PoseLandmarkIndex.leftKnee,
  PoseLandmarkIndex.rightKnee,
  PoseLandmarkIndex.leftAnkle,
  PoseLandmarkIndex.rightAnkle,
];
