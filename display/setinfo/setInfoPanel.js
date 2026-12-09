// The current set, like on a watch: exercise, set n/N, weight x reps, a rest countdown, and the coach's hint
// (JpecTrainer's cue on the previous set). info = {exercise, set?, weight?, reps?, restEndsAt?, hint?} or null.
const el = document.getElementById('setinfo');
let timer = 0;

const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function renderSetInfo(info) {
  clearInterval(timer);
  if (!info) { el.hidden = true; return; }
  el.hidden = false;
  const load = [info.weight, info.reps].filter(Boolean).join(' × ');
  el.innerHTML = `<div class="row"><b class="ex"></b><span class="set"></span><span class="load"></span><span class="rest"></span></div><div class="hint"></div>`;
  el.querySelector('.ex').textContent = info.exercise;
  el.querySelector('.set').textContent = info.set ?? '';
  el.querySelector('.load').textContent = load;
  const hint = el.querySelector('.hint');
  hint.textContent = info.hint ? `💡 ${info.hint}` : '';
  hint.hidden = !info.hint;
  const rest = el.querySelector('.rest');
  const tick = () => {
    const left = ((info.restEndsAt ?? 0) - Date.now()) / 1000;
    rest.textContent = left > 0 ? `Rest ${fmt(left)}` : '';
    if (left <= 0) clearInterval(timer);
  };
  if (info.restEndsAt) { tick(); timer = setInterval(tick, 500); }
}
