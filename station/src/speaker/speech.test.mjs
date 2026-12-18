import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSpeech, langOf } from './speech.mjs';

async function rig(settings = { get: () => ({ volume: 0.5, muted: false }) }) {
  const dir = await mkdtemp(join(tmpdir(), 'speech-'));
  await mkdir(join(dir, 'voices'));
  await writeFile(join(dir, 'voices', 'fr.onnx'), ''); // a custom voice in data/ is found
  const calls = [];
  const exec = (cmd, args, _o, cb) => { calls.push([cmd, ...args]); queueMicrotask(() => cb(null, '', '')); return { stdin: { end() {} } }; };
  return { calls, speech: createSpeech({ dataDir: dir, voicesDir: join(dir, 'none'), settings, piper: 'piper', exec }) };
}

test('unsupported languages fall back to English', () => assert.deepEqual(['fr', 'pl', undefined].map(langOf), ['fr', 'en', 'en']));
test('voices = the models found (data/voices wins over the image)', async () => assert.deepEqual(await (await rig()).speech.voices(), ['fr']));
test('say: piper then pw-play at the saved volume; muted says nothing', async () => {
  const a = await rig();
  await a.speech.say('trois', 'fr');
  assert.equal(a.calls[0][0], 'piper'); assert.deepEqual(a.calls.find((c) => c[0] === 'pw-play').slice(0, 3), ['pw-play', '--volume', '0.5']);
  const m = await rig({ get: () => ({ volume: 1, muted: true }) });
  await m.speech.say('trois', 'fr');
  assert.equal(m.calls.length, 0);
});
test('no voice for the language = SPEECH_FAILED, not a crash', async () => {
  await assert.rejects((await rig()).speech.say('three', 'en'), { code: 'SPEECH_FAILED' });
});

test('the speaker sink is put at full volume before speaking (PipeWire squares a 40 % sink to -24 dB), at most once a minute', async () => {
  const calls = [];
  const exec = (cmd, args, opts, cb) => { calls.push([cmd, ...args]); (typeof opts === 'function' ? opts : cb)(null, '', ''); return { stdin: { end() {} } }; };
  const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const dir = await mkdtemp(`${tmpdir()}/sp-`);
  await mkdir(`${dir}/voices`); await writeFile(`${dir}/voices/en.onnx`, '');
  const speech = createSpeech({ dataDir: dir, settings: { get: () => ({ volume: 1, muted: false }) }, exec });
  await speech.say('hello', 'en');
  await speech.say('again', 'en');
  assert.deepEqual(calls.filter((c) => c[0] === 'wpctl' && c[1] === 'set-volume'), [['wpctl', 'set-volume', '@DEFAULT_AUDIO_SINK@', '1.0']]);
  assert.equal(calls.filter((c) => c[0] === 'pw-play').length, 2);
});
