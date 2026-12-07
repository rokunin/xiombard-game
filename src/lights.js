// The light test bench (lights.html): the yard and its backdrop as the game draws them, seen from afar, with no
// simulation, menu or network. Day / Night, and patches of sunlight scattered over the level and the hills, with
// their strength, size and soft edges on sliders; by night patches of moonlight in places of their own and multipliers
// of the night light (setSunSpots, setMoonSpots, setNightK in shaders/toon.js; the game itself keeps them off).
import { View } from './view/view.js';
import { setSkyArc, setSunSpots, setSunSpotGain, setSunSpotShape, setNightK, setMoonSpots, setMoonSpotGain, setMoonSpotShape, setMoonPaint } from './shaders/toon.js';

// Patches of sun breaking through the clouds: footprints on the ground { x, z, r: radius in m, k: relative strength }.
// In the yard (the fence runs at +-28 m) a few meters across, on the hills beyond tens of meters.
const SPOTS = [
  // the yard
  { x: -4, z: 4.2, r: 4, k: 1 },        // between the morgue door and the plots
  { x: 6, z: -1.5, r: 3.5, k: 0.9 },    // the plots' east end
  { x: -10.5, z: -3, r: 4.5, k: 0.8 },  // the plots' west end
  { x: 2, z: -9.5, r: 3, k: 1 },        // the old stones, near row
  { x: -7, z: -15, r: 5, k: 0.8 },      // the old stones, middle
  { x: 10, z: -17, r: 4, k: 0.9 },
  { x: -19, z: -9, r: 4, k: 0.7 },
  { x: 18, z: -5, r: 5, k: 0.8 },
  { x: 17, z: 9, r: 3.5, k: 1 },        // east of the morgue
  { x: -19, z: 6, r: 4, k: 0.8 },       // by the shed
  { x: 1, z: 19, r: 5, k: 0.8 },        // across the road
  { x: -13, z: 21, r: 4, k: 0.7 },
  { x: 21, z: 21, r: 5, k: 0.8 },
  { x: -22, z: -22, r: 4, k: 0.7 },
  // the hills beyond the fence
  { x: 46, z: -30, r: 14, k: 0.8 },
  { x: -50, z: -42, r: 16, k: 0.8 },
  { x: 12, z: -72, r: 18, k: 0.9 },
  { x: -82, z: 8, r: 20, k: 0.7 },
  { x: 72, z: 40, r: 18, k: 0.8 },
  { x: -30, z: 78, r: 20, k: 0.7 },
  { x: 102, z: -62, r: 24, k: 0.8 },
  { x: -112, z: -80, r: 26, k: 0.7 },
  { x: 40, z: 112, r: 24, k: 0.7 },
  { x: -62, z: -115, r: 22, k: 0.8 },
];
// Patches of moonlight: places of their own, fewer and broader than the sun's (rare big glades of moonlight).
const MOON_SPOTS = [
  // the yard
  { x: 8, z: -6, r: 7, k: 1 },          // the plots and the old stones east of them
  { x: -14, z: -14, r: 8, k: 0.8 },     // the old stones, west
  { x: 14, z: -20, r: 6, k: 0.9 },
  { x: -18, z: 12, r: 7, k: 0.8 },      // the shed and the road west
  { x: 18, z: 16, r: 6, k: 0.9 },       // the road east, by the gate
  // the hills
  { x: 60, z: -10, r: 26, k: 0.9 },
  { x: -70, z: -40, r: 30, k: 0.8 },
  { x: -10, z: -90, r: 34, k: 0.9 },
  { x: 90, z: -90, r: 32, k: 0.7 },
  { x: -95, z: 40, r: 28, k: 0.8 },
  { x: 40, z: 85, r: 30, k: 0.7 },
  { x: -50, z: 110, r: 36, k: 0.7 },
];

const view = new View(document.body);
const $ = (id) => document.getElementById(id);

// ---- the controls: one row each (label, -, slider, +, value), day ones by day, night ones by night ----
let day = true, fogBase = 0, fogK = 1; // day or night on screen; the night fog's density as the view sets it, and the bench's multiplier
const applyFog = () => { view.scene.fog.density = fogBase * (day ? 1 : fogK); };
// The values the owner tuned on this bench (2026-12-07): the page opens with them and Defaults brings them back.
// Night ones are multipliers of the game's light (1 = as in the game).
const SAVED = { gain: 0.8, size: 1.6, soft: 0.7, mgain: 1.35, mpaint: 0.45, msize: 1.4, msoft: 0.55,
  moon: 0.65, sky: 1, lanterns: 1, windows: 1.2, colorLoss: 0.95, fog: 1.3 };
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
    { id: 'fog', label: 'Fog', min: 0, max: 3, def: SAVED.fog, set: (v) => { fogK = v; applyFog(); } },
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
$('defaults').onclick = () => { for (const list of Object.values(CONTROLS)) for (const c of list) rows[c.id](c.def); };

// ---- time of day ----
function setTime(isDay) {
  day = isDay;
  view.setDay(isDay ? 1 : 0);
  setSkyArc(0.5, !isDay); // the sun (or the moon) where the lighting guide puts it, mid-way across the sky
  fogBase = view.scene.fog.density;
  applyFog();
  $('day').setAttribute('aria-pressed', String(isDay));
  $('night').setAttribute('aria-pressed', String(!isDay));
  $('dayCtl').hidden = !isDay;
  $('nightCtl').hidden = isDay;
}
$('day').onclick = () => setTime(true);
$('night').onclick = () => setTime(false);
setSunSpots(SPOTS, SAVED.gain);
set('gain', SAVED.gain);
setMoonSpots(MOON_SPOTS, SAVED.mgain);
set('mgain', SAVED.mgain);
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
