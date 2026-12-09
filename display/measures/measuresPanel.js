// measures = { summary?: {reps, meanVelocity, peakVelocity}, series: [{t, v}] }  (t in s, v in m/s). docs/protocol.md
const panel = document.getElementById('panel');
const canvas = document.getElementById('chart');
const summary = document.getElementById('summary');
let raf = 0;

export function showMeasures(measures, video) {
  panel.style.display = 'flex';
  const s = measures.summary;
  summary.textContent = s ? `${s.reps ?? '-'} reps · mean ${s.meanVelocity?.toFixed(2)} m/s · peak ${s.peakVelocity?.toFixed(2)} m/s` : '';
  cancelAnimationFrame(raf);
  const draw = () => { drawChart(measures.series ?? [], video.currentTime); raf = requestAnimationFrame(draw); };
  draw();
}

export function hideMeasures() { cancelAnimationFrame(raf); panel.style.display = 'none'; }

function drawChart(series, now) {
  const w = (canvas.width = canvas.clientWidth), h = (canvas.height = canvas.clientHeight);
  const g = canvas.getContext('2d');
  if (series.length < 2) return;
  const t0 = series[0].t, t1 = series[series.length - 1].t;
  const vmax = Math.max(...series.map((p) => Math.abs(p.v)), 0.1);
  const x = (t) => ((t - t0) / (t1 - t0)) * w, y = (v) => h / 2 - (v / vmax) * (h / 2 - 8);
  g.strokeStyle = '#444'; g.beginPath(); g.moveTo(0, y(0)); g.lineTo(w, y(0)); g.stroke();
  g.strokeStyle = '#4af'; g.lineWidth = 3; g.beginPath();
  series.forEach((p, i) => (i ? g.lineTo(x(p.t), y(p.v)) : g.moveTo(x(p.t), y(p.v)))); g.stroke();
  g.strokeStyle = '#fff'; g.lineWidth = 1; g.beginPath(); g.moveTo(x(now), 0); g.lineTo(x(now), h); g.stroke(); // playhead
}
