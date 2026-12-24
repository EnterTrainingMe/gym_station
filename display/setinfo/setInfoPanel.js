import { platesView } from '../plates/plates.js';

// The current set, like the Apple Watch app: a rest countdown while resting, otherwise the set to do (a hold counts up),
// and what comes next. info = docs/protocol.md `setInfo`, or null.
const el = document.getElementById('setinfo');
let timer = 0;

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function renderSetInfo(info) {
  clearInterval(timer);
  el.hidden = !info;
  document.body.classList.toggle('has-set', !!info);
  if (!info) return;
  el.innerHTML = '<div class="by"></div><div class="ex"></div><div class="format"></div><div class="title"></div><div class="big"></div><div class="bar"><div></div></div>'
    + '<div class="load"></div><div class="toload"></div><div class="meta"></div><div class="extra"></div><div class="hint"></div><div class="next"><small></small><span></span></div>';
  const $ = (c) => el.querySelector(c);
  const put = (c, text) => { $(c).textContent = text ?? ''; $(c).hidden = !text; };
  put('.by', info.by?.name);
  put('.ex', info.exercise);
  put('.format', info.format);
  put('.hint', info.hint && `💡 ${info.hint}`);
  const plates = platesView(info.loading); // during the rest too: that is when the bar is loaded
  if (plates) $('.toload').append(plates);
  const load = [info.reps, info.weight].filter(Boolean).join(' @ ');
  const tick = () => {
    const resting = (info.restEndsAt ?? 0) > Date.now();
    const holding = !resting && info.holdStartedAt;
    put('.title', resting ? 'Rest' : info.set && `Set ${info.set}`);
    if (holding) {
      const held = (Date.now() - info.holdStartedAt) / 1000;
      put('.big', fmt(Math.max(0, held)));
      $('.big').classList.toggle('done', !!info.holdS && held >= info.holdS);
    } else put('.big', resting ? fmt(Math.ceil((info.restEndsAt - Date.now()) / 1000)) : info.reps);
    $('.bar').hidden = !(resting && info.restS);
    if (resting && info.restS) $('.bar div').style.width = `${Math.min(100, (info.restEndsAt - Date.now()) / info.restS / 10)}%`;
    put('.load', resting ? '' : holding ? info.holdS && `/ ${fmt(info.holdS)}` : info.weight);
    put('.meta', !resting && info.rpe ? `RPE ${info.rpe}` : '');
    put('.extra', [info.tempo && `Tempo ${info.tempo}`, info.wearables].filter(Boolean).join(' · '));
    // While resting the phone has already moved on: the set "next" is the one after the rest.
    $('.next small').textContent = 'NEXT';
    $('.next span').textContent = resting ? `${info.exercise} ${load}` : (info.next ?? 'Last set');
    if (!resting && !holding) clearInterval(timer);
  };
  if (info.restEndsAt || info.holdStartedAt) timer = setInterval(tick, 250);
  tick();
}
