// Collision test for a digger: runs the real Sim headless (no browser) and drives one player into the morgue's walls,
// door and hatch, onto its tables and into the gaps between things, over the seams between ground boxes, past thin
// posts, the fence and headstones, into another digger and the hearse, at a walk, a run, and both with the jump held.
// It also knocks a digger down (the ragdoll a thrown thing, a crocodile's tail or the hearse makes of them) toward a
// wall and checks where they get up. Every physics step it reads the world and records what players report: going
// through a wall, sinking into something, getting stuck between two things, being flung.
//
//   node tests/collisions.mjs            every scenario, a summary table, exit code 1 if anything failed
//   node tests/collisions.mjs -v         also the worst run of each group, step by step (time, position, contacts)
//   node tests/collisions.mjs gap        only the scenarios whose name contains "gap"
//   node tests/collisions.mjs --gaps     only list the narrow gaps between colliders (static analysis)
//
// Incidents (each counted once per run):
//   through   the body's middle crossed a wall box's center plane while alongside it (not through an opening)
//   deep      a player sphere sank more than 8 cm into a static box (the ground of a dug plot excepted)
//   stuck     after the run, 0.6 s of walking back, left, right or on each moved the digger less than 30 cm
//   pinched   (information, not a failure) touching from two opposing sides at once for a quarter of a second or
//             longer: blocked by a gap narrower than a digger, say
//   flung     the physics added speed: horizontal speed rose by more than 1.2 m/s in one step beyond what steering
//             adds, or went above 7 m/s (running is 6.2)
//   popped    shoved upward without a jump: upward speed above 2 m/s
//   yanked    compared with what the stick alone would make of last step's velocity: faster by more than 0.6 m/s, or
//             turned more than 100 degrees from it (a surface can only take parts of a motion away)
//   air-jump  a jump began with more than 15 cm of air under the feet (a double jump off an edge met in mid-air)
//   sank      the feet below the ground's top (y < -0.06) outside a dug plot
//   lost      the sim put the player back at the spawn (fell out of the world)
//   inside    a knocked-down digger got up inside the morgue though they fell outside it, or the other way round
//   bad-end   the scenario's own check at the end failed (e.g. not standing on top of a grave filled under you)
//   see-through  the first-person eye came closer to a wall (or another solid thing) than the camera's near plane
//             reaches: the picture cuts into it and shows what is behind
import * as CANNON from 'cannon-es';
import { Sim } from '../src/sim/game.js';
import { MORGUE, PLOTS, PLOT_HALF, staticBoxes, morgueBoxes, LANTERNS, DECOR, FENCE, TRUCK, ROAD_Z, FENCE_SECTIONS, insideMorgue } from '../src/shared/layout.js';

const args = process.argv.slice(2), VERBOSE = args.includes('-v'), GAPS_ONLY = args.includes('--gaps'), only = args.find((a) => !a.startsWith('-'));
const STEP = 1 / 60;
const SPHERES = [[0.32, 0.32], [0.3, 1.0], [0.27, 1.65]]; // radius, height above the feet (as in Sim.addPlayer)
const WIDTH = 0.64; // the digger's widest sphere
const EYE_FWD = 0.05, NEAR_REACH = 0.09; // as view.js has them (EYE_FWD, near 0.06 and its corners)

