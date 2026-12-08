import * as CANNON from 'cannon-es';

// A digger's movement against the solid world: a character controller in the manner of a game engine's (sweep and
// slide), layered on the digger's physics body.
//
// Why: the physics engine on its own lets a moving body sink into what it hits and pushes it back out over a few
// steps. A digger running at 6 m/s sank 10 cm into walls (the first-person eye then saw through them), wedged in gaps
// narrower than itself, was shoved sideways by the lintel over the door and launched upward by the top edges of low
// things like a ramp (tests/collisions.mjs measures all of it).
//
// How: each step the sim works out where the digger wants to go (steering, the jump, gravity). This module moves an
// upright capsule that encloses the body's physics spheres along that path against every static and kinematic box a
// digger collides with (ground, morgue, fence, gates, headstones, plot floors, the hearse), stops it a skin's width
// short of the first one hit and slides along it, up to four times per step. Then it sets the body's velocity to
// exactly what carries it to that spot in the physics step, so nothing solid is ever overlapped and the engine has
// nothing to push back. Things that move freely (coffins, bodies, other diggers, zombies) still meet the digger
// through the physics engine as before.
//
// A capsule, not the three spheres themselves: between round spheres stacked on each other an edge (a lantern post,
// a wall's corner or top) met in a "waist" or on a sphere's flank gives a slanted normal, and a slanted normal turns a
// jump's vertical speed into a sideways shove. A capsule's side is straight up and down, so anything met by the side
// gives a level normal that only stops; slanted contacts are left to the two round ends.
//
// The rules of a game controller, not of physics:
//   - under the feet (normal pointing up more than ~60 degrees): stands on it, stops the fall, grounded;
//   - over the head (normal pointing down): only stops the rise, a head bump never shoves sideways;
//   - the side: stops the motion into it and slides along, nothing else;
//   - the flank of an end (an edge beside the feet or the head): slid off gently, never lifting and never faster
//     sideways than GAIN more than before;
//   - resting in a crease (an edge under the feet, a wall beside) counts as standing, so a jump gets you out;
//   - a standing digger that is blocked tries the move again raised by up to STEP_UP (kept only if it got further).

const SKIN = 0.01;           // how far short of a surface the capsule stops
const FLOOR_Y = 0.65;        // normals steeper than this are floors
const FOOT_Y = 0.5;          // an edge under the feet this steep holds them (stand, jump)
const CEIL_Y = -0.3;         // normals below this are ceilings
const ITER = 4;              // slides per step
const STEP_UP = 0.25;        // how high a standing digger steps up onto an edge in its way (a low curb, a pocket's rim)
const GAIN = 1.0;            // m/s: the most sideways speed sliding off an edge may add
const _q = new CANNON.Quaternion();

// The world's solid boxes, each upright: { c: center, ax: [3 unit axes, ax[1] straight up], h: [3 half extents],
// r: bounding radius, body }. A box tipped off upright is taken as its axis-aligned bounds. Read live each step (fence
// sections and gates come and go, plot floors move, the hearse drives).
export function solidBoxes(world, bit) {
  const out = [];
  for (const b of world.bodies) {
    if (b.type === CANNON.Body.DYNAMIC || b.ent) continue; // movers, and the kinematic ghosts of risen bodies, are not walls
    if (!(b.collisionFilterMask & bit) || !b.collisionFilterGroup) continue;
    for (let i = 0; i < b.shapes.length; i++) {
      const s = b.shapes[i];
      if (!(s instanceof CANNON.Box)) continue;
      const c = new CANNON.Vec3();
      b.quaternion.vmult(b.shapeOffsets[i], c);
      c.vadd(b.position, c);
      b.quaternion.mult(b.shapeOrientations[i], _q);
      let ax = [new CANNON.Vec3(1, 0, 0), new CANNON.Vec3(0, 1, 0), new CANNON.Vec3(0, 0, 1)].map((a) => _q.vmult(a, a));
      let h = [s.halfExtents.x, s.halfExtents.y, s.halfExtents.z];
      if (Math.abs(ax[1].y) < 0.999) { // tipped: its axis-aligned bounds
        const e = [0, 1, 2].map((k) => Math.abs(ax[0].toArray()[k]) * h[0] + Math.abs(ax[1].toArray()[k]) * h[1] + Math.abs(ax[2].toArray()[k]) * h[2]);
        ax = [new CANNON.Vec3(1, 0, 0), new CANNON.Vec3(0, 1, 0), new CANNON.Vec3(0, 0, 1)];
        h = e;
      }
      out.push({ c, ax, h, r: Math.hypot(h[0], h[1], h[2]), body: b });
    }
  }
  return out;
}

