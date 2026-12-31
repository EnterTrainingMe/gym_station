import 'dart:typed_data';
import 'package:meta/meta.dart';

/// One video frame as 8-bit luminance, row-major, origin top-left. What the
/// plate tracker reads.
@immutable
class GrayFrame {
  // ignore: prefer_const_constructors_in_immutables — the length assert isn't const.
  GrayFrame({
    required this.tMs,
    required this.width,
    required this.height,
    required this.pixels,
  }) : assert(pixels.length == width * height);

  /// RGB (3 bytes per pixel, as the native frame reader returns it) or RGBA
  /// ([channels] 4: a preview snapshot) → gray. Already gray when [channels] is 1.
  factory GrayFrame.fromRgb({
    required int tMs,
    required int width,
    required int height,
    required Uint8List rgb,
    int channels = 3,
  }) {
    if (channels == 1) {
      return GrayFrame(tMs: tMs, width: width, height: height, pixels: rgb);
    }
    final out = Uint8List(width * height);
    for (var i = 0, o = 0; o < out.length; i += channels, o++) {
      out[o] = (rgb[i] * 77 + rgb[i + 1] * 150 + rgb[i + 2] * 29) >> 8;
    }
    return GrayFrame(tMs: tMs, width: width, height: height, pixels: out);
  }

  /// Position in the video (ms): the decoded frame's presentation time.
  final int tMs;
  final int width;
  final int height;
  final Uint8List pixels;

  /// [halved], made once: every tracker matches on the same small frame.
  late final GrayFrame half = halved();

  /// Half the size, each pixel the mean of a 2×2 block.
  GrayFrame halved() {
    final w = width ~/ 2, h = height ~/ 2;
    final out = Uint8List(w * h);
    for (var y = 0; y < h; y++) {
      final r0 = 2 * y * width, r1 = r0 + width;
      for (var x = 0; x < w; x++) {
        final c = 2 * x;
        out[y * w + x] =
            (pixels[r0 + c] +
                pixels[r0 + c + 1] +
                pixels[r1 + c] +
                pixels[r1 + c + 1] +
                2) >>
            2;
      }
    }
    return GrayFrame(tMs: tMs, width: w, height: h, pixels: out);
  }
}
