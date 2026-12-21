import { platesView } from '../plates/plates.js';

// A competition run from the phone: the ranking over the whole screen (`board`), or a column beside the live camera (`lift`)
// with who lifts, what to load, the clock and who gets ready. event = docs/protocol.md `event`, or null.
const el = document.getElementById('event');
let clock = 0;

const WORDS = {
  en: { next: 'Next', ready: 'Get ready', now: 'On the platform', good: 'Good lift', no: 'No lift', total: 'Total', side: 'per side' },
  fr: { next: 'À suivre', ready: 'Prépare-toi', now: 'Sur le plateau', good: 'Essai réussi', no: 'Essai refusé', total: 'Total', side: 'par côté' },
  pl: { next: 'Następny', ready: 'Przygotuj się', now: 'Na pomoście', good: 'Zaliczone', no: 'Niezaliczone', total: 'Suma', side: 'na stronę' },
};
const MARK = { done: '✓ ', failed: '✕ ', pending: '', missing: '' }; // never by colour alone

const make = (tag, cls, ...children) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...children.filter((c) => c != null && c !== ''));
  return n;
};
const what = (l) => [l.exercise, l.attempt].filter(Boolean).join(' · ');

function lifterCard(label, l, words, cls) {
  return make('div', `lifter ${cls}`, make('small', '', label), make('b', '', l.name), make('span', '', [what(l), l.weight].filter(Boolean).join(' · ')));
}

function board(e, words) {
  const table = make('table', '', make('thead', '', make('tr', '', make('th', '', '#'), make('th', 'name', ''), ...e.columns.map((c) => { const th = make('th', 'lift', c.name); th.colSpan = c.attempts; return th; }), make('th', '', words.total))));
  const body = make('tbody', '');
  e.rows.forEach((r, i) => body.append(make('tr', r.name === e.next[0]?.name ? 'up' : '', make('td', '', `${i + 1}`), make('td', 'name', r.name),
    ...r.cells.map((c) => make('td', c.state, MARK[c.state] + c.text)), make('td', 'total', r.total))));
  table.append(body);
  // 15 athletes must fit without scrolling: nobody can scroll a TV.
  table.style.setProperty('--row', `${Math.min(7, 66 / (e.rows.length + 1))}vh`);
  table.style.setProperty('--col', `${Math.min(2, 70 / Math.max(1, e.columns.reduce((n, c) => n + c.attempts, 0)) / 3.6)}vw`);
  const [first, second] = e.next;
  return [make('h1', '', e.title ?? ''), make('div', 'tablebox', table),
    make('footer', '', first && lifterCard(words.next, first, words, 'first'), first && platesView(first.loading, words.side), second && lifterCard(words.ready, second, words, 'second'))];
}

function lift(e, words) {
  const c = e.current, time = make('div', 'clock');
  if (c.result) time.append(make('div', `result ${c.result}`, c.result === 'good' ? `✓ ${words.good}` : `✕ ${words.no}`));
  else if (c.endsAt) {
    const tick = () => {
      const left = Math.max(0, Math.ceil((c.endsAt - Date.now()) / 1000));
      time.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      time.classList.toggle('late', left <= 10);
      if (!left) clearInterval(clock);
    };
    clock = setInterval(tick, 250);
    tick();
  }
  return [make('div', 'ex', what(c)), make('div', 'who', c.name), make('div', 'kg', c.weight), platesView(c.loading, words.side), time,
    make('div', 'after', ...e.next.slice(0, 2).map((n, i) => lifterCard(i ? words.next : words.ready, n, words, i ? 'second' : 'first')))];
}

export function renderEvent(e) {
  clearInterval(clock);
  const onLift = e?.view === 'lift' && !!e.current;
  el.hidden = !e;
  document.body.classList.toggle('has-event', !!e);
  document.body.classList.toggle('has-lift', onLift);
  if (!e) return;
  const words = WORDS[e.lang] ?? WORDS.en;
  el.className = onLift ? 'lift' : e.view === 'lift' ? 'live' : 'board'; // "live" without a lifter: just the camera
  el.replaceChildren(...(onLift ? lift(e, words) : e.view === 'lift' ? [] : board(e, words)).filter(Boolean));
}
