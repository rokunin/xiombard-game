import * as CANNON from 'cannon-es';

// A digger's movement against the solid world: a character controller in the manner of a game engine's (sweep and
// slide), layered on the digger's physics body.
//
// Why: the physics engine on its own lets a moving body sink into what it hits and pushes it back out over a few
// steps. A digger running at 6 m/s sank 10 cm into walls (the first-person eye then saw through them), wedged in gaps
// narrower than itself, was shoved sideways by the lintel over the door and launched upward by the top edges of low
// things like a ramp (tests/collisions.mjs measures all of it).
//
// How: each step the sim works out where the digger wants to go (steering, the jump, gravity). This module moves the
// body's spheres (the same three spheres the physics uses) along that path against every static and kinematic box a
// digger collides with (ground, morgue, fence, headstones, plot floors, the hearse), stops them a skin's width short
// of the first one hit and slides along it, up to four times per step. Then it sets the body's velocity to exactly what
// carries it to that spot in the physics step, so nothing solid is ever overlapped and the engine has nothing to push
// back. Things that move freely (coffins, bodies, other diggers, zombies) still meet the digger through the physics
// engine as before.
//
// The rules of a game controller, not of physics:
//   - floors (normal pointing up more than ~50 degrees) hold the digger up and make it grounded;
//   - ceilings (normal pointing down) only stop the rise: a head bump never shoves sideways;
//   - everything else is a wall: it stops and deflects, and never lifts the digger (no ramps off edges);
//   - resting in a crease (an edge under one side, a wall on the other) counts as standing, so a jump gets you out.

const SKIN = 0.01;           // how far short of a surface the spheres stop
const FLOOR_Y = 0.65;        // normals steeper than this are floors
const CEIL_Y = -0.3;         // normals below this are ceilings
const ITER = 4;              // slides per step
const STEP_UP = 0.25;         // how high a standing digger steps up onto an edge in its way (a low curb, a pocket's rim)
const SPEC = new CANNON.Vec3(), _q = new CANNON.Quaternion();

// The world's solid boxes as oriented boxes: { c: center, ax: [3 unit axes], h: [3 half extents], r: bounding radius,
// body }. Read live each step (fence sections come and go, plot floors move, the hearse drives).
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
      const ax = [new CANNON.Vec3(1, 0, 0), new CANNON.Vec3(0, 1, 0), new CANNON.Vec3(0, 0, 1)].map((a) => _q.vmult(a, a));
      const h = [s.halfExtents.x, s.halfExtents.y, s.halfExtents.z];
      out.push({ c, ax, h, r: Math.hypot(h[0], h[1], h[2]), body: b });
    }
  }
  return out;
}

// Signed distance from a point to a box (negative inside) and the outward normal at the nearest point.
function boxDist(box, px, py, pz, out) {
  const dx = px - box.c.x, dy = py - box.c.y, dz = pz - box.c.z;
  const l = [0, 0, 0], q = [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const a = box.ax[i];
    l[i] = dx * a.x + dy * a.y + dz * a.z;
    q[i] = Math.max(-box.h[i], Math.min(box.h[i], l[i]));
  }
  const ox = l[0] - q[0], oy = l[1] - q[1], oz = l[2] - q[2], o = Math.hypot(ox, oy, oz);
  let lx, ly, lz, d;
  if (o > 1e-9) { d = o; lx = ox / o; ly = oy / o; lz = oz / o; }
  else { // inside: out through the nearest face
    let k = 0, best = Infinity;
    for (let i = 0; i < 3; i++) { const g = box.h[i] - Math.abs(l[i]); if (g < best) { best = g; k = i; } }
    d = -best; lx = ly = lz = 0;
    const s = l[k] >= 0 ? 1 : -1;
    if (k === 0) lx = s; else if (k === 1) ly = s; else lz = s;
  }
  const [a, b, c] = box.ax;
  out.x = a.x * lx + b.x * ly + c.x * lz;
  out.y = a.y * lx + b.y * ly + c.y * lz;
  out.z = a.z * lx + b.z * ly + c.z * lz;
  return d;
}

