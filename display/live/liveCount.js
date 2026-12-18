// The station's live rep counter on the screen: big number, the lift, and the phase of the rep as it goes (squat / bench /
// deadlift, from the pose of the camera). It fades 20 s after the last news (a set is over).
const el = document.getElementById('livecount');
let fade = 0;

const PHASES = {
  squat: { down: '↓ Down', up: '↑ Drive', top: 'Standing' },
  bench: { down: '↓ Lowering', up: '↑ Press', top: 'Lockout' },
  deadlift: { down: '↓ Lowering', up: '↑ Pull', top: 'Lockout' },
};
const LIFT_NAME = { squat: 'Squat', bench: 'Bench press', deadlift: 'Deadlift' };

/** m = {type: 'live', cameraId, lift, reps, phase, armed} (docs/protocol.md). */
export function renderLive(m) {
  clearTimeout(fade);
  if (!m?.lift) { el.hidden = true; return; }
  const phase = PHASES[m.lift]?.[m.phase] ?? (m.armed ? 'Ready' : 'Get in position');
  el.innerHTML = `<small>${LIFT_NAME[m.lift] ?? m.lift}</small><b>${m.reps ?? 0}</b><span>${phase}</span>`;
  el.hidden = false;
  fade = setTimeout(() => { el.hidden = true; }, 20_000);
}
