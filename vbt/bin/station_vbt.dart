import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:etm_video_metrics/etm_video_metrics.dart';

/// The gym station measures its own clips with this (gym_station `station/src/analysis/`): the same bar speed session as
/// the phone. stdin = frames, each 8 bytes (float64 little-endian: ms in the video) + width*height gray bytes.
/// `--pose file` = the lifter's keypoints, JSON lines `{"t": ms, "p": [x,y,likelihood]*33 | null}` (ml/station_pose.py).
/// stdout = `{overlay, bar, diagnostics}`: what the screen draws, the whole analysis (null when no bar was found), and why.
///
///     dart run bin/station_vbt.dart --width 640 --height 360 --pose pose.jsonl [--bench] < frames
Future<void> main(List<String> args) async {
  String? arg(String name) {
    final i = args.indexOf('--$name');
    return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
  }

  final width = int.parse(arg('width')!), height = int.parse(arg('height')!);
  final posePath = arg('pose');
  final frames = posePath == null
      ? <PoseFrame>[]
      : [
          for (final line in File(posePath).readAsLinesSync())
            if (line.trim().isNotEmpty)
              if (jsonDecode(line) case {'t': num _, 'p': List _} && final f)
                PoseFrame.fromJson(f.cast<String, dynamic>()),
        ];
  final watch = Stopwatch()..start();
  final session = BarSpeedSession(
    plateDiameterM: BarSpeedAnalysis.defaultPlateDiameterM,
    pose: frames.isEmpty ? null : frames,
    bench: args.contains('--bench'),
  );

  final size = 8 + width * height;
  final buffer = BytesBuilder(copy: false);
  var count = 0, lastMs = 0, trackMs = 0;
  final track = Stopwatch();
  await for (final chunk in stdin) {
    if (session.isDone)
      continue; // read on: the decoder must not block on a full pipe
    buffer.add(chunk);
    if (buffer.length < size) continue;
    final bytes = buffer.takeBytes();
    var at = 0;
    for (; at + size <= bytes.length && !session.isDone; at += size) {
      lastMs = ByteData.sublistView(
        bytes,
        at,
        at + 8,
      ).getFloat64(0, Endian.little).round();
      track.start();
      session.add(
        GrayFrame(
          tMs: lastMs,
          width: width,
          height: height,
          pixels: Uint8List.sublistView(bytes, at + 8, at + size),
        ),
      );
      track.stop();
      count++;
    }
    if (at < bytes.length) buffer.add(Uint8List.sublistView(bytes, at));
  }
  trackMs = track.elapsedMilliseconds;

  final result = session.finish({
    'source': 'station',
    'frames': count,
    'trackMs': trackMs,
    'poseFrames': frames.length,
  });
  final pose = frames.isEmpty
      ? null
      : PoseAnalysis(
          version: PoseAnalysis.currentVersion,
          sampleIntervalMs: 100,
          frames: frames,
          summary: PoseMetrics.summarize(
            frames,
            durationMs: lastMs,
            aspectRatio: width / height,
          ),
        );
  final bar = result.analysis;
  stdout.write(
    jsonEncode(
      _finite({
        // The station knows which part was recorded: no range from here.
        'overlay': stationOverlayJson(pose: pose, bar: bar, withRange: false),
        'bar': bar?.toJson(),
        'diagnostics': {
          ...result.diagnostics,
          'vbtMs': watch.elapsedMilliseconds,
          'msPerFrame': count == 0 ? null : trackMs / count,
          if (bar == null) 'notFound': true,
          if (result.lostAtMs != null) 'lostAtMs': result.lostAtMs,
          if (result.rejectedReading != null)
            'rejectedReading': result.rejectedReading!.toJson(),
        },
      }),
    ),
  );
}

/// JSON has no NaN or infinity: a reading that produced one is still worth sending.
Object? _finite(Object? v) => switch (v) {
  double d when !d.isFinite => null,
  Map m => {for (final e in m.entries) '${e.key}': _finite(e.value)},
  List l => [for (final x in l) _finite(x)],
  _ => v,
};