// The sweep: the first fraction t of the move D (0..1) at which a sphere of radius R (center P) meets a box, by
// conservative advancement (the distance to a box changes no faster than the sphere moves, so stepping by it never
// skips past a surface). Returns { t, n } or null.
function sweepSphere(box, P, D, len, R) {
  const n = new CANNON.Vec3();
  let t = 0;
  for (let k = 0; k < 24; k++) {
    const d = boxDist(box, P.x + D.x * t, P.y + D.y * t, P.z + D.z * t, n) - R;
    if (d < 1e-4) {
      // touching: a hit only if the move goes into the box
      if (D.x * n.x + D.y * n.y + D.z * n.z < 0) return { t, n };
      return null;
    }
    t += d / len;
    if (t > 1) return null;
  }
  return null;
}

// What a surface does to the part of a move (or a velocity) that heads into it. It only ever takes motion away, never
// redirects it: whatever is under the digger stops the fall, whatever is overhead stops the rise, and the level part
// of its normal stops the motion into it. So an edge under you never throws you off it, a slanted edge in front never
// lifts you like a ramp, a lintel never shoves you sideways. A steep face (a wall, or an edge less than ~12 degrees
// off vertical) is slid along as usual, except that sliding never lifts.
function stop(v, n) {
  if (n.y > 0.2 || n.y < CEIL_Y) {
    if (n.y > 0.2 && v.y < 0) v.y = 0;
    if (n.y < CEIL_Y && v.y > 0) v.y = 0;
    const hl = Math.hypot(n.x, n.z);
    if (hl > 0.05) {
      const hx = n.x / hl, hz = n.z / hl, d = v.x * hx + v.z * hz;
      if (d < 0) { v.x -= hx * d; v.z -= hz * d; }
    }
  } else {
    const d = v.x * n.x + v.y * n.y + v.z * n.z, vy = v.y;
    if (d < 0) { v.x -= n.x * d; v.y -= n.y * d; v.z -= n.z * d; }
    if (v.y > Math.max(vy, 0)) v.y = Math.max(vy, 0);
  }
}

// Sweep the spheres (at P) along D and slide, up to ITER times. Moves P in place; clips vel (if given) like the move.
// Returns { ground, support, hits }: ground = stood on a floor, support = met anything under it (an edge too).
function slide(spheres, near, P, D, vel, hits) {
  const rem = D.clone();
  let ground = false, support = false;
  for (let it = 0; it < ITER; it++) {
    const len = Math.hypot(rem.x, rem.y, rem.z);
    if (len < 1e-6) break;
    let hit = null;
    for (const [o, r] of spheres) {
      const C = new CANNON.Vec3(P.x + o.x, P.y + o.y, P.z + o.z);
      for (const b of near) {
        const h = sweepSphere(b, C, rem, len, r + SKIN);
        if (h && (!hit || h.t < hit.t)) hit = h;
      }
    }
    if (!hit) { P.vadd(rem, P); break; }
    P.x += rem.x * hit.t; P.y += rem.y * hit.t; P.z += rem.z * hit.t;
    rem.scale(1 - hit.t, rem);
    const n = hit.n;
    const kind = n.y >= FLOOR_Y ? 'floor' : n.y <= CEIL_Y ? 'ceiling' : 'wall';
    if (kind === 'floor') ground = true;
    if (n.y > 0.2) support = true;
    hits.push({ n: n.clone(), kind });
    stop(rem, n);
    if (vel) stop(vel, n);
  }
  return { ground, support };
}