// ---- the static world as the physics has it ----
const fenceBoxes = FENCE_SECTIONS.flatMap((f) => f.pieces.map(([p0, p1]) => {
  const c = (p0 + p1) / 2, half = (p1 - p0) / 2;
  return f.axis === 'z' ? { c: [c, 1, f.at], h: [half, 1, 0.15], fence: 1 } : { c: [f.at, 1, c], h: [0.15, 1, half], fence: 1 };
}));
const BOXES = [...staticBoxes(), ...fenceBoxes].map((b) => ({ ...b, cos: Math.cos(b.ry || 0), sin: Math.sin(b.ry || 0), ground: b.c[1] === -2 }));
const WALLS = morgueBoxes(false);
const local = (b, x, y, z) => { const dx = x - b.c[0], dz = z - b.c[2]; return [dx * b.cos - dz * b.sin, y - b.c[1], dx * b.sin + dz * b.cos]; };
function depthIn(b, x, y, z, r) { // > 0: how deep a sphere sits in an (y-rotated) box
  const [lx, ly, lz] = local(b, x, y, z);
  const qx = Math.abs(lx) - b.h[0], qy = Math.abs(ly) - b.h[1], qz = Math.abs(lz) - b.h[2];
  return r - (Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0));
}
const inPlot = (x, z) => PLOTS.some((p) => Math.abs(x - p.x) < PLOT_HALF.x + 0.35 && Math.abs(z - p.z) < PLOT_HALF.z + 0.35);
const thin = (w) => (w.h[0] < w.h[2] ? 0 : 2); // a wall's thin axis: 0 = x, 2 = z
const what = (b) => (b.wall ? 'wall' : b.fence ? 'fence' : b.ground ? 'ground' : 'prop');

// ---- static analysis: gaps narrower than a digger between two things a digger can get between ----
// Axis-aligned boxes only (headstones lean a little: treated by their unrotated footprint, which is close enough).
function narrowGaps() {
  const solid = BOXES.filter((b) => !b.ground && b.c[1] + b.h[1] > 0.45 && b.c[1] - b.h[1] < 1.6); // reaches a digger's legs and body
  const out = [];
  for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) {
    const a = solid[i], b = solid[j];
    for (const [ax, ot] of [[0, 2], [2, 0]]) {
      const gap = Math.abs(a.c[ax] - b.c[ax]) - a.h[ax] - b.h[ax];
      const overlap = Math.min(a.c[ot] + a.h[ot], b.c[ot] + b.h[ot]) - Math.max(a.c[ot] - a.h[ot], b.c[ot] - b.h[ot]);
      if (gap > 0.04 && gap < WIDTH + 0.1 && overlap > 0.1) {
        const mid = [0, 0, 0];
        mid[ax] = (a.c[ax] + Math.sign(b.c[ax] - a.c[ax]) * a.h[ax] + b.c[ax] - Math.sign(b.c[ax] - a.c[ax]) * b.h[ax]) / 2;
        mid[ot] = (Math.max(a.c[ot] - a.h[ot], b.c[ot] - b.h[ot]) + Math.min(a.c[ot] + a.h[ot], b.c[ot] + b.h[ot])) / 2;
        out.push({ gap: +gap.toFixed(2), axis: ax === 0 ? 'x' : 'z', at: [+mid[0].toFixed(2), +mid[2].toFixed(2)], a: `${what(a)} ${a.c.map((v) => +v.toFixed(2))}`, b: `${what(b)} ${b.c.map((v) => +v.toFixed(2))}`, lowTop: +Math.min(a.c[1] + a.h[1], b.c[1] + b.h[1]).toFixed(2) });
      }
    }
  }
  return out.sort((x, y) => x.gap - y.gap);
}
const GAPS = narrowGaps();
if (GAPS_ONLY) { console.table(GAPS); process.exit(0); }

function freshSim(players = 1) {
  const sim = new Sim({ dayLen: 9999, nightLen: 9999 });
  const ps = [];
  for (let i = 0; i < players; i++) ps.push(sim.addPlayer('T' + i));
  const t = sim.truck; // the hearse stays away unless a scenario wants it
  t.body.position.x = t.cage.position.x = 300; t.state = 'gone';
  return { sim, ps };
}

