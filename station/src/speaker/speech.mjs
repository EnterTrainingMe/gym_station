import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { StationError } from '../errors/errors.mjs';
import { log } from '../logging/log.mjs';

export const LANGS = ['en', 'fr'];
export const langOf = (l) => (LANGS.includes(l) ? l : 'en'); // the app speaks more languages than we have voices: English for the rest

const exists = (p) => access(p).then(() => true, () => false);

/**
 * Text -> piper (offline neural voice) -> wav -> pw-play (PipeWire: the connected Bluetooth speaker is the default output).
 * A voice is `<lang>.onnx` (+ `.onnx.json`); `${dataDir}/voices/` wins over the image's `/opt/voices`, so a custom (cloned) voice is just a file drop.
 */
export function createSpeech({ dataDir, settings, voicesDir = process.env.VOICES_DIR ?? '/opt/voices', piper = process.env.PIPER ?? '/opt/piper/piper', exec = execFile } = {}) {
  const cache = join(tmpdir(), 'station-speech');
  let chain = Promise.resolve();

  const modelFor = async (lang) => {
    for (const dir of [join(dataDir, 'voices'), voicesDir]) if (await exists(join(dir, `${lang}.onnx`))) return join(dir, `${lang}.onnx`);
    return null;
  };
  const run = (cmd, args, input) => new Promise((resolve, reject) => {
    const p = exec(cmd, args, { timeout: 30_000 }, (err, _o, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve()));
    if (input !== undefined) p.stdin.end(input);
  });

  /** Short phrases (the countdown words) are kept as wav files; anything else is deleted after playing. */
  async function synth(text, lang) {
    const model = await modelFor(lang);
    if (!model) throw new StationError('SPEECH_FAILED', `no voice for ${lang}`, 503);
    await mkdir(cache, { recursive: true });
    const keep = text.length <= 12;
    const wav = join(cache, `${lang}-${createHash('sha1').update(text).digest('hex').slice(0, 12)}-${keep ? 'k' : Date.now()}.wav`);
    if (!(keep && await exists(wav))) {
      try { await run(piper, ['--model', model, '--output_file', wav], text); }
      catch (e) { throw new StationError('SPEECH_FAILED', `${e.code === 'ENOENT' ? 'piper missing' : 'piper failed'} ${String(e.stderr ?? '').slice(-120)}`, 503); }
    }
    return { wav, keep };
  }
  /**
   * The Bluetooth speaker has its own volume (WirePlumber, `wpctl get-volume @DEFAULT_AUDIO_SINK@`), separate from the
   * `--volume` of a stream, and PipeWire squares it: a speaker left at 0.40 plays at 0.064 (-24 dB), nearly inaudible at
   * "max volume". Put it at full (once a minute at most) so the volume set on the phone is the only one; the speaker's own
   * buttons still act on top.
   */
  let loudAt = 0;
  async function sinkFull() {
    if (Date.now() - loudAt < 60_000) return;
    loudAt = Date.now();
    try {
      await run('wpctl', ['set-mute', '@DEFAULT_AUDIO_SINK@', '0']);
      await run('wpctl', ['set-volume', '@DEFAULT_AUDIO_SINK@', '1.0']);
      log('info', 'speaker_sink_volume', { to: 1 });
    } catch (e) { log('warn', 'speaker_sink_volume_failed', { message: e.code === 'ENOENT' ? 'wpctl missing' : e.message }); }
  }
  const queued = (job) => (chain = chain.catch(() => {}).then(job));

  return {
    voices: async () => (await Promise.all(LANGS.map(async (l) => ((await modelFor(l)) ? l : null)))).filter(Boolean),
    /** Speaks after whatever is already being said (cues never overlap). */
    say: (text, lang) => queued(async () => {
      const t = String(text ?? '').trim().slice(0, 300);
      if (!t || settings?.get().muted) return;
      const { wav, keep } = await synth(t, langOf(lang));
      await sinkFull();
      log('info', 'speech_start', { lang: langOf(lang), chars: t.length, at: Date.now() }); // `at` lets a countdown be checked against the beat
      try { await run('pw-play', ['--volume', String(settings?.get().volume ?? 0.8), wav]); }
      catch (e) { throw new StationError('SPEECH_FAILED', `playback failed ${String(e.stderr ?? e.message).slice(-120)}`, 503); }
      finally { if (!keep) await rm(wav, { force: true }); }
    }),
    /** Makes the short words ready so they play on the beat. Failures are only logged: the countdown then just stays silent. */
    prepare: (texts, lang) => queued(async () => { await sinkFull(); for (const t of texts) await synth(t, langOf(lang)); }).catch((e) => log('warn', 'speech_prepare_failed', { message: e.message })),
  };
}