// Move a body (its sphere shapes) by D against the boxes: out of any overlap, then sweep and slide, and if a digger
// standing on something is blocked, try the move again raised by up to STEP_UP (a step up onto a low edge, or out of a
// pocket a hair lower than its surroundings) and set it down again.
// grounded: whether it stood on something at the start of this step (only then may it step up).
// Returns { push, moved, ground, hits }: push takes the body out of what it overlapped (apply it to the position
// directly: it is not motion), moved is the swept move after that. vel is clipped in place the same way as the motion.
export function moveSpheres(body, boxes, D, vel, grounded = false) {
  const spheres = [];
  for (let i = 0; i < body.shapes.length; i++) if (body.shapes[i] instanceof CANNON.Sphere) spheres.push([body.shapeOffsets[i], body.shapes[i].radius]);
  const P = body.position.clone(), start = P.clone();
  const hits = [];
  let ground = false;
  // only the boxes this move can reach
  const reach = Math.hypot(D.x, D.y, D.z) + STEP_UP + 2.2;
  const near = boxes.filter((b) => Math.hypot(b.c.x - P.x, b.c.y - (P.y + 1), b.c.z - P.z) < b.r + reach);
  // 1. out of anything we already overlap (a teleport, a plot filled under us, the hearse driving into us)
  for (let k = 0; k < 4; k++) {
    let pushed = false;
    for (const [o, r] of spheres) for (const b of near) {
      const cy = P.y + o.y;
      let d = boxDist(b, P.x + o.x, cy, P.z + o.z, SPEC) - (r + SKIN * 0.5);
      // deep inside something with its top not far above (a grave filled under you, a floor that moved up): out the
      // top, never out a side, which could only lead into the next box and back
      const top = b.c.y + b.h[1];
      if (d < -0.05 && b.ax[1].y > 0.99 && top - cy < 1.7) { SPEC.set(0, 1, 0); d = cy - r - SKIN - top; }
      if (d < 0) {
        P.x -= SPEC.x * d; P.y -= SPEC.y * d; P.z -= SPEC.z * d;
        if (SPEC.y >= FLOOR_Y) ground = true;
        pushed = true;
      }
    }
    if (!pushed) break;
  }
  const pushed = P.clone(); // where the push-out left us
  // 2. sweep and slide
  const v0 = vel.clone();
  const res = slide(spheres, near, P, D, vel, hits);
  ground = ground || res.ground;
  // 3. step up: standing, asked to move sideways, and got less than half of it
  const want = Math.hypot(D.x, D.z), got = Math.hypot(P.x - pushed.x, P.z - pushed.z);
  let climb = 0; // how much the step-up raised or lowered the digger: a move of the position, not a speed
  if (grounded && D.y <= 0 && want > 1e-4 && got < want * 0.5) {
    const S = pushed.clone(), tryHits = [];
    slide(spheres, near, S, new CANNON.Vec3(0, STEP_UP, 0), null, tryHits); // up, as far as the head allows
    const lifted = S.y - pushed.y;
    slide(spheres, near, S, new CANNON.Vec3(D.x, 0, D.z), null, tryHits); // across
    const landed = slide(spheres, near, S, new CANNON.Vec3(0, -(lifted + 0.03), 0), null, tryHits); // and down again
    const gotUp = Math.hypot(S.x - pushed.x, S.z - pushed.z);
    if (lifted > 1e-3 && landed.support && gotUp > got + want * 0.25) {
      climb = S.y - pushed.y;
      P.set(S.x, pushed.y, S.z);
      hits.push(...tryHits);
      ground = true;
      vel.x = v0.x; vel.z = v0.z; if (vel.y < 0) vel.y = 0; // it went where it wanted
    }
  }
  // 4. resting in a crease (held up by a steep edge and a wall, say): that is standing
  const down = pushed.y - P.y, asked = -D.y;
  if (!ground && asked > 1e-5 && down < asked * 0.2 && res.support) ground = true;
  if (ground && vel.y < 0) vel.y = 0;
  const push = pushed.vsub(start);
  push.y += climb;
  return { push, moved: P.vsub(pushed), ground, hits };
}