// The capsule around a body's spheres: an upright segment from y0 to y1 above the feet, radius r.
function capsuleOf(body) {
  let y0 = Infinity, top = -Infinity, r = 0;
  for (let i = 0; i < body.shapes.length; i++) {
    const s = body.shapes[i];
    if (!(s instanceof CANNON.Sphere)) continue;
    const o = body.shapeOffsets[i];
    y0 = Math.min(y0, o.y);
    top = Math.max(top, o.y + s.radius);
    r = Math.max(r, s.radius);
  }
  return { y0, y1: Math.max(y0, top - r), r };
}

// Distance from an upright segment (at x, z, from height ya up to yb) to an upright box, and the normal pointing out
// of the box toward the segment's nearest point; negative when they overlap (then the normal is the shortest way out).
function capDist(box, x, ya, yb, z, out) {
  const a0 = box.ax[0], a2 = box.ax[2], h0 = box.h[0], h2 = box.h[2];
  const dx = x - box.c.x, dz = z - box.c.z;
  const lx = dx * a0.x + dz * a0.z, lz = dx * a2.x + dz * a2.z;
  const ox = lx - Math.max(-h0, Math.min(h0, lx)), oz = lz - Math.max(-h2, Math.min(h2, lz));
  const dh = Math.hypot(ox, oz);
  const bot = box.c.y - box.h[1], top = box.c.y + box.h[1];
  const dv = ya > top ? ya - top : yb < bot ? bot - yb : 0, sv = ya > top ? 1 : -1;
  if (dh > 1e-9 || dv > 0) {
    const d = Math.hypot(dh, dv);
    const hx = dh > 1e-9 ? (a0.x * ox + a2.x * oz) / dh : 0, hz = dh > 1e-9 ? (a0.z * ox + a2.z * oz) / dh : 0;
    out.x = (hx * dh) / d; out.z = (hz * dh) / d; out.y = dv > 0 ? (sv * dv) / d : 0;
    return d;
  }
  // overlapping: out through the nearest side, over the top or under the bottom
  const ex = h0 - Math.abs(lx), ez = h2 - Math.abs(lz), eu = top - ya, ed = yb - bot;
  const m = Math.min(ex, ez, eu, ed);
  if (m === eu) out.set(0, 1, 0);
  else if (m === ed) out.set(0, -1, 0);
  else if (m === ex) { const s = lx >= 0 ? 1 : -1; out.set(a0.x * s, 0, a0.z * s); }
  else { const s = lz >= 0 ? 1 : -1; out.set(a2.x * s, 0, a2.z * s); }
  return -m;
}

// The sweep: the first fraction t of the move D (0..1) at which the capsule (feet at P) meets a box, by conservative
// advancement (the distance to a box changes no faster than the capsule moves, so stepping by it never skips past a
// surface). Returns { t, n } or null.
function sweepCap(box, P, D, len, cap, R) {
  const n = new CANNON.Vec3();
  let t = 0;
  for (let k = 0; k < 24; k++) {
    const x = P.x + D.x * t, y = P.y + D.y * t, z = P.z + D.z * t;
    const d = capDist(box, x, y + cap.y0, y + cap.y1, z, n) - R;
    if (d < 1e-4) {
      // touching: a hit only if the move goes noticeably into the box. A move that only grazes it (sliding down past
      // an edge at exactly the skin's distance, say) is let through: counting it as a hit stopped the move dead every
      // time (a digger hung in mid-air beside a lantern post), and the hair it may sink in is pushed out next step.
      if (D.x * n.x + D.y * n.y + D.z * n.z < -0.02 * len) return { t, n };
      return null;
    }
    t += d / len;
    if (t > 1) return null;
  }
  return null;
}