// ---- one run ----
// sc: { name, from: [x, z], yaw (0 faces +z, PI/2 faces +x), run, jump, secs, setup(sim, ps), each(sim, ps, i) }
function runScenario(sc) {
  const { sim, ps } = freshSim(sc.players || 1), p = ps[0];
  p.body.position.set(sc.from[0], sc.fromY ?? 0.05, sc.from[1]);
  p.body.velocity.setZero();
  p.yaw = sc.yaw;
  Object.assign(p.input, { mx: 0, mz: 0, yaw: sc.yaw, run: !!sc.run, jump: false });
  if (sc.setup) sc.setup(sim, ps);
  for (let i = 0; i < 12; i++) sim.step(STEP); // settle, standing
  p.input.mz = sc.still ? 0 : 1; p.input.jump = !!sc.jump;
  if (sc.start) sc.start(sim, ps);
  const inc = [], once = new Set();
  let prev = p.body.velocity.clone(), maxDeep = 0, maxSpeed = 0, wedgeT = 0;
  const startInside = insideMorgue(p.body.position.x, p.body.position.z);
  const side = WALLS.map(() => 0);
  const n = Math.round(sc.secs / STEP);
  for (let i = 0; i < n; i++) {
    if (sc.each) sc.each(sim, ps, i);
    const wasGrounded = p.grounded, before = sim.feet(p).clone(), jumpT0 = p.jumpT;
    sim.step(STEP);
    if (p.rag) { // knocked down: watch the ragdoll's parts instead
      for (const rb of p.rag.bodies) maxSpeed = Math.max(maxSpeed, rb.velocity.length());
      prev = p.body.velocity.clone();
      continue;
    }
    const b = p.body, q = b.position, v = b.velocity, t = +(i * STEP).toFixed(2);
    // contacts: the physics engine's, plus the character controller's (capsule.js), which stops short of what it meets
    const cons = sim.world.contacts.filter((c) => c.bi === b || c.bj === b).map((c) => (c.bi === b ? c.ni.clone().negate() : c.ni.clone()))
      .concat((p.ccHits || []).map((hh) => hh.n));
    const add = (kind, extra = {}) => { if (!VERBOSE && once.has(kind)) return; once.add(kind); inc.push({ kind, t, at: [q.x, q.y, q.z], normals: cons, ...extra }); };
    if (Math.hypot(q.x - before.x, q.z - before.z) > 3 && !sc.knock) { add('lost'); break; }
    for (const [r, hy] of SPHERES) for (const bx of BOXES) {
      const d = depthIn(bx, q.x, q.y + hy, q.z, r);
      if (bx.ground && inPlot(q.x, q.z)) continue;
      if (d > maxDeep) maxDeep = d;
      if (d > 0.08) add('deep', { depth: +d.toFixed(3), what: what(bx), box: bx.c.map((c) => +c.toFixed(2)) });
    }
    // through a wall: the body's middle changed sides of a wall box while level with it and alongside it
    WALLS.forEach((w, k) => {
      const ax = thin(w), al = ax === 0 ? 2 : 0, mid = q.y + 1.0, pc = [q.x, mid, q.z];
      const level = Math.abs(mid - w.c[1]) < w.h[1] + 0.2, along = Math.abs(pc[al] - w.c[al]) < w.h[al] - 0.05;
      if (!(level && along && Math.abs(pc[ax] - w.c[ax]) < w.h[ax] + 0.5)) { side[k] = 0; return; }
      const s = Math.sign(pc[ax] - w.c[ax]);
      if (side[k] && s && s !== side[k]) add('through', { wall: w.c.map((c) => +c.toFixed(2)) });
      if (s) side[k] = s;
    });
    // wedged: horizontal contact normals pointing at each other
    const hor = cons.map((nn) => [nn.x, nn.z]).filter(([x, z]) => Math.hypot(x, z) > 0.4).map(([x, z]) => [x / Math.hypot(x, z), z / Math.hypot(x, z)]);
    let opposed = false;
    for (let a = 0; a < hor.length; a++) for (let c = a + 1; c < hor.length; c++) if (hor[a][0] * hor[c][0] + hor[a][1] * hor[c][1] < -0.5) opposed = true;
    wedgeT = opposed ? wedgeT + STEP : 0;
    if (wedgeT >= 0.25) add('pinched', { normals: cons });
    // flung: speed the physics added (steering adds at most 14h of the gap to the running speed per step)
    const hs = Math.hypot(v.x, v.z), hs0 = Math.hypot(prev.x, prev.z), sp = sc.run ? 6.2 : 3.6;
    const steerGain = Math.max(0, sp - hs0) * Math.min(1, STEP * (p.grounded ? 14 : 3)); // p.grounded: what the sim steered with this step
    maxSpeed = Math.max(maxSpeed, Math.hypot(hs, v.y));
    if (hs > 7) add('flung', { speed: +hs.toFixed(2) });
    else if (hs - hs0 - steerGain > 1.2) add('flung', { gain: +(hs - hs0 - steerGain).toFixed(2) });
    if (v.y > 2 && v.y - prev.y > 0.5 && Math.abs(sim.time - p.jumpT) > 0.02) add('popped', { vy: +v.y.toFixed(2) });
    // yanked: the direction of travel changed in one step more than sliding along something allows (a slide that turns
    // you by an angle keeps at most its cosine of your speed), or turned you round
    // what the stick alone makes of last step's velocity (the sim steers toward it by 14h on the ground, 3h in the air,
    // grounded as the sim saw it at the start of this step, which is what p.grounded holds after it);
    // a surface can only take parts of that away, so ending up faster, or turned more than 100 degrees from it, is a yank
    {
      const k = Math.min(1, STEP * (p.grounded ? 14 : 3)), mz = p.input.mz || 0;
      const ex = prev.x + (Math.sin(p.yaw) * sp * mz - prev.x) * k, ez = prev.z + (Math.cos(p.yaw) * sp * mz - prev.z) * k, he = Math.hypot(ex, ez);
      const turn = Math.abs(Math.atan2(ex * v.z - ez * v.x, ex * v.x + ez * v.z));
      if (hs > he + 0.6 || (he > 1.5 && hs > 1 && turn > (100 * Math.PI) / 180)) add('yanked', { turn: Math.round((turn * 180) / Math.PI), speed: +hs.toFixed(2), expected: +he.toFixed(2) });
    }
    if (q.y < -0.06 && !inPlot(q.x, q.z)) add('sank', { y: +q.y.toFixed(3) });
    // a jump that began with nothing under the feet (a double jump off an edge met in mid-air); the feet stand on an edge
    // anywhere under the capsule's round bottom (capsule.js: FOOT_Y), so look for the floor over its whole radius
    if (p.jumpT !== jumpT0) { const fl = Math.max(...[[0, 0], ...Array.from({ length: 16 }, (_, k) => [Math.cos((k * Math.PI) / 8) * 0.32, Math.sin((k * Math.PI) / 8) * 0.32])].map(([ox, oz]) => sim.groundY(before.x + ox, before.y + 0.3, before.z + oz))); if (before.y - fl > 0.15) add('air-jump', { feet: +before.y.toFixed(2), above: +(before.y - fl).toFixed(2) }); }
    // the first-person eye (view.js: over the feet, EYE_FWD forward, at the head's height + 6 cm) closer to a solid
    // face than the corners of the camera's near plane (near 0.06 m: ~0.09 m to its corners at 74 degrees and 16:9):
    // the view cuts into the wall and shows what is behind it
    const eye = [q.x + Math.sin(p.yaw) * EYE_FWD, q.y + 1.71, q.z + Math.cos(p.yaw) * EYE_FWD];
    for (const bx of BOXES) if (!bx.ground && depthIn(bx, eye[0], eye[1], eye[2], NEAR_REACH) > 0) { add('see-through', { what: what(bx), box: bx.c.map((c) => +c.toFixed(2)) }); break; }
    prev = v.clone();
  }
  // can they get out? walk for 0.6 s each way: less than 30 cm every way and they are stuck
  if (!p.rag && !sc.knock && !sc.still) {
    Object.assign(p.input, { mz: 0, run: false, jump: false });
    for (let i = 0; i < 90; i++) { // land first (in the air there is little control); a jump may have just begun
      sim.step(STEP);
      if (i > 3 && p.grounded && Math.abs(p.body.velocity.y) < 0.5) break;
    }
    // back the way it came first, then left, right and on: stuck only if none of them gets it 30 cm away
    let free = false;
    for (const [mx, mz] of [[0, -1], [-1, 0], [1, 0], [0, 1]]) {
      const q0 = p.body.position.clone();
      Object.assign(p.input, { mx, mz });
      for (let i = 0; i < 36; i++) sim.step(STEP);
      const q1 = p.body.position;
      if (Math.hypot(q1.x - q0.x, q1.z - q0.z) >= 0.3) { free = true; break; }
    }
    const q1 = p.body.position;
    if (!free) inc.push({ kind: 'stuck', t: sc.secs, at: [q1.x, q1.y, q1.z], normals: (p.ccHits || []).map((hh) => hh.n) });
  }
  if (sc.end) { const msg = sc.end(sim, ps); if (msg) inc.push({ kind: 'bad-end', t: sc.secs, at: [p.body.position.x, p.body.position.y, p.body.position.z], normals: [], msg }); }
  if (sc.knock) { // where did they get up?
    if (p.rag) sim.getUp(p);
    const q = p.body.position;
    if (insideMorgue(q.x, q.z) !== startInside) inc.push({ kind: 'inside', t: sc.secs, at: [q.x, q.y, q.z], normals: [] });
  }
  return { inc, maxDeep, maxSpeed };
}

