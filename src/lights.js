// The light test bench (lights.html): the yard and its backdrop as the game draws them, seen from afar, with no
// simulation, menu or network. Day / Night; by day patches of sunlight over the level and the hills (strength, size,
// soft edges on sliders), by night patches of moonlight in places of their own and multipliers of the night's light.
// The places and the tuned values live in view/lightset.js, which the game uses too: the page opens with them, and
// Defaults brings them back; "Copy" puts the sliders on the clipboard to paste into LIGHT_SET.
import { View } from './view/view.js';
import { setSkyArc, setSunSpotGain, setSunSpotShape, setNightK, setMoonSpotGain, setMoonSpotShape, setMoonPaint } from './shaders/toon.js';
import { SPOTS, MOON_SPOTS, startSet } from './view/lightset.js';

const view = new View(document.body);
const $ = (id) => document.getElementById(id);

// ---- the controls: one row each (label, -, slider, +, value), day ones by day, night ones by night ----
let day = true; // day or night on screen
const SAVED = startSet(); // the game's light (LIGHT_SET in view/lightset.js; all off with ?lightset=0)
const spot = { size: SAVED.size, soft: SAVED.soft }, mspot = { size: SAVED.msize, soft: SAVED.msoft };
const CONTROLS = {
  dayCtl: [
    { id: 'gain', label: 'Sun patches', min: 0, max: 2, def: SAVED.gain, set: (v) => setSunSpotGain(v) },
    { id: 'size', label: 'Patch size', min: 0.5, max: 3, def: SAVED.size, set: (v) => { spot.size = v; setSunSpotShape(spot.size, spot.soft); } },
    { id: 'soft', label: 'Soft edges', min: 0, max: 1, def: SAVED.soft, set: (v) => { spot.soft = v; setSunSpotShape(spot.size, spot.soft); } },
  ],
  nightCtl: [
    { id: 'mgain', label: 'Moon patches', min: 0, max: 3, def: SAVED.mgain, set: (v) => setMoonSpotGain(v) },
    { id: 'mpaint', label: 'Moonlit paint', min: 0, max: 1, def: SAVED.mpaint, set: (v) => setMoonPaint(v) },
    { id: 'msize', label: 'Patch size', min: 0.5, max: 3, def: SAVED.msize, set: (v) => { mspot.size = v; setMoonSpotShape(mspot.size, mspot.soft); } },
    { id: 'msoft', label: 'Soft edges', min: 0, max: 1, def: SAVED.msoft, set: (v) => { mspot.soft = v; setMoonSpotShape(mspot.size, mspot.soft); } },
    { id: 'moon', label: 'Moonlight', min: 0, max: 3, def: SAVED.moon, set: (v) => setNightK('moon', v) },
    { id: 'sky', label: 'Sky fill', min: 0, max: 3, def: SAVED.sky, set: (v) => setNightK('sky', v) },
    { id: 'lanterns', label: 'Lanterns', min: 0, max: 3, def: SAVED.lanterns, set: (v) => setNightK('lanterns', v) },
    { id: 'windows', label: 'Windows, door', min: 0, max: 3, def: SAVED.windows, set: (v) => setNightK('windows', v) },
    { id: 'colorLoss', label: 'Color loss', min: 0, max: 2, def: SAVED.colorLoss, set: (v) => setNightK('colorLoss', v) },
    { id: 'fog', label: 'Fog', min: 0, max: 3, def: SAVED.fog, set: (v) => { view.nightFog = v; view.setDay(day ? 1 : 0); } },
  ],
};
const rows = {};
for (const [box, list] of Object.entries(CONTROLS)) for (const c of list) {
  const el = (tag, props) => Object.assign(document.createElement(tag), props);
  const input = el('input', { type: 'range', id: c.id, min: c.min, max: c.max, step: 0.05, value: c.def });
  const out = el('output', { htmlFor: c.id });
  const put = (v) => {
    v = Math.min(c.max, Math.max(c.min, Math.round(v * 20) / 20));
    input.value = String(v);
    out.textContent = v.toFixed(2);
    c.set(v);
  };
  input.oninput = () => put(+input.value);
  $(box).append(el('label', { htmlFor: c.id, textContent: c.label }),
    el('button', { textContent: '−', ariaLabel: `Less: ${c.label}`, onclick: () => put(+input.value - 0.1) }), input,
    el('button', { textContent: '+', ariaLabel: `More: ${c.label}`, onclick: () => put(+input.value + 0.1) }), out);
  rows[c.id] = put;
  put(c.def);
}
const set = (id, v) => rows[id](v);
$('copy').onclick = async () => {
  const v = Object.fromEntries([...document.querySelectorAll('.ctl input')].map((i) => [i.id, +i.value]));
  try { await navigator.clipboard.writeText(JSON.stringify(v)); $('copy').textContent = 'Copied'; } catch { $('copy').textContent = 'No access'; }
  setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500);
};
$('defaults').onclick = () => { for (const list of Object.values(CONTROLS)) for (const c of list) rows[c.id](c.def); };

// ---- time of day ----
function setTime(isDay) {
  day = isDay;
  view.setDay(isDay ? 1 : 0);
  setSkyArc(0.5, !isDay); // the sun (or the moon) where the lighting guide puts it, mid-way across the sky
  $('day').setAttribute('aria-pressed', String(isDay));
  $('night').setAttribute('aria-pressed', String(!isDay));
  $('dayCtl').hidden = !isDay;
  $('nightCtl').hidden = isDay;
}
$('day').onclick = () => setTime(true);
$('night').onclick = () => setTime(false);
setTime(true);

// ---- camera: orbit round the yard, zoom from close to the far hills ----
const HOME = { yaw: 0.55, pitch: 0.5, dist: 75 };
const cam = { ...HOME, target: [0, 0, 2] };
$('reset').onclick = () => Object.assign(cam, HOME);
const canvas = view.renderer.domElement;
const pointers = new Map();
let pinch = 0;
canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]); });
canvas.addEventListener('pointerup', (e) => { pointers.delete(e.pointerId); pinch = 0; });
canvas.addEventListener('pointercancel', (e) => { pointers.delete(e.pointerId); pinch = 0; });
canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  if (pointers.size === 2) { // pinch to zoom
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    const [c, d] = [...pointers.values()], now = Math.hypot(c[0] - d[0], c[1] - d[1]);
    if (pinch) cam.dist = Math.min(260, Math.max(12, cam.dist * (pinch / now)));
    pinch = now;
    return;
  }
  cam.yaw -= (e.clientX - p[0]) * 0.005;
  cam.pitch = Math.min(1.35, Math.max(0.08, cam.pitch + (e.clientY - p[1]) * 0.004));
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
});
canvas.addEventListener('wheel', (e) => { e.preventDefault(); cam.dist = Math.min(260, Math.max(12, cam.dist * Math.exp(e.deltaY * 0.001))); }, { passive: false });

// ---- frame loop ----
let last = performance.now(), first = true;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const [tx, ty, tz] = cam.target, cp = Math.cos(cam.pitch);
  view.debugCam = {
    p: [tx + Math.sin(cam.yaw) * cp * cam.dist, ty + Math.sin(cam.pitch) * cam.dist, tz + Math.cos(cam.yaw) * cp * cam.dist],
    t: cam.target, fov: 50,
  };
  view.frame(dt, { yaw: 0, pitch: 0 });
  if (first) { first = false; $('loading').remove(); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
window.__lights = { view, cam, set, setGain: (v) => set('gain', v), setTime, SPOTS, MOON_SPOTS }; // for scripted shots
