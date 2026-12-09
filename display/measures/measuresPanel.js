// measures = { summary?: {reps, meanVelocity, peakVelocity}, series: [{t, v}], unit? }  (t in s, v in `unit`, default m/s). docs/protocol.md
// One chart per pane; returns a stop() for when the pane goes away.
export function drawMeasures(box, measures, video) {
  const unit = measures.unit ?? 'm/s';
  const s = measures.summary;
  const summary = box.querySelector('.summary'), canvas = box.querySelector('canvas');
  summary.textContent = s ? `${s.reps ?? '-'} reps · mean ${s.meanVelocity?.toFixed(2) ?? '-'} ${unit} · peak ${s.peakVelocity?.toFixed(2) ?? '-'} ${unit}` : '';
  let raf = 0;
  const draw = () => { drawChart(canvas, measures.series ?? [], video.currentTime); raf = requestAnimationFrame(draw); };
  draw();
  return () => cancelAnimationFrame(raf);
}

function drawChart(canvas, series, now) {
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