// ---- scenarios ----
const M = MORGUE, doorX = (M.door[0] + M.door[1]) / 2, hatchX = (M.hatch[0] + M.hatch[1]) / 2;
const GAITS = [['walk', { run: false, jump: false }], ['run', { run: true, jump: false }], ['walk+jump', { run: false, jump: true }], ['run+jump', { run: true, jump: true }]];
const sweep = (name, at, yaw, dists, extra = {}) => dists.map((d) => ({
  name: `${name}@${d.toFixed(2)}`, group: name, from: [at[0] - Math.sin(yaw) * d, at[1] - Math.cos(yaw) * d], yaw, secs: 1.6 + d / 3.6, ...extra,
}));
const range = (a, b, s) => { const out = []; for (let x = a; x <= b + 1e-9; x += s) out.push(x); return out; };
const D = range(0.7, 4.0, 0.15);
const walking = [
  // straight at the walls (the jump meets the wall at every phase of its arc), from outside and from inside
  ...sweep('wall-S-out', [-6, M.z0], 0, D),
  ...sweep('wall-S-in', [-1.5, M.z0], Math.PI, D),
  ...sweep('wall-N-out', [-6, M.z1], Math.PI, D),
  ...sweep('wall-E-out', [M.x1, 8.9], -Math.PI / 2, D),
  ...sweep('wall-S-slant', [-6, M.z0], 1.05, D), // 30 degrees off along the wall
  // the openings: the door (lintel at 2.2 m), the hatch (sill 0.9 m, top 2.0 m) from both sides, the jambs
  ...sweep('door', [doorX, M.z0], 0, D),
  ...sweep('door-in-out', [doorX, M.z0], Math.PI, D),
  ...sweep('door-jamb', [M.door[1] - 0.15, M.z0], 0, D),
  ...sweep('hatch-out', [hatchX, M.z1], Math.PI, D),
  ...sweep('hatch-in', [hatchX + 1.0, M.z1], 0, D.filter((d) => d > 1.6)),
  ...sweep('hatch-jamb', [M.hatch[0] + 0.1, M.z1], Math.PI, D),
  // hugging a wall at a run (the stick a little into it) past the door and the jambs, and round the building's corners
  ...[0.15, 0.3, 0.5].flatMap((into) => [
    { name: `hug-S-out@${into}`, group: 'hug wall S outside past the door', from: [M.x0 + 1.5, M.z0 - 0.6], yaw: Math.PI / 2 - into, secs: 5 },
    // (a coffin stands on the chapel bier on this line; diggers meet coffins through the physics engine, not the
    // controller, so bumping into it or landing on its edge jolts a little: allowed until coffins are made solid)
    { name: `hug-S-in@${into}`, group: 'hug wall S inside past the door', from: [M.x0 + 2, M.z0 + 0.6], yaw: Math.PI / 2 + into, secs: 5, allow: ['yanked', 'flung'] },
    { name: `hug-N-out@${into}`, group: 'hug wall N outside to the corner', from: [M.x1 - 6, M.z1 + 0.6], yaw: Math.PI / 2 + into, secs: 2.5 },
    { name: `hug-E-out@${into}`, group: 'hug wall E outside to the corner', from: [M.x1 + 0.6, M.z1 - 2], yaw: Math.PI + into, secs: 3 },
  ]),
  // rounding a corner: along a wall, then the stick swings round it (as a player steers round)
  ...[[M.x1 - 4, M.z0 - 0.6, Math.PI / 2, -1, 'round the SE corner'], [M.x1 - 4, M.z1 + 0.6, Math.PI / 2, 1, 'round the NE corner'], [M.door[0] - 3, M.z0 - 0.6, Math.PI / 2, 1, 'round the jamb into the door'], [M.door[1] + 3, M.z0 - 0.6, -Math.PI / 2, -1, 'round the other jamb into the door']].flatMap(([x, z, yaw, turn, label]) => [0.35, 0.55, 0.8].map((t0) => ({
    name: `round ${label}@${t0}`, group: label, from: [x, z], yaw, secs: 2.5,
    each: (sim, ps, i) => { const t = i / 60, y = yaw + turn * Math.min(1, Math.max(0, (t - t0) * 3)) * (Math.PI / 2); ps[0].yaw = ps[0].input.yaw = y; },
  }))),
  // tables and furniture inside, jumped onto (they stand half a meter from the walls: see the gaps)
  ...sweep('intake-table', [M.table.x, M.table.z - M.table.hz], 0, D.filter((d) => d < 3)),
  ...sweep('chapel-bier', [M.chapel.x, M.chapel.z + M.chapel.hz], Math.PI, D.filter((d) => d < 3)),
  ...sweep('office-desk', [8.6, 11.1], 0, D.filter((d) => d < 3.5)),
  // the yard
  { name: 'seams-z', from: [-12, 5.5], yaw: Math.PI, secs: 3.2 },
  { name: 'seams-plot-rims', from: [-13, 3.2 + PLOT_HALF.z + 0.25], yaw: Math.PI / 2, secs: 5 },
  { name: 'flat-control', from: [-20, -8], yaw: Math.PI / 2, secs: 3 },
  ...sweep('lantern', [LANTERNS[0][0], LANTERNS[0][1]], 0, range(1, 3, 0.5)),
  // every lantern post, met off-center (the post brushes the digger's side) from four directions, the jump at every phase
  ...LANTERNS.flatMap(([x, z], li) => [0, Math.PI / 2, Math.PI, -Math.PI / 2].flatMap((yaw) => [-0.3, 0.15].flatMap((off) =>
    sweep(`lantern${li}-side`, [x + Math.cos(yaw) * off, z - Math.sin(yaw) * off], yaw, range(0.8, 3.2, 0.3)).map((s) => ({ ...s, group: 'lantern posts, off-center' }))))),
  // the building's outer corners, run at diagonally, the jump at every phase
  ...[[M.x0, M.z0, -1, -1], [M.x1, M.z0, 1, -1], [M.x0, M.z1, -1, 1], [M.x1, M.z1, 1, 1]].flatMap(([x, z, sx, sz]) => [-0.25, 0, 0.25].flatMap((skew) =>
    sweep(`corner${sx}${sz}`, [x + sx * 0.12, z + sz * 0.12], Math.atan2(-sx, -sz) + skew, range(0.8, 3.5, 0.3)).map((s) => ({ ...s, group: 'outer corners, diagonal' })))),
  ...sweep('tree', [DECOR.trees[4].x, DECOR.trees[4].z], 0, range(1, 3, 0.5)),
  ...sweep('headstone', [DECOR.stones[3].x, DECOR.stones[3].z], 0.2, range(1, 3, 0.25)),
  ...sweep('fence', [0, -FENCE], Math.PI, range(1, 3, 0.25)),
  { name: 'dug-grave', from: [PLOTS[1].x, PLOTS[1].z - 4], yaw: 0, secs: 3, setup: (sim) => sim.setDepth(sim.plots[1], 1.6) },
  { // standing in an open grave when it is filled: the floor jumps up 1.6 m around you; you should end up on top
    name: 'grave-filled-under', from: [PLOTS[1].x, PLOTS[1].z], fromY: -1.55, yaw: 0, secs: 1.5, still: true,
    setup: (sim) => sim.setDepth(sim.plots[1], 1.6),
    each: (sim, ps, i) => { if (i === 20) sim.setDepth(sim.plots[1], 0); },
    end: (sim, ps) => { const q = ps[0].body.position; return q.y < -0.05 ? `ended at y=${q.y.toFixed(2)}` : null; },
  },
  // diggers meet each other through the physics engine (they can bump and shove), so a jump onto a friend's head bounces
  // off it a little: allowed
  ...sweep('other-digger', [-6, 0], 0, range(1, 3, 0.5), { players: 2, allow: ['popped'], setup: (sim, ps) => { ps[1].body.position.set(-6, 0.05, 0.4); } }),
  // the hearse parked at the hatch; arriving while you stand in its lane
  ...sweep('hearse-parked', [1, ROAD_Z - TRUCK.half[2]], Math.PI, range(1, 4, 0.5), {
    setup: (sim) => { const t = sim.truck; t.body.position.x = t.cage.position.x = 1; t.state = 'wait'; t.t = sim.time; },
  }),
  ...[3, 6, 9].map((x) => ({
    name: `hearse-arrives@x${x}`, group: 'hearse-arrives', from: [x, ROAD_Z], yaw: 0, secs: 4, still: true,
    setup: (sim) => { const t = sim.truck; t.body.position.x = t.cage.position.x = 16; t.state = 'arrive'; },
  })),
  // every narrow gap the static analysis finds: run (and jump) into its middle from both sides
  ...GAPS.map((g, k) => ({ ...g, k })).filter((g) => g.gap >= 0.2).flatMap((g) => { // narrower ones cannot be entered at all
    const k = g.k;
    const n = g.axis === 'x' ? [0, 1] : [1, 0]; // approach across the gap's length, i.e. along the gap
    return [1, -1].flatMap((s) => [1.2, 2.2].map((d) => ({
      name: `gap${k}(${g.gap}m ${g.a.split(' ')[0]}/${g.b.split(' ')[0]})${s > 0 ? '+' : '-'}@${d}`, group: `gap${k} ${g.gap}m ${g.a.split(' ')[0]}-${g.b.split(' ')[0]} at ${g.at}`,
      from: [g.at[0] - n[0] * s * d, g.at[1] - n[1] * s * d], yaw: Math.atan2(n[0] * s, n[1] * s), secs: 1.5 + d / 3.6,
    })));
  }),
];
// knocked down near a wall: a ragdoll flung toward the morgue at the speeds the game uses (a crocodile's tail: 5 m/s;
// the hearse: up to 9 m/s), from outside and from inside; where do they get up?
const knocks = [[5, 3.5], [7, 4], [9, 5]].flatMap(([sp, up]) => [
  { name: `knock-S-out@${sp}`, group: 'knock wall S from outside', from: [-6, M.z0 - 1.2], yaw: 0, dir: [0, 1] },
  { name: `knock-S-in@${sp}`, group: 'knock wall S from inside', from: [-6, M.z0 + 1.2], yaw: Math.PI, dir: [0, -1] },
  { name: `knock-N-out@${sp}`, group: 'knock wall N from outside', from: [-6, M.z1 + 1.2], yaw: Math.PI, dir: [0, -1] },
  { name: `knock-hatch@${sp}`, group: 'knock at the hatch from outside', from: [hatchX, M.z1 + 1.2], yaw: Math.PI, dir: [0, -1] },
].map((k) => ({
  ...k, secs: 2.5, knock: true, still: true, run: false, jump: false, name: `${k.name}`,
  start: (sim, ps) => sim.toRagdoll(ps[0], new CANNON.Vec3(k.dir[0] * sp, up, k.dir[1] * sp)),
})));
const scenarios = [
  ...walking.flatMap((s) => GAITS.map(([g, o]) => ({ ...s, ...o, name: `${s.name}/${g}`, group: `${s.group || s.name} / ${g}` }))),
  ...knocks,
].filter((s) => !only || s.name.includes(only) || s.group.includes(only));

