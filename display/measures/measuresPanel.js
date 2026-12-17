// measures = { summary?: {reps, meanVelocity, peakVelocity}, series: [{t, v}], unit? }  (t in s, v in `unit`, default m/s). docs/protocol.md
/** The curve is drawn once (and when the pane changes size); following the video only moves the playhead line. */
export function drawCurve(box, { unit = 'm/s', summary: s, series }) {
  box.querySelector('.summary').textContent = s ? `${s.reps ?? '-'} reps · mean ${s.meanVelocity?.toFixed(2) ?? '-'} ${unit} · peak ${s.peakVelocity?.toFixed(2) ?? '-'} ${unit}` : '';
  const canvas = box.querySelector('canvas'), head = box.querySelector('.head');
  const t0 = series[0].t, t1 = series[series.length - 1].t;

  function redraw() {
    const w = (canvas.width = canvas.clientWidth), h = (canvas.height = canvas.clientHeight), g = canvas.getContext('2d');
    const vmax = Math.max(...series.map((p) => Math.abs(p.v)), 0.1);
    const x = (t) => ((t - t0) / (t1 - t0)) * w, y = (v) => h / 2 - (v / vmax) * (h / 2 - 8);
    g.strokeStyle = '#444'; g.beginPath(); g.moveTo(0, y(0)); g.lineTo(w, y(0)); g.stroke();
    g.strokeStyle = '#4af'; g.lineWidth = 3; g.beginPath();
    series.forEach((p, i) => (i ? g.lineTo(x(p.t), y(p.v)) : g.moveTo(x(p.t), y(p.v)))); g.stroke();
  }
  redraw();

  return {
    redraw,
    moveTo(t) {
      head.hidden = t === null || t < t0 || t > t1;
      if (!head.hidden) head.style.transform = `translateX(${((t - t0) / (t1 - t0)) * canvas.clientWidth}px)`;
    },
  };
}
