// One error vocabulary for the whole station. The phone translates by `code`; `message` is technical (for logs).
export const CODES = [
  'CAMERA_UNREACHABLE', 'CAMERA_AUTH_FAILED', 'CAMERA_STREAM_NOT_FOUND', 'CAMERA_TIMEOUT',
  'STREAM_NOT_BUFFERING', 'FFMPEG_MISSING', 'NO_FOOTAGE', 'CLIP_CUT_FAILED',
  'HOST_NOT_ALLOWED', 'INVALID_CAMERA', 'DUPLICATE_CAMERA', 'UNKNOWN_CAMERA', 'UNAUTHORIZED', 'RATE_LIMITED', 'NO_UPDATE', 'UPDATE_BUSY',
  'INVALID_SPEAKER', 'SPEAKER_NOT_FOUND', 'SPEAKER_CONNECT_FAILED', 'SPEAKER_UNAVAILABLE', 'SPEAKER_MUTED', 'SPEECH_FAILED',
  'ANALYSIS_UNAVAILABLE', 'ANALYSIS_FAILED', 'ANALYSIS_TIMEOUT', 'NOTHING_MEASURED', 'UNKNOWN',
];

export class StationError extends Error {
  constructor(code, message, status = 400) {
    super(message ?? code);
    this.code = code;
    this.status = status;
  }
}

/** Strips anything secret before text is logged or sent to a client (RTSP credentials, tokens). */
export function redact(text) {
  return String(text)
    .replace(/(rtsp:\/\/)[^@\s/]*@/gi, '$1***@')
    .replace(/(token=)[^&\s"']+/gi, '$1***');
}

/** ffmpeg/ffprobe stderr -> error code. Order matters: a 401 line also contains other words. */
export function classifyRtspError(stderr) {
  const t = redact(stderr);
  const rules = [
    [/401|unauthori[sz]ed|authorization failed/i, 'CAMERA_AUTH_FAILED'],
    [/404|not found|server returned 4\d\d/i, 'CAMERA_STREAM_NOT_FOUND'],
    [/connection refused|no route to host|network is unreachable|name or service not known|host is down|could not resolve/i, 'CAMERA_UNREACHABLE'],
    [/timed out|timeout/i, 'CAMERA_TIMEOUT'],
  ];
  const code = rules.find(([re]) => re.test(t))?.[1] ?? 'UNKNOWN';
  return { code, message: t.trim().split('\n').slice(-3).join(' | ').slice(0, 300) };
}