// ---- run and report ----
const KINDS = ['through', 'deep', 'stuck', 'flung', 'yanked', 'popped', 'air-jump', 'sank', 'lost', 'inside', 'see-through', 'bad-end'];
const INFO = ['pinched']; // shown, not failures
const groups = new Map();
for (const sc of scenarios) {
  const r = runScenario(sc);
  const g = groups.get(sc.group) || { runs: 0, failed: 0, maxDeep: 0, maxSpeed: 0, ...Object.fromEntries(KINDS.map((k) => [k, 0])), worst: null };
  g.runs++;
  g.maxDeep = Math.max(g.maxDeep, r.maxDeep);
  g.maxSpeed = Math.max(g.maxSpeed, r.maxSpeed);
  const all = new Set(r.inc.map((i) => i.kind)), kinds = new Set([...all].filter((k) => KINDS.includes(k) && !(sc.allow || []).includes(k)));
  for (const k of all) g[k] = (g[k] || 0) + 1;
  if (kinds.size) { g.failed++; if (!g.worst || kinds.size > g.worst.kinds) g.worst = { name: sc.name, inc: r.inc, kinds: kinds.size }; }
  groups.set(sc.group, g);
}
const rows = [...groups].map(([name, g]) => ({ name, runs: g.runs, failed: g.failed, ...Object.fromEntries([...KINDS, ...INFO].map((k) => [k, g[k] || ''])), 'deep cm': +(g.maxDeep * 100).toFixed(1), 'top m/s': +g.maxSpeed.toFixed(1) }));
console.table(rows.filter((r) => r.failed || !VERBOSE));
if (VERBOSE) for (const [, g] of groups) {
  if (!g.worst) continue;
  console.log(`\n== ${g.worst.name}`);
  const seen = new Set();
  for (const i of g.worst.inc) {
    const key = `${i.kind}:${Math.floor(i.t * 10)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const extra = Object.entries(i).filter(([k]) => !['kind', 't', 'at', 'normals'].includes(k)).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(',') : v}`).join(' ');
    console.log(`  t=${i.t.toFixed(2)} ${i.kind} ${extra} at (${i.at.map((v) => v.toFixed(2)).join(', ')}) contacts: ${i.normals.map((n) => `(${n.x.toFixed(2)},${n.y.toFixed(2)},${n.z.toFixed(2)})`).join(' ') || 'none'}`);
  }
}
const failed = rows.reduce((s, r) => s + r.failed, 0), runs = rows.reduce((s, r) => s + r.runs, 0);
console.log(`${runs} runs, ${failed} with incidents; ${GAPS.length} gaps narrower than a digger (node tests/collisions.mjs --gaps)`);
process.exitCode = failed ? 1 : 0;
