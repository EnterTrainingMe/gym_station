import 'dart:convert';
import 'dart:io';

import 'package:etm_video_metrics/src/station/station_engine.dart';

/// JSON lines on stdin → JSON lines on stdout, see [StationEngine].
Future<void> main() async {
  final engine = StationEngine();
  final lines = stdin.transform(utf8.decoder).transform(const LineSplitter());
  await for (final line in lines) {
    if (line.trim().isEmpty) continue;
    final out = engine.handle(jsonDecode(line) as Map<String, dynamic>);
    for (final event in out) {
      stdout.writeln(jsonEncode(event));
    }
    await stdout.flush();
  }
}
