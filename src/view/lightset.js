// The light tuned on the lights.html bench, applied to the game (decided 2026-12-07 by the owner, on this fork): patches
// of sun breaking through the clouds by day, patches of moonlight by night (each in places of their own), and
// multipliers of the night's light. View applies it once when it is built (every page that draws the yard: the game,
// the bench, the lighting review); ?lightset=0 turns it off, to compare with the plain rig.
import { setSunSpots, setSunSpotShape, setMoonSpots, setMoonSpotShape, setMoonPaint, setNightK } from '../shaders/toon.js';

// Patches of sun: footprints on the ground { x, z, r: radius in m, k: relative strength }. In the yard (the fence runs
// at +-28 m) a few meters across, on the hills beyond tens of meters.
export const SPOTS = [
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
// Patches of moonlight: fewer and broader than the sun's (rare big glades of moonlight).
export const MOON_SPOTS = [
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
// The values the owner tuned on the bench (2026-12-07; the night ones retuned the same evening). By day: the sun
// patches' strength, size (radius multiplier) and soft edges. By night: the moon patches' strength, moonlit paint, size and soft edges, then multipliers of the
// night's light (1 = the plain rig): the moon, the sky fill, the lanterns, the windows and door, the color lost by
// moonlight, the fog.
export const LIGHT_SET = { gain: 0.8, size: 1.6, soft: 0.7, mgain: 2.4, mpaint: 0.55, msize: 1.55, msoft: 0.35,
  moon: 0.65, sky: 1, lanterns: 1, windows: 1.2, colorLoss: 0.95, fog: 1.3 };
export const LIGHT_OFF = { gain: 0, size: 1, soft: 0.5, mgain: 0, mpaint: 0, msize: 1, msoft: 0.5,
  moon: 1, sky: 1, lanterns: 1, windows: 1, colorLoss: 1, fog: 1 };

const off = typeof location !== 'undefined' && new URLSearchParams(location.search).get('lightset') === '0';
// The set as the page starts with it: LIGHT_SET, or nothing changed with ?lightset=0.
export const startSet = () => ({ ...(off ? LIGHT_OFF : LIGHT_SET) });

// Puts a set into the shared lighting (and the view's night fog). Any part may be left out.
export function applyLightSet(view, v = startSet()) {
  setSunSpots(SPOTS, v.gain);
  setSunSpotShape(v.size, v.soft);
  setMoonSpots(MOON_SPOTS, v.mgain);
  setMoonPaint(v.mpaint);
  setMoonSpotShape(v.msize, v.msoft);
  for (const k of ['moon', 'sky', 'lanterns', 'windows', 'colorLoss']) setNightK(k, v[k]);
  if (view) view.nightFog = v.fog;
}
