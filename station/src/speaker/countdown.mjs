// Rest countdown said aloud: "3, 2, 1, go" at the second the screen shows it. Words, not digits: every voice reads them right.
export const WORDS = { en: ['three', 'two', 'one', 'go'], fr: ['trois', 'deux', 'un', 'go'] };

/** Words missed by more than this are dropped: "three" said over "one" is worse than silence. */
export const LATE_MS = 400;

/** [{at: epoch ms, text}] for what is still ahead (a rest that is nearly over only says what is left). */
export function plan(restEndsAt, now, lang) {
  const words = WORDS[lang] ?? WORDS.en;
  return words.map((text, i) => ({ at: restEndsAt - (3 - i) * 1000, text })).filter((p) => p.at - now >= -LATE_MS);
}

/** One countdown at a time: a new setInfo (rest skipped, restarted, ended) cancels the pending words. */
export function createCountdown({ say, canSpeak, prepare, now = Date.now, setT = setTimeout, clearT = clearTimeout }) {
  let timers = [], gen = 0;
  return {
    say, // the same voice and speaker, for the live coach's words
    async schedule(info) {
      const id = ++gen;
      timers.forEach(clearT); timers = [];
      if (!info?.restEndsAt) return;
      if (!(await canSpeak()) || id !== gen) return; // no speaker connected: stay silent
      const lang = info.lang ?? 'en', steps = plan(info.restEndsAt, now(), lang);
      await prepare?.(steps.map((s) => s.text), lang); // synthesised ahead: the word is ready on the beat
      if (id !== gen) return;
      // Preparing took time: delays are measured from NOW against the absolute beat, never from before the wait.
      const t = now();
      timers = steps.filter((s) => s.at - t >= -LATE_MS).map((s) => setT(() => say(s.text, lang), Math.max(0, s.at - t)));
    },
  };
}