// What a surface does to the part of a move (or a velocity) v that heads into it; gain: the most sideways speed (or
// distance, for a move) the slide may add. It only ever takes motion away, never redirects it into a shove:
//   under the feet: stops the fall and the level part of the motion into it;
//   over the head: stops the rise and the level part of the motion into it;
//   the side (a level normal): takes away the motion into it;
//   the flank of an end: an ordinary slide, but never lifting and never more than gain faster sideways than base (the
//   level speed before the first slide of the step, so two edges met in one step cannot add a gain each).
function stop(v, n, gain, base = Math.hypot(v.x, v.z)) {
  if (n.y >= FOOT_Y || n.y <= CEIL_Y) {
    if (n.y >= FOOT_Y && v.y < 0) v.y = 0;
    if (n.y <= CEIL_Y && v.y > 0) v.y = 0;
    const hl = Math.hypot(n.x, n.z);
    if (hl > 0.05) {
      const hx = n.x / hl, hz = n.z / hl, d = v.x * hx + v.z * hz;
      if (d < 0) { v.x -= hx * d; v.z -= hz * d; }
    }
    return;
  }
  const vy = v.y, h0 = Math.min(base, Math.hypot(v.x, v.z)), d = v.x * n.x + v.y * n.y + v.z * n.z;
  if (d < 0) { v.x -= n.x * d; v.y -= n.y * d; v.z -= n.z * d; }
  if (v.y > Math.max(vy, 0)) v.y = Math.max(vy, 0);
  const h1 = Math.hypot(v.x, v.z);
  if (h1 > h0 + gain) { const k = (h0 + gain) / h1; v.x *= k; v.z *= k; }
}

// Sweep the capsule (feet at P) along D and slide, up to ITER times. Moves P in place; clips vel (if given) like the
// move. Returns { ground, support }: ground = stood on a floor, support = the feet rest on something firm enough to
// stand and jump on (an edge under them counts). hits gets every contact.
function slide(cap, near, P, D, vel, hits, h) {
  const rem = D.clone(), R = cap.r + SKIN, v0 = vel ? vel.clone() : null;
  // Sliding off two surfaces in turn (the two corner boxes where walls meet, a corner and a wall) can leave a level
  // motion that points back the way the digger came: that would bounce it. As in the classic engine controllers, a
  // level motion turned against the original one stops instead.
  const noBounce = (v, o) => { if (v.x * o.x + v.z * o.z < 0) { v.x = 0; v.z = 0; } };
  let ground = false, support = false, frac = 1; // frac: the share of the move still to go
  const D0 = Math.hypot(D.x, D.z), V0 = vel ? Math.hypot(vel.x, vel.z) : 0;
  for (let it = 0; it < ITER; it++) {
    const len = Math.hypot(rem.x, rem.y, rem.z);
    if (len < 1e-6) break;
    let hit = null;
    for (const b of near) {
      const hh = sweepCap(b, P, rem, len, cap, R);
      if (hh && (!hit || hh.t < hit.t)) hit = hh;
    }
    if (!hit) { P.vadd(rem, P); break; }
    P.x += rem.x * hit.t; P.y += rem.y * hit.t; P.z += rem.z * hit.t;
    rem.scale(1 - hit.t, rem);
    frac *= 1 - hit.t;
    const n = hit.n;
    const kind = n.y >= FLOOR_Y ? 'floor' : n.y <= CEIL_Y ? 'ceiling' : n.y >= FOOT_Y ? 'edge' : 'wall';
    if (kind === 'floor') ground = true;
    if (n.y >= FOOT_Y) support = true;
    hits.push({ n: n.clone(), kind });
    stop(rem, n, GAIN * h, D0 * frac);
    noBounce(rem, D);
    if (vel) { stop(vel, n, GAIN, V0); noBounce(vel, v0); }
  }
  return { ground, support };
}

