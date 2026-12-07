// The light test bench (lights.html): the yard and its backdrop as the game draws them, seen from afar, with no
// simulation, menu or network. Day / Night, and patches of sunlight scattered over the level and the hills, with
// their strength on a slider (setSunSpots in shaders/toon.js; the game itself keeps them off).
import { View } from './view/view.js';
import { setSkyArc, setSunSpots, setSunSpotGain } from './shaders/toon.js';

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

const view = new View(document.body);
const $ = (id) => document.getElementById(id);

// ---- time of day ----
let day = true;
function setTime(isDay) {
  day = isDay;
  view.setDay(isDay ? 1 : 0);
  setSkyArc(0.5, !isDay); // the sun (or the moon) where the lighting guide puts it, mid-way across the sky
  $('day').setAttribute('aria-pressed', String(isDay));
  $('night').setAttribute('aria-pressed', String(!isDay));
}
$('day').onclick = () => setTime(true);
$('night').onclick = () => setTime(false);

// ---- patch strength ----
const gain = $('gain');
function setGain(v) {
  v = Math.min(2, Math.max(0, Math.round(v * 20) / 20));
  gain.value = String(v);
  $('gainOut').textContent = v.toFixed(2);
  setSunSpotGain(v);
}
gain.oninput = () => setGain(+gain.value);
$('less').onclick = () => setGain(+gain.value - 0.1);
$('more').onclick = () => setGain(+gain.value + 0.1);
setSunSpots(SPOTS, +gain.value);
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
window.__lights = { view, cam, setGain, setTime, SPOTS }; // for scripted shots
