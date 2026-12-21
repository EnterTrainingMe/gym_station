// The plates to put on ONE side of the bar, drawn like on competition bumpers: same colours as in the app
// (lib/features/barbell_loading/), the size and the number tell them apart too. loading = docs/protocol.md `loading`.
const PLATE = { // kg: [colour, height %, width in vw]
  25: ['#d62828', 100, 3], 20: ['#1d4ed8', 100, 2.6], 15: ['#f2c200', 100, 2.2], 10: ['#1e9e4a', 100, 1.8], 5: ['#f4f4f4', 62, 1.6],
  2.5: ['#d62828', 50, 2], 2: ['#1d4ed8', 46, 2], 1.5: ['#f2c200', 42, 2], 1: ['#1e9e4a', 38, 2], 0.5: ['#f4f4f4', 34, 2],
};
const DARK_TEXT = [15, 5, 1.5, 0.5];

/** A <div class="plates"> (or null): sleeve, plates inside to outside, collar, then "bar 20 kg · 25 + 10". */
export function platesView(loading, perSide = 'per side') {
  if (!loading) return null;
  const el = document.createElement('div'), sleeve = document.createElement('div'), text = document.createElement('div');
  el.className = 'plates'; sleeve.className = 'sleeve'; text.className = 'platestext';
  const collar = () => { const c = document.createElement('i'); c.className = 'collar'; sleeve.append(c); };
  const inside = loading.plates.filter((kg) => kg >= 2.5), outside = loading.plates.filter((kg) => kg < 2.5); // competition rule: the small ones go after the collar
  const plate = (kg) => {
    const [colour, height, width] = PLATE[kg], p = document.createElement('i');
    p.style.cssText = `background:${colour};height:${height}%;width:${width}vw;color:${DARK_TEXT.includes(kg) ? '#000' : '#fff'}`;
    p.textContent = kg;
    sleeve.append(p);
  };
  inside.forEach(plate);
  if (loading.collar) collar();
  outside.forEach(plate);
  const parts = [...inside, ...(loading.collar ? [`(${loading.collar})`] : []), ...outside];
  text.textContent = `${loading.bar} kg${parts.length ? ` | ${parts.join(' + ')} ${perSide}` : ''}`;
  el.append(sleeve, text);
  return el;
}