// Move a body (the capsule around its spheres) by D against the boxes: out of any overlap, then sweep and slide, and
// if a digger standing on something is blocked, try the move again raised by up to STEP_UP (a step up onto a low edge,
// or out of a pocket a hair lower than its surroundings) and set it down again.
// grounded: whether it stood on something at the start of this step (only then may it step up); h: the step's length.
// Returns { push, moved, ground, hits }: push takes the body out of what it overlapped (apply it to the position
// directly: it is not motion), moved is the swept move after that. vel is clipped in place the same way as the motion.
export function moveCapsule(body, boxes, D, vel, grounded = false, h = 1 / 60) {
  const cap = capsuleOf(body);
  const P = body.position.clone(), start = P.clone();
  const hits = [], N = new CANNON.Vec3();
  let ground = false;
  // only the boxes this move can reach
  const reach = Math.hypot(D.x, D.y, D.z) + STEP_UP + cap.r + (cap.y1 - cap.y0) / 2 + 0.5;
  const mid = (cap.y0 + cap.y1) / 2;
  const near = boxes.filter((b) => Math.hypot(b.c.x - P.x, b.c.y - (P.y + mid), b.c.z - P.z) < b.r + reach);
  // 1. out of anything we already overlap (a teleport, a plot filled under us, the hearse driving into us)
  for (let k = 0; k < 4; k++) {
    let pushed = false;
    for (const b of near) {
      const ya = P.y + cap.y0;
      let d = capDist(b, P.x, ya, P.y + cap.y1, P.z, N) - (cap.r + SKIN * 0.5);
      // deep inside something with its top not far above (a grave filled under you, a floor that moved up): out the
      // top, never out a side, which could only lead into the next box and back
      const top = b.c.y + b.h[1];
      if (d < -0.05 && top - ya < 1.7) { N.set(0, 1, 0); d = ya - cap.r - SKIN - top; }
      if (d < 0) {
        P.x -= N.x * d; P.y -= N.y * d; P.z -= N.z * d;
        if (N.y >= FLOOR_Y) ground = true;
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  const pushed = P.clone(); // where the push-out left us
  // 2. sweep and slide
  const v0 = vel.clone();
  const res = slide(cap, near, P, D, vel, hits, h);
  ground = ground || res.ground;
  // 3. step up: standing, asked to move sideways, and got less than half of it
  const want = Math.hypot(D.x, D.z), got = Math.hypot(P.x - pushed.x, P.z - pushed.z);
  let climb = 0; // how much the step-up raised or lowered the digger: a move of the position, not a speed
  if (grounded && D.y <= 0 && want > 1e-4 && got < want * 0.5) {
    const S = pushed.clone(), tryHits = [];
    slide(cap, near, S, new CANNON.Vec3(0, STEP_UP, 0), null, tryHits, h); // up, as far as the head allows
    const lifted = S.y - pushed.y;
    slide(cap, near, S, new CANNON.Vec3(D.x, 0, D.z), null, tryHits, h); // across
    const landed = slide(cap, near, S, new CANNON.Vec3(0, -(lifted + 0.03), 0), null, tryHits, h); // and down again
    // accepted only if it got further the way the digger is going (not just further: a raised try that slid off
    // sideways or back along a corner would turn the digger round), and it ended on something no lower than it began
    const ux = D.x / want, uz = D.z / want;
    const fwdUp = (S.x - pushed.x) * ux + (S.z - pushed.z) * uz, fwd = (P.x - pushed.x) * ux + (P.z - pushed.z) * uz;
    const sideUp = Math.abs((S.x - pushed.x) * uz - (S.z - pushed.z) * ux);
    if (lifted > 1e-3 && landed.support && S.y >= pushed.y - 0.005 && fwdUp > fwd + want * 0.25 && sideUp < want * 0.5) {
      climb = S.y - pushed.y;
      P.set(S.x, pushed.y, S.z);
      hits.push(...tryHits);
      ground = true;
      vel.x = v0.x; vel.z = v0.z; if (vel.y < 0) vel.y = 0; // it went where it wanted
    }
  }
  // 4. resting in a crease (held up by an edge under the feet and a wall beside, say): that is standing
  const down = pushed.y - P.y, asked = -D.y;
  if (!ground && asked > 1e-5 && down < asked * 0.2 && res.support) ground = true;
  if (ground && vel.y < 0) vel.y = 0;
  const push = pushed.vsub(start);
  push.y += climb;
  return { push, moved: P.vsub(pushed), ground, hits };
}
