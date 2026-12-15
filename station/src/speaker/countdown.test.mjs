import test from 'node:test';
import assert from 'node:assert/strict';
import { plan, createCountdown } from './countdown.mjs';

test('plan: 3,2,1,go on the beat; only what is still ahead', () => {
  assert.deepEqual(plan(10_000, 0, 'fr'), [{ at: 7000, text: 'trois' }, { at: 8000, text: 'deux' }, { at: 9000, text: 'un' }, { at: 10000, text: 'go' }]);
  assert.deepEqual(plan(10_000, 8_500, 'en').map((p) => p.text), ['one', 'go']);
  assert.deepEqual(plan(10_000, 8_300, 'en').map((p) => p.text), ['two', 'one', 'go']); // 300 ms late is still said
  assert.deepEqual(plan(10_000, 11_000, 'en'), []);
  assert.equal(plan(10_000, 0, 'pl')[0].text, 'three'); // unsupported language falls back to English
});

function rig(canSpeak = true) {
  const said = [], timers = [];
  const cd = createCountdown({ say: (t, l) => said.push(`${l}:${t}`), canSpeak: async () => canSpeak, now: () => 0,
    setT: (fn, ms) => timers.push({ fn, ms }) && timers.length - 1, clearT: (i) => { timers[i].fn = null; } });
  return { cd, said, fire: () => timers.forEach((t) => t.fn?.()) };
}
test('schedules the words in the info language, silent without a speaker', async () => {
  const a = rig(); await a.cd.schedule({ restEndsAt: 5000, lang: 'fr' }); a.fire();
  assert.deepEqual(a.said, ['fr:trois', 'fr:deux', 'fr:un', 'fr:go']);
  const b = rig(false); await b.cd.schedule({ restEndsAt: 5000 }); b.fire();
  assert.deepEqual(b.said, []);
});
test('a new setInfo cancels the pending countdown', async () => {
  const a = rig(); await a.cd.schedule({ restEndsAt: 5000 }); await a.cd.schedule({ exercise: 'x' }); a.fire();
  assert.deepEqual(a.said, []);
});

test('slow preparation does not delay the beat: delays are measured from the end of the wait', async () => {
  let clock = 0;
  const timers = [];
  const cd = createCountdown({
    say: () => {}, canSpeak: async () => true,
    prepare: async () => { clock += 2500; }, // piper took 2.5 s
    now: () => clock, setT: (fn, ms) => timers.push(ms) && timers.length, clearT: () => {},
  });
  await cd.schedule({ restEndsAt: 6000 });
  assert.deepEqual(timers, [500, 1500, 2500, 3500]); // three, two, one, go on their beats (3000..6000) despite the 2.5 s wait
});
