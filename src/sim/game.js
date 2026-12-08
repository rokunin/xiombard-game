import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { CREW, NCREW, crewRig, crewPose, rigPose } from '../shared/crew.js';
import { corpseRig, limpRots, REST_ROTS, COFFIN_ROTS } from '../shared/corpses.js';
import { ZOMBIES, ZTYPE, Z_WALKERS, Z_DRAGGER, Z_DOGS, Z_ODD, zombieRig, zombiePose } from '../shared/zombies.js';
import {
  PLOTS, PLOT_HALF, PLOT_MAX_DEPTH, PLOT_MIN_DEPTH, COFFIN, TRUCK, TRUCK_STOP_X, TRUCK_START_X,
  ROAD_Z, FENCE, ROAD_HALF, SPAWN, CARPENTER, staticBoxes,
  MORGUE, OUTFITS, outfitLabel, RITES, riteLabel, CANDLES, MAX_CANDLES, candleLabel, NOTE, ODDITIES, SLOT, WINDOW_LABEL, NAIL_COST, insideMorgue, atStation, FENCE_SECTIONS, FENCE_HP, fenceSectionAt, TRAPS, TRAP_DUR,
  GATES, GATE_HALF, gateNear, ZOMBIE_SPAWNS, PLOT_ROWS,
} from '../shared/layout.js';
import { TUNING } from '../shared/tuning.js';
import { rng, corpseName, similarNames } from '../shared/rng.js';
import { solidBoxes, moveCapsule } from './capsule.js';

// Host-authoritative simulation. Only the host runs this; clients render its snapshots.
const G_GROUND = 1, G_PLAYER = 2, G_PROP = 4, G_TRUCK = 8, G_ZOMBIE = 0x400;
// Each player gets its own collision bit (bits 4..9) so whatever they carry can pass through them
// instead of wedging against their legs.
const PLAYER_BITS = 0x3f0;
const ALL = G_GROUND | G_PROP | G_TRUCK | PLAYER_BITS | G_ZOMBIE;
const STEP = 1 / 60;
const CORPSE_MASS = 30, DIGGER_RAG_MASS = 45;
const TRUCK_PARK_X = 300; // where the hearse waits between deliveries: far down the road, out of sight
const TRUCK_SPAWN_X = TRUCK_START_X - 25; // where a load appears on the road: inside the |x| < 45 cleanup bounds
// Whatever a digger picks up jumps into the mittens and rides there (no rubber band): the sim steers the load to a
// spot in front of the carrier every step. A body lies across the arms. A coffin is a two-digger job: alone it is
// carried across the chest, slowly, swaying, and the grip runs out; two diggers take an end each and walk in file.
const HOP = 0.25;                 // seconds the jump into the hands takes
const CORPSE_FWD = 0.62, COFFIN_FWD = 0.9, END_FWD = 0.55; // meters from the carrier to the load's center / to a coffin end
export const TRAIN = 2 * (COFFIN.hz + END_FWD); // how far apart two diggers stand with a coffin between them
// The shift has two halves. By day the truck delivers and the crew buries. At night nothing is delivered: zombies
// climb out of the ground, every body left unburied gets up too, and the crew defends the yard with shovels.
const TWILIGHT = 10;        // seconds; the light fades over the last TWILIGHT of each half (lengths: TUNING.dayLen / nightLen)
const MAX_ZOMBIES = 40;     // visitors on the yard at once
const RISE_TIME = 1.6;      // seconds a zombie takes to climb out of the ground
const SWING_TIME = 0.45;    // a shovel swing; the blow lands a third of the way in
const BITE_INFECT = 0.2;    // chance that a zombie's hit infects the digger
const CROC_STUN = 5;        // seconds a crocodile stays out cold after a whack (or a hit with something thrown)
const WINDOW_WAIT = 6;      // seconds from the bell to the shutter going up
const WINDOW_OPEN = 20;     // seconds a hand-in window stays open (counted again from each hand-in)
const ZOMBIE_STUN = 4;      // seconds a zombie sees stars after being hit with something thrown
const CHANT_TIME = 3.2;
// all of the day's bodies laid to rest pays a little cash (supplies come only with the morning hearse, see TUNING)
const DAY_REWARD = { cash: 15 };
const SHOVEL_REACH = 1.9;   // meters; the dragger's fists reach further, so it has to be dodged or hit first
// A special: a delivered body that got up again (left unburied at sunset, or buried with a mistake). Tougher and
// faster than the normals, it hits the gates harder, and beaten it falls as a body again: it must be reburied.
const RISEN = { type: ZTYPE.walker, hp: TUNING.specialHp, speed: 2.1 * TUNING.specialSpeed, reach: 1.15, special: true };
// the normals' looks: everything on two legs from the zombie list (no dogs, and not the two-in-a-coat that splits)
const NORMAL_LOOKS = [...Z_WALKERS, Z_DRAGGER, ...Object.values(Z_ODD).filter((i) => !ZOMBIES[i].split)];

const v3 = (a) => new CANNON.Vec3(a[0], a[1], a[2]);
const PARTS_OF = { digger: NCREW, zombie: NCREW, corpse: NCREW, coffin: 1, truck: 1, note: 1, item: 1 };

export class Sim {
  // opts: { dayLen, nightLen } in seconds (for tests and tuning)
  constructor(opts = {}) {
    // ?daylen / ?nightlen fix both halves for every day (tests); otherwise they grow with the days (TUNING)
    this.fixedDay = opts.dayLen || 0;
    this.fixedNight = opts.nightLen || 0;
    this.dayLen = this.fixedDay || TUNING.dayLen(1);
    this.nightLen = this.fixedNight || TUNING.nightLen(1);
    this.lost = null;  // the game is lost: { t, days, buried, why } (a gate broke, or a body walked into town)
    this.warned = false; // the minute-to-sunset warning went out today
    this.phase = 'day';
    this.phaseT = 0;   // seconds into the current half
    this.dayN = 1;
    this.nightN = 0;
    this.spawns = [];  // zombies still to come tonight: { t, look }
    const w = (this.world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) }));
    w.broadphase = new CANNON.SAPBroadphase(w);
    w.allowSleep = true;
    w.solver.iterations = 14;
    this.mGround = new CANNON.Material('ground');
    this.mPlayer = new CANNON.Material('player');
    this.mProp = new CANNON.Material('prop');
    const cm = (a, b, friction, restitution, soft) => w.addContactMaterial(new CANNON.ContactMaterial(a, b, { friction, restitution, ...(soft ? { contactEquationStiffness: 1e6, contactEquationRelaxation: 6 } : {}) }));
    // a digger who ends up inside something is eased out of it, not flung away (U is the deliberate way out: unstick)
    cm(this.mPlayer, this.mGround, 0, 0, true);
    cm(this.mPlayer, this.mProp, 0, 0, true);
    cm(this.mPlayer, this.mPlayer, 0, 0);
    cm(this.mProp, this.mGround, 0.55, 0.05);
    cm(this.mProp, this.mProp, 0.45, 0.02);

    this.ents = [];
    this.restores = [];
    this.nextId = opts.startId || 1; // a restart carries on counting, so no guest mixes old ids with new ones
    this.version = opts.version || 0;
    this.events = [];
    this.time = 0;
    this.acc = 0;
    this.score = 0;   // peace points
    this.cash = 0;    // money from odd things buried quietly (for upgrades, later)
    // Bodies laid to rest since this morning ("Buried X of Y": Y is counted live, see dayTotal).
    this.today = 0;
    this.windows = { lost: { state: 'closed', t: 0, react: 0, reactT: 0 }, police: { state: 'closed', t: 0, react: 0, reactT: 0 } }; // see ringBell
    // the slot machine at intake: n counts spins (the view starts its reels when it changes), out is the SLOT index
    // of the spin under way or the last one, t when the lever was pulled, spinning until the delivery drops out
    this.slot = { n: 0, out: 0, t: -99, spinning: false };
    this.noDelivery = false; // the big button: no more hearse today (tomorrow's first load comes double)
    this.buried = 0;  // bodies laid to rest
    this.nails = TUNING.startNails;
    this.boards = TUNING.startBoards;
    this.seedCounter = 1;
    this.rand = rng(Date.now() & 0xffff);
    this._ray = new CANNON.RaycastResult();
    this._pose = { speed: 0, phase: 0, t: 0, carry: null, dig: false, air: false, swing: 0, attack: 0 };
    this._root = new THREE.Matrix4();
    this._mitts = [new THREE.Vector3(), new THREE.Vector3()];

    this.obstacles = staticBoxes().filter((b) => b.c[1] + b.h[1] > 0.2); // things a zombie must not spawn inside
    for (const b of staticBoxes()) {
      const body = new CANNON.Body({ mass: 0, material: this.mGround, collisionFilterGroup: G_GROUND, collisionFilterMask: ALL });
      body.addShape(new CANNON.Box(v3(b.h)));
      body.position.set(...b.c);
      if (b.ry) body.quaternion.setFromEuler(0, b.ry, 0);
      w.addBody(body);
    }

    this.plots = PLOTS.map((p, i) => {
      const floor = new CANNON.Body({ mass: 0, material: this.mGround, collisionFilterGroup: G_GROUND, collisionFilterMask: ALL });
      floor.addShape(new CANNON.Box(new CANNON.Vec3(PLOT_HALF.x, 1, PLOT_HALF.z)));
      floor.position.set(p.x, -1, p.z);
      w.addBody(floor);
      return { i, x: p.x, z: p.z, row: p.row, active: i < TUNING.plotsStart, depth: 0, fill: 0, buried: false, buriedAt: 0, name: '', seed: 0, floor, digSfx: 0, unrest: 0, nailed: false, rising: null, happy: false };
    });

    this.truck = this.spawnTruck();
    this.fence = FENCE_SECTIONS.map((f) => ({ ...f, hp: FENCE_HP, bodies: [], bashSfx: 0 }));
    this.fence.forEach((f) => this.buildFence(f));
    this.traps = TRAPS.map(([x, z]) => ({ x, z, dur: TRAP_DUR, armed: true, rearm: 0 }));
    // the two road gates: open by day, a body across the opening by night (see updateGates)
    this.gates = GATES.map((g) => ({ ...g, hp: TUNING.gateHp, open: true, body: null, work: 0, patches: 0, bashSfx: 0 }));
    this.coffinStock = TUNING.coffinStock + 1; // one of them goes straight onto the stock table
    this.restockCoffin(true);
    // the first hearse sets off a moment after the start, once the crew is in (its load depends on how many play)
  }

  // ---------- entities ----------
  addEnt(e) {
    e.id = this.nextId++;
    e.xf = new Float32Array(PARTS_OF[e.kind] * 7);
    this.ents.push(e);
    this.version++;
    return e;
  }
  removeEnt(e) {
    const bodies = this.bodiesOf(e);
    this.releaseGrabsOn(new Set(bodies));
    for (const c of e.constraints || []) this.world.removeConstraint(c);
    for (const b of bodies) this.world.removeBody(b);
    if (e.kind === 'digger') {
      if (e.body) this.world.removeBody(e.body);
      this.world.removeBody(e.hand);
    }
    if (e.z && e.z.mode !== 'down') this.world.removeBody(e.z.body);
    this.ents.splice(this.ents.indexOf(e), 1);
    this.version++;
  }
  bodiesOf(e) {
    if (e.kind === 'digger' || e.kind === 'zombie') return e.rag ? e.rag.bodies : [];
    if (e.kind === 'corpse') return e.bodies;
    if (e.kind === 'coffin' || e.kind === 'note' || e.kind === 'item') return [e.body];
    return [];
  }
  byId(id) { return this.ents.find((e) => e.id === id); }
  describe() {
    return this.ents.map((e) => ({
      id: e.id, kind: e.kind, seed: e.seed || 0, color: e.color || '', name: e.name || '', look: e.look ?? -1,
      // what the view rebuilds a model for: a body's clothes and name tag, a coffin's lid (1 closed, 2 nailed)
      outfit: e.kind === 'corpse' ? e.outfit || 'shroud' : undefined, tag: e.kind === 'corpse' && e.tag ? 1 : 0, tagText: e.kind === 'corpse' ? e.tag || '' : undefined, lid: e.kind === 'coffin' ? e.lid || 0 : 0,
      // a delivery note: what is written on it (name and seed are above)
      note: e.kind === 'note' ? [e.suit, e.rite, e.cand.c, e.cand.n] : undefined,
    }));
  }
  emit(type, data) { this.events.push({ type, ...data }); }

  // A limp character (a body, a digger gone limp, a zombie knocked down): six bodies hanging off the belly by five
  // cone joints. Sizes come from the rig, so every character has a ragdoll of its own shape.
  makeCrewRagdoll(rig, xf, mass) {
    const bodies = [], constraints = [], up = new CANNON.Vec3(0, 1, 0);
    for (let i = 0; i < NCREW; i++) {
      const sh = rig.shapes[i], o = i * 7;
      const b = new CANNON.Body({
        mass: sh.mass * mass, material: this.mProp, linearDamping: 0.08, angularDamping: 0.4,
        collisionFilterGroup: G_PROP, collisionFilterMask: ALL,
      });
      for (const [x, y, z, r] of sh.spheres || []) b.addShape(new CANNON.Sphere(r), new CANNON.Vec3(x, y, z));
      // limb boxes run along the limb: arms rest at an angle, so the box is turned to match
      if (sh.box) b.addShape(new CANNON.Box(v3(sh.box)), new CANNON.Vec3(), sh.dir ? new CANNON.Quaternion().setFromVectors(up, v3(sh.dir)) : undefined);
      // an arm is one straight box from shoulder to mitten, but its part is the forearm: remember the way from one to the other
      const d = rig.rest[i].clone().sub(rig.bodyC[i]);
      if (d.lengthSq() > 1e-8) b.xfOff = new CANNON.Vec3(d.x, d.y, d.z);
      this.bodyFromXf(b, xf, o);
      b.sleepSpeedLimit = 0.25;
      b.sleepTimeLimit = 1.2;
      b.partIndex = i;
      b.grabR = sh.grabR || 0.12;
      this.world.addBody(b);
      bodies.push(b);
    }
    for (let i = 1; i < NCREW; i++) {
      const j = rig.pivot[i], a = rig.bodyC[0], c = rig.bodyC[i], lim = rig.joints[i];
      const axis = new CANNON.Vec3(0, lim.up ? 1 : -1, 0);
      const con = new CANNON.ConeTwistConstraint(bodies[0], bodies[i], {
        pivotA: new CANNON.Vec3(j.x - a.x, j.y - a.y, j.z - a.z), pivotB: new CANNON.Vec3(j.x - c.x, j.y - c.y, j.z - c.z),
        axisA: axis, axisB: axis.clone(), angle: lim.cone, twistAngle: 0.4, collideConnected: false,
      });
      this.world.addConstraint(con);
      constraints.push(con);
    }
    return { bodies, constraints };
  }

  // put a ragdoll body where a part's transform says (7 floats at o); for an arm that means stepping back from the forearm
  bodyFromXf(b, xf, o) {
    b.quaternion.set(xf[o + 3], xf[o + 4], xf[o + 5], xf[o + 6]);
    b.position.set(xf[o], xf[o + 1], xf[o + 2]);
    if (b.xfOff) b.position.vsub(b.quaternion.vmult(b.xfOff), b.position);
  }

  spawnCorpse(root, rots, seed) {
    const rig = corpseRig(seed), xf = rigPose(rig, root, rots, new Float32Array(NCREW * 7));
    const { bodies, constraints } = this.makeCrewRagdoll(rig, xf, CORPSE_MASS);
    const e = this.addEnt({
      kind: 'corpse', seed, bodies, constraints, name: corpseName(seed), slip: 0.8 + rng(seed)() * 0.7,
      suit: rng(seed * 13 + 5).pick(OUTFITS).id, // what the delivery note asks for
      rite: rng(seed * 17 + 3).pick(RITES).id,    // the charm to bless them with at the chapel
      cand: { c: rng(seed * 19 + 7).pick(CANDLES).id, n: 1 + Math.floor(rng(seed * 23 + 1)() * MAX_CANDLES) }, // candles at the headstone
      outfit: 'shroud', tag: null,               // what they wear and the name tag hung on them so far
      blessed: null,                              // the charm they were blessed with (null: not yet)
    });
    for (const b of bodies) b.ent = e;
    return e;
  }

  // A body's delivery note: a sheet of card that goes where it is put (picked up, carried, laid on a table, dropped).
  // It carries a copy of what the note asks for; the body keeps the truth (the note can get lost, the body cannot).
  spawnNote(body, x, y, z, yaw = 0) {
    const b = new CANNON.Body({ mass: 0.3, material: this.mProp, linearDamping: 0.3, angularDamping: 0.6, collisionFilterGroup: G_PROP, collisionFilterMask: ALL });
    b.addShape(new CANNON.Box(new CANNON.Vec3(NOTE.hx, NOTE.hy, NOTE.hz)));
    b.position.set(x, y + NOTE.hy, z);
    b.quaternion.setFromEuler(0, yaw, 0);
    b.sleepSpeedLimit = 0.15;
    b.grabR = 0.18;
    this.world.addBody(b);
    const e = this.addEnt({ kind: 'note', body: b, of: body.id, seed: body.seed, name: body.name, suit: body.suit, rite: body.rite, cand: body.cand });
    b.ent = e;
    return e;
  }
  notesOf(body) { return this.ents.filter((e) => e.kind === 'note' && e.of === body.id); }

  // ---------- odd deliveries ----------
  // Something that is not a body (ODDITIES): a rigid box of its own size, carried like anything else. A live crocodile
  // only turns about its vertical axis (it stays on its feet) and runs its own little brain (updateCroc).
  spawnItem(look, x, y, z, yaw = 0) {
    const o = ODDITIES[look];
    const b = new CANNON.Body({ mass: o.mass, material: this.mProp, linearDamping: 0.1, angularDamping: 0.5, collisionFilterGroup: G_PROP, collisionFilterMask: ALL });
    b.addShape(new CANNON.Box(v3(o.h)));
    b.position.set(x, y + o.h[1], z);
    b.quaternion.setFromEuler(0, yaw, 0);
    if (o.live) b.angularFactor.set(0, 1, 0);
    b.grabR = Math.max(o.h[0], o.h[2]) * 0.8;
    b.sleepSpeedLimit = 0.2;
    this.world.addBody(b);
    const e = this.addEnt({ kind: 'item', look, body: b, name: o.label, croc: o.live ? { yaw, turnT: 0, go: true, cool: 0, wriggle: 0 } : null });
    b.ent = e;
    return e;
  }
  // what the hearse still carries: bodies (not up and walking) and odd things
  inBed(q) {
    const tb = this.truck.body.position, lx = q.x - tb.x, lz = q.z - tb.z;
    return lx > TRUCK.bed.x0 - 0.2 && lx < TRUCK.bed.x1 + 0.3 && Math.abs(lz) < 1.1 && q.y > 0.6;
  }
  cargoInBed() {
    return this.ents.filter((e) => ((e.kind === 'corpse' && !e.z) || e.kind === 'item') && this.inBed(this.bodiesOf(e)[0].position));
  }
  // out of the slot machine's chute onto the intake table, like a body (no note: nobody wrote one for this)
  acceptItem(look) {
    const tb = MORGUE.table, o = ODDITIES[look];
    const e = this.spawnItem(look, tb.x, tb.top + o.h[1] + 0.02, tb.z, 0);
    e.greeted = true;
    this.truck.t = this.time;
    this.emit('sfx', { name: 'thud', pos: [tb.x, tb.top, tb.z] });
    this.emit('toast', { text: o.live ? 'A LIVE crocodile?! Careful with the tail!' : `${o.label}?! That's no body...`, pos: [tb.x, tb.top + 1.1, tb.z], big: true });
    return true;
  }
  // a hand-in window whose counter this point is at ('lost' | 'police'), or null
  windowAt(q) {
    for (const [k, w] of Object.entries(MORGUE.windows)) {
      if (Math.abs(q.x - w.x) < 0.8 && q.z > w.z - 0.2 && q.z < w.z + 1.3 && q.y > 0.4 && q.y < 2.2) return k;
    }
    return null;
  }
  // let go at a window: the right one takes it (and thanks you), the wrong one sends you to the other
  // The windows are shut until someone rings: E at the counter rings the bell, the clerk takes WINDOW_WAIT to come, the
  // shutter goes up on a "portal" into their office and stays up WINDOW_OPEN (longer while things are handed in). An
  // open window takes what is let go at its counter, or what was left lying there: the right thing makes the clerk
  // beam (+2), the wrong one makes them cross and they push it back out.
  windowNear(p) {
    const q = p.body.position;
    if (p.rag || !insideMorgue(q.x, q.z)) return null;
    for (const [k, w] of Object.entries(MORGUE.windows)) if (Math.abs(q.x - w.x) < 0.9 && q.z > w.z + 0.1 && q.z < w.z + 1.7) return k;
    return null;
  }
  ringBell(k) {
    const win = this.windows[k], w = MORGUE.windows[k], pos = [w.x + 0.38, w.top + 0.1, w.z + 0.25];
    this.emit('sfx', { name: 'bell', pos });
    if (this.phase === 'night') { this.emit('toast', { text: `${WINDOW_LABEL[k]}: closed for the night. Come back at dawn.`, pos: [w.x, 2.0, w.z + 0.6] }); return; }
    if (win.state !== 'closed') return;
    win.state = 'ringing'; win.t = this.time;
    this.emit('toast', { text: k === 'lost' ? 'Ding! Lost & Found is coming...' : 'Ding! The police are coming...', pos: [w.x, 2.0, w.z + 0.6] });
  }
  updateWindows() {
    for (const [k, win] of Object.entries(this.windows)) {
      if (win.react && this.time > win.reactT) win.react = 0;
      if (this.phase === 'night' && win.state !== 'closed') { // the clerks go home at dusk
        win.state = 'closed';
        const w = MORGUE.windows[k];
        this.emit('sfx', { name: 'shutter', pos: [w.x, 1.5, w.z + 0.3] });
        continue;
      }
      if (win.state === 'ringing' && this.time - win.t > WINDOW_WAIT) {
        win.state = 'open'; win.t = this.time;
        const w = MORGUE.windows[k];
        this.emit('sfx', { name: 'shutter', pos: [w.x, 1.5, w.z + 0.3] });
        for (const e of this.ents.filter((o) => o.kind === 'item' && !this.holders(o) && this.windowAt(o.body.position) === k)) { this.handIn(e, k); break; } // left on the counter
      } else if (win.state === 'open' && this.time - win.t > WINDOW_OPEN) {
        win.state = 'closed';
        const w = MORGUE.windows[k];
        this.emit('sfx', { name: 'shutter', pos: [w.x, 1.5, w.z + 0.3] });
      }
    }
  }
  handIn(e, k) {
    const o = ODDITIES[e.look], w = MORGUE.windows[k], win = this.windows[k], pos = [w.x, 1.9, w.z + 0.6];
    if (win.state !== 'open') return false; // shut: it just lies on the counter until someone rings
    win.t = this.time; // a clerk who is busy stays at the window
    win.reactT = this.time + 3;
    if (o.window !== k) {
      win.react = 2;
      this.emit('toast', { text: k === 'lost' ? 'Lost & Found: "That is a matter for the police!"' : 'Police: "Not our department. Try Lost & Found."', pos });
      this.emit('sfx', { name: 'honk', pos });
      const b = e.body; b.velocity.set(0, 2.5, 3); b.wakeUp(); // pushed back across the counter
      return false;
    }
    win.react = 1;
    this.removeEnt(e);
    this.score += 2;
    const pay = TUNING.handInPay[o.id] || 0;
    this.cash += pay;
    const money = pay ? ` +$${pay}` : '';
    this.emit('toast', { text: k === 'lost' ? `Lost & Found: "${o.label}! The owner will be so relieved." +2${money}` : `Police: "We'll take it from here. Good citizens!" +2${money}`, pos, big: true });
    this.emit('sfx', { name: 'bell', pos });
    this.payQuota(pos); // a delivery dealt with counts like a burial
    return true;
  }
  // let go over a dug, empty grave: it is laid in the middle of the hole, long side along the grave
  itemGraveAssist(e, hand) {
    const plot = this.plots.find((pl) => !pl.buried && pl.depth >= 0.4 && !this.coffinInPlot(pl) && !this.itemInPlot(pl)
      && Math.abs(hand.x - pl.x) < PLOT_HALF.x + 0.8 && Math.abs(hand.z - pl.z) < PLOT_HALF.z + 0.8);
    if (!plot) return false;
    const o = ODDITIES[e.look], b = e.body;
    b.position.set(plot.x, -plot.depth + o.h[1] + 0.05, plot.z);
    b.quaternion.setFromEuler(0, Math.PI / 2, 0);
    b.velocity.setZero(); b.angularVelocity.setZero(); b.wakeUp();
    return true;
  }
  itemInPlot(plot) {
    return this.ents.find((e) => e.kind === 'item' && Math.abs(e.body.position.x - plot.x) < PLOT_HALF.x + 0.1
      && Math.abs(e.body.position.z - plot.z) < PLOT_HALF.z + 0.1 && e.body.position.y < -0.05) || null;
  }
  // A body let go at an open, empty coffin is laid in it (coffinAssist); an odd thing too: close the lid on it, nail it
  // and bury it like anyone else (a live crocodile only while it is out cold).
  itemCoffinAssist(e, hand) {
    if (e.croc && !(e.croc.stunT > this.time)) return false;
    const o = ODDITIES[e.look], loc = new CANNON.Vec3();
    for (const c of this.ents) {
      if (c.kind !== 'coffin' || c.lid || this.coffinUp(c) < 0.7 || this.coffinContents(c) || this.coffinItem(c)) continue;
      c.body.pointToLocalFrame(hand, loc);
      if (Math.abs(loc.x) > COFFIN.hx + 0.6 || Math.abs(loc.z) > COFFIN.hz + 0.6 || loc.y > 2 || loc.y < -0.5) continue;
      const b = e.body, cq = c.body.quaternion;
      cq.vmult(new CANNON.Vec3(0, -COFFIN.hy + 0.1 + o.h[1], 0), b.position).vadd(c.body.position, b.position);
      cq.mult(new CANNON.Quaternion().setFromEuler(0, Math.PI / 2, 0), b.quaternion); // its long side along the coffin
      b.velocity.setZero(); b.angularVelocity.setZero(); b.wakeUp();
      c.body.wakeUp();
      this.emit('sfx', { name: 'thud', pos: [c.body.position.x, c.body.position.y, c.body.position.z] });
      return true;
    }
    return false;
  }
  // the odd thing lying in an open coffin, if any
  coffinItem(coffin) {
    if (coffin.lid) return null;
    const loc = new CANNON.Vec3();
    for (const e of this.ents) {
      if (e.kind !== 'item' || (e.croc && !(e.croc.stunT > this.time))) continue;
      coffin.body.pointToLocalFrame(e.body.position, loc);
      if (Math.abs(loc.x) < COFFIN.hx && Math.abs(loc.z) < COFFIN.hz && loc.y > -COFFIN.hy - 0.05 && loc.y < COFFIN.hy + 0.3) return e;
    }
    return null;
  }
  // filled in over an odd thing (loose, or nailed up in a coffin): no ghost, no name, nobody to rise; the rich ones
  // pay (quietly)
  buryItem(plot, e, coffin = null) {
    const look = coffin ? coffin.passenger.item : e.look, o = ODDITIES[look];
    this.cash += o.cash;
    plot.name = '???';
    plot.seed = (coffin ? coffin.passenger.id : e.id) * 31 + 7;
    plot.unrest = 0; plot.baseUnrest = 0; plot.nailed = coffin ? coffin.lid === 2 : true; plot.who = null; plot.candles = null;
    plot.item = look;
    this.removeEnt(coffin || e);
    plot.buried = true;
    plot.buriedAt = this.time;
    plot.fill = 0;
    this.setDepth(plot, 0);
    this.payQuota([plot.x, 2.9, plot.z]);
    this.emit('sfx', { name: 'bury', pos: [plot.x, 0, plot.z] });
    this.emit('toast', { text: o.cash ? `The ${o.label.toLowerCase()} is gone. Nobody saw a thing. +$${o.cash}` : `Buried the ${o.label.toLowerCase()}.`, pos: [plot.x, 2.3, plot.z], big: true });
  }
  // A live crocodile: waddles about, turns now and then, and lashes out with its tail at anyone close by. Held, it
  // thrashes and every few seconds may wriggle loose (and lash the one holding it). Still in the hearse: it waits.
  updateCroc(e, h) {
    const c = e.croc, b = e.body;
    if (c.stunT > this.time) { // out cold: no tail, no wriggling, just a limp crocodile to carry
      if (!this.holders(e)) { b.velocity.x *= 0.9; b.velocity.z *= 0.9; }
      c.wriggle = Math.max(c.wriggle, c.stunT + 1); // it comes round in your arms before it starts thrashing again
      return;
    }
    if (this.holders(e)) {
      if (this.time > c.wriggle) {
        c.wriggle = this.time + 2.5 + this.rand() * 2.5;
        if (c.wriggle && this.rand() < 0.45) { const p = this.holdersOf(e)[0]; this.drop(p); this.lash(e, p); }
      }
      return;
    }
    if (this.inBed(b.position)) return;
    if (this.time > c.turnT) { c.turnT = this.time + 1.5 + this.rand() * 3; c.yaw += (this.rand() - 0.5) * 2.4; c.go = this.rand() < 0.75; }
    const sp = c.go ? 0.9 : 0, vx = Math.cos(c.yaw) * sp, vz = -Math.sin(c.yaw) * sp; // its snout is its +x
    b.velocity.x += (vx - b.velocity.x) * Math.min(1, h * 6);
    b.velocity.z += (vz - b.velocity.z) * Math.min(1, h * 6);
    b.quaternion.setFromEuler(0, c.yaw + Math.sin(this.time * 7) * 0.08 * (c.go ? 1 : 0), 0); // a waddle
    b.angularVelocity.setZero();
    b.wakeUp();
    for (const p of this.ents) {
      if (p.kind !== 'digger' || p.rag || this.time < c.cool) continue;
      const d = Math.hypot(p.body.position.x - b.position.x, p.body.position.z - b.position.z);
      if (d < 1.25) this.lash(e, p);
    }
  }
  lash(e, p) {
    e.croc.cool = this.time + 3;
    const q = p.body.position, c = e.body.position, dx = q.x - c.x, dz = q.z - c.z, d = Math.hypot(dx, dz) || 1;
    this.toRagdoll(p, new CANNON.Vec3((dx / d) * 5, 3.5, (dz / d) * 5));
    this.emit('sfx', { name: 'bonk', pos: [q.x, 1, q.z] });
    this.emit('toast', { text: 'THWACK! The crocodile swings its tail', pos: [q.x, 1.9, q.z] });
  }

  // The day's deliveries ride in the hearse as bodies; at the slot machine each one may come out as something else
  // (see landSpin), so the hearse itself carries nothing odd.
  spawnLoad(n) {
    const t = this.truck.body.position;
    for (let i = 0; i < n; i++) {
      const seed = this.seedCounter++ * 977 + Math.floor(this.rand() * 1000);
      const layer = Math.floor(i / 2), side = i % 2 ? 0.45 : -0.45; // stacked two by two under the coach's roof
      const m = new THREE.Matrix4().makeTranslation(t.x + 2.75, TRUCK.bed.top + 0.3 + layer * 0.45, t.z + side)
        .multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2))
        .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
      this.spawnCorpse(m, limpRots(rng(seed)), seed);
    }
  }

  spawnCoffin(x, y, z, yaw = Math.PI / 2 + (this.rand() - 0.5) * 0.4) {
    const { hx, hy, hz, wall } = COFFIN;
    const b = new CANNON.Body({ mass: 25, material: this.mProp, linearDamping: 0.05, angularDamping: 0.25, collisionFilterGroup: G_PROP, collisionFilterMask: ALL });
    b.addShape(new CANNON.Box(new CANNON.Vec3(hx, 0.04, hz)), new CANNON.Vec3(0, -hy + 0.04, 0));
    b.addShape(new CANNON.Box(new CANNON.Vec3(wall, hy, hz)), new CANNON.Vec3(hx - wall, 0, 0));
    b.addShape(new CANNON.Box(new CANNON.Vec3(wall, hy, hz)), new CANNON.Vec3(-hx + wall, 0, 0));
    b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, wall)), new CANNON.Vec3(0, 0, hz - wall));
    b.addShape(new CANNON.Box(new CANNON.Vec3(hx, hy, wall)), new CANNON.Vec3(0, 0, -hz + wall));
    b.position.set(x, y + hy, z);
    b.quaternion.setFromEuler(0, yaw, 0);
    b.sleepSpeedLimit = 0.2;
    this.world.addBody(b);
    const e = this.addEnt({ kind: 'coffin', body: b, seed: this.seedCounter++, lid: 0, passenger: null });
    b.ent = e;
    return e;
  }

  spawnTruck() {
    // kinematic bodies fall asleep while parked and then ignore their velocity, so the truck must never sleep
    const b = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, material: this.mGround, collisionFilterGroup: G_TRUCK, collisionFilterMask: ALL, allowSleep: false });
    for (const box of TRUCK.boxes) b.addShape(new CANNON.Box(v3(box.h)), v3(box.c));
    b.position.set(TRUCK_SPAWN_X, 0, ROAD_Z);
    this.world.addBody(b);
    const e = this.addEnt({ kind: 'truck', body: b });
    // The coach's sides and roof are in TRUCK.boxes; an invisible back wall closes it for the load only (players can
    // still climb in through the open rear doors): the bodies arrive on board and leave only through the morgue's hatch.
    const cage = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, material: this.mGround, collisionFilterGroup: G_TRUCK, collisionFilterMask: G_PROP, allowSleep: false });
    const bed = TRUCK.bed, backH = (bed.roof - bed.top) / 2;
    cage.addShape(new CANNON.Box(new CANNON.Vec3(0.05, backH, 1.0)), new CANNON.Vec3(bed.x1 + 0.05, bed.top + backH, 0));
    cage.position.copy(b.position);
    this.world.addBody(cage);
    b.position.x = TRUCK_PARK_X; cage.position.copy(b.position);
    return { ent: e, body: b, cage, state: 'away', t: -12.5, wheel: 0, loads: 0, pending: null, supplies: false }; // day 1 starts with TUNING.startNails/startBoards
  }

  // ---------- players ----------
  addPlayer(name) {
    // every digger is one of the crew: the first free look, so a full team never has twins
    const used = new Set(this.ents.filter((e) => e.kind === 'digger').map((e) => e.look));
    const look = Math.max(0, CREW.findIndex((_, i) => !used.has(i))), color = CREW[look].color;
    let bit = 16;
    while (this.ents.some((e) => e.kind === 'digger' && e.bit === bit)) bit <<= 1;
    const body = new CANNON.Body({ mass: 70, fixedRotation: true, material: this.mPlayer, collisionFilterGroup: bit, collisionFilterMask: ALL, allowSleep: false });
    body.addShape(new CANNON.Sphere(0.32), new CANNON.Vec3(0, 0.32, 0));
    body.addShape(new CANNON.Sphere(0.3), new CANNON.Vec3(0, 1.0, 0));
    body.addShape(new CANNON.Sphere(0.27), new CANNON.Vec3(0, 1.65, 0));
    body.linearDamping = 0; // the controller (moveDiggers) sets the exact velocity that carries it where it goes
    const n = this.ents.filter((e) => e.kind === 'digger').length;
    body.position.set(SPAWN.x + (n - 1.5) * 1.2, 0.05, SPAWN.z);
    this.world.addBody(body);
    const hand = new CANNON.Body({ mass: 0, type: CANNON.Body.KINEMATIC, collisionFilterGroup: 0, collisionFilterMask: 0 });
    this.world.addBody(hand);
    const p = this.addEnt({
      kind: 'digger', name: (name || CREW[look].name).slice(0, 16), color, look, seed: n + 1, body, hand, bit,
      yaw: Math.PI, input: { mx: 0, mz: 0, yaw: Math.PI, run: false, jump: false, dig: false, g: 0, th: 0, fl: 0 },
      charm: -1, chant: null, candle: null, cc: 0, cn: 1, // candle: the plot whose candles are being chosen // the chapel's charms in hand (index into RITES) and a blessing under way
      last: null, rag: null, ragT: 0, grab: null, phase: 0, grounded: true, turn: 0, hint: '', digging: false, jumpT: 0, slipT: 0, swingT: -9, swingHit: true, upT: -9,
    });
    return p;
  }
  removePlayer(id) { const p = this.byId(id); if (p) { this.drop(p); this.removeEnt(p); } }
  setInput(id, inp) {
    const p = this.byId(id);
    if (!p) return;
    if (!p.last) p.last = { g: inp.g, th: inp.th, fl: inp.fl, pk: inp.pk, us: inp.us, wk: inp.wk };
    p.input = inp;
  }

  feet(p) { return p.rag ? p.rag.bodies[0].position : p.body.position; } // part 0 is the belly
  fwd(p) { return new CANNON.Vec3(Math.sin(p.yaw), 0, Math.cos(p.yaw)); }
  handPoint(p, hy, d = 0.75, yaw = p.yaw) {
    const b = p.body.position;
    return new CANNON.Vec3(b.x + Math.sin(yaw) * d, b.y + hy, b.z + Math.cos(yaw) * d);
  }

  // standing at a plot to dig or fill (and no zombie in reach): the left button digs instead of swinging
  digZone(p) {
    const pl = this.nearestPlot(p);
    if (!pl || this.whackable(p).length) return false;
    const st = this.plotStatus(pl);
    return st.act === 'dig' || st.act === 'fill';
  }
  toRagdoll(p, extra) {
    p.choose = null; p.naming = null;
    p.digging = false; p.work = 0; p.workKey = ''; // a knock interrupts any work
    if (p.rag) return;
    this.drop(p);
    const xf = this.diggerPose(p, new Float32Array(NCREW * 7));
    p.rag = this.makeCrewRagdoll(crewRig(p.look), xf, DIGGER_RAG_MASS);
    for (const b of p.rag.bodies) {
      b.ent = p;
      b.velocity.copy(p.body.velocity);
      if (extra) b.velocity.vadd(extra, b.velocity);
    }
    // the round ones would stay balanced on their short legs, so going limp always tips the belly over
    const tip = this.rand() * Math.PI * 2;
    p.rag.bodies[0].angularVelocity.set(Math.cos(tip) * 4.5, (this.rand() - 0.5) * 2, Math.sin(tip) * 4.5);
    this.world.removeBody(p.body);
    p.ragT = this.time;
  }
  // U: wriggle free. Stands the digger on the nearest spot around that no solid static thing covers (morgue walls and
  // furniture, headstones, trees, sheds...). The physics only eases a digger out of overlaps now, so this is the way out
  // when they really are stuck.
  unstick(p) {
    if (p.rag) this.getUp(p);
    const q = p.body.position, y = q.y > 1.2 ? 0.05 : Math.max(q.y, -PLOT_MAX_DEPTH);
    const blocked = (x, z) => this.obstacles.some((b) => Math.abs(x - b.c[0]) < b.h[0] + 0.42 && Math.abs(z - b.c[2]) < b.h[2] + 0.42 && b.c[1] - b.h[1] < y + 1.8);
    for (const r of [0, 0.5, 0.9, 1.4, 2, 2.8, 3.8, 5]) {
      for (let i = 0, n = r ? 16 : 1; i < n; i++) {
        const a = (i / n) * Math.PI * 2, x = q.x + Math.cos(a) * r, z = q.z + Math.sin(a) * r;
        if (blocked(x, z)) continue;
        p.body.position.set(x, y + (r ? 0.05 : 0.15), z);
        p.body.velocity.setZero();
        if (p.grab) this.drop(p);
        this.emit('sfx', { name: 'flop', pos: [x, 1, z] });
        return true;
      }
    }
    return false;
  }
  getUp(p) {
    if (!p.rag) return;
    const pel = p.rag.bodies[0].position.clone();
    this.releaseGrabsOn(new Set(p.rag.bodies));
    for (const c of p.rag.constraints) this.world.removeConstraint(c);
    for (const b of p.rag.bodies) this.world.removeBody(b);
    p.rag = null;
    p.upT = this.time;
    const y = this.groundY(pel.x, pel.y + 0.3, pel.z);
    p.body.position.set(pel.x, y + 0.05, pel.z);
    p.body.velocity.set(0, 0, 0);
    this.world.addBody(p.body);
  }
  groundY(x, fromY, z, skip) {
    const r = this._ray;
    r.reset();
    this.world.raycastClosest(new CANNON.Vec3(x, fromY, z), new CANNON.Vec3(x, fromY - 6, z), { collisionFilterMask: G_GROUND | G_PROP | G_TRUCK, skipBackfaces: true }, r);
    return r.hasHit ? r.hitPointWorld.y : 0;
  }

  // ---------- grabbing ----------
  findGrab(p) {
    const hand = this.handPoint(p, 1.0);
    const low = this.handPoint(p, 0.3, 0.65); // small things on the floor (a note, a bag) are picked up with a stoop
    let best = null, bestD = 1.15;
    const tmp = new CANNON.Vec3(), loc = new CANNON.Vec3();
    // a body resting in an upright coffin is left alone: you grab the coffin (tip it over to get them out)
    const boxed = new Set(this.ents.filter((e) => e.kind === 'coffin' && this.coffinUp(e) > 0.5).map((e) => this.coffinContents(e)));
    const onTruck = new Set(this.cargoInBed()); // those come in through the hatch
    for (const e of this.ents) {
      if (e === p || onTruck.has(e)) continue;
      if (e.z && e.z.mode !== 'down') continue; // on its feet: whack it first
      if (e.kind === 'corpse' || ((e.kind === 'digger' || e.kind === 'zombie') && e.rag)) {
        if (this.holders(e)) continue; // somebody has them already
        const all = this.bodiesOf(e);
        for (const b of all) { // reach for any part: the whole body comes, belly first
          const d = b.position.distanceTo(hand) - b.grabR + (boxed.has(e) ? 0.8 : 0);
          if (d < bestD) { bestD = d; best = { body: all[0], ent: e, pivot: new CANNON.Vec3() }; }
        }
      } else if (e.kind === 'coffin') {
        if (this.holders(e) > 1) continue; // a coffin has two ends
        const b = e.body;
        b.pointToLocalFrame(hand, loc);
        loc.x = Math.max(-COFFIN.hx, Math.min(COFFIN.hx, loc.x));
        loc.y = Math.max(-COFFIN.hy, Math.min(0, loc.y)); // grip at mid-height: pulling from the rim would tip it end over end
        loc.z = Math.max(-COFFIN.hz, Math.min(COFFIN.hz, loc.z));
        b.pointToWorldFrame(loc, tmp);
        const d = tmp.distanceTo(hand) - 0.1;
        if (d < bestD) { bestD = d; best = { body: b, ent: e, pivot: loc.clone() }; }
      } else if (e.kind === 'item') {
        if (this.holders(e)) continue;
        const d = Math.min(e.body.position.distanceTo(hand), e.body.position.distanceTo(low)) - e.body.grabR;
        if (d < bestD) { bestD = d; best = { body: e.body, ent: e, pivot: new CANNON.Vec3() }; }
      } else if (e.kind === 'note') {
        if (this.holders(e)) continue;
        const d = Math.min(e.body.position.distanceTo(hand), e.body.position.distanceTo(low)) - e.body.grabR + 0.1; // a little less eager than a body: it is small and often lies on one
        if (d < bestD) { bestD = d; best = { body: e.body, ent: e, pivot: new CANNON.Vec3() }; }
      }
    }
    return best;
  }
  grab(p, g = this.findGrab(p)) {
    if (!g) return;
    const coffin = g.ent.kind === 'coffin';
    g.coffin = coffin;
    g.grip = 1;
    g.t0 = this.time;
    g.from = g.body.position.clone();
    g.end = 0;
    g.yaw = p.yaw; // which way the load is held: it follows the carrier's turn with a lag, a coffin lazily
    g.strT = 0;
    if (coffin) {
      const mate = this.holdersOf(g.ent)[0];
      if (mate) { // the second pair of hands: an end each, whichever is nearer; nothing has to jump
        g.end = g.body.pointToLocalFrame(p.body.position).z >= 0 ? 1 : -1;
        mate.grab.end = -g.end;
        g.t0 = mate.grab.t0 = this.time - HOP;
      }
    }
    p.grab = g;
    // whatever you carry passes through you instead of wedging against your legs; a body clears the truck's bed too
    for (const b of this.bodiesOf(g.ent)) { b.wakeUp(); b.collisionFilterMask &= ~(coffin ? p.bit : p.bit | G_TRUCK); }
    const h = this.holdTarget(g.ent, this.holdersOf(g.ent)).pos;
    p.hand.position.copy(h);
    if (g.ent.kind === 'corpse' && !g.ent.greeted) {
      g.ent.greeted = true;
      this.emit('toast', { text: g.ent.name, pos: [h.x, h.y + 0.6, h.z] });
    }
    this.emit('sfx', { name: 'grab', pos: [h.x, h.y, h.z] });
  }
  drop(p, assist = false) {
    const g = p.grab;
    if (!g) return;
    p.grab = null;
    if (!g.coffin) for (const b of this.bodiesOf(g.ent)) b.collisionFilterMask |= G_TRUCK;
    this.restores.push({ ent: g.ent, p, t: this.time + 0.45 }); // collide with the carrier again once it has fallen clear
    if (g.contents) this.restores.push({ ent: g.contents, p, t: this.time + 0.45 });
    let mate = g.coffin && this.holdersOf(g.ent)[0];
    if (mate && assist && this.gravePlot(g.ent)) { this.drop(mate); mate = null; } // let go over a dug grave: both hands off, in it goes
    if (mate) mate.grab.end = 0; // the one left holding it takes it across the chest again
    if (assist && g.ent.kind === 'corpse' && !this.coffinAssist(g.ent, p.hand.position)) this.tableAssist(g.ent, p.hand.position);
    if (assist && g.ent.kind === 'coffin' && !mate) this.graveAssist(g.ent);
    if (assist && g.ent.kind === 'item') { const k = this.windowAt(p.hand.position); if (!(k && this.handIn(g.ent, k)) && !this.itemCoffinAssist(g.ent, p.hand.position)) this.itemGraveAssist(g.ent, p.hand.position); }
  }
  // ---------- carrying ----------
  holdersOf(ent) { return this.ents.filter((e) => e.kind === 'digger' && e.grab && e.grab.ent === ent); }
  // how high a digger holds things: its own shoulders decide (feet + this)
  carryY(p, coffin) {
    const sh = crewRig(p.look).pivot[3].y;
    return coffin ? Math.max(0.45, Math.min(0.9, sh - 0.4)) : sh - 0.05;
  }
  // Where a held thing should be right now: { pos, quat, firm }. hs = the diggers holding it.
  holdTarget(ent, hs) {
    const p = hs[0], g = p.grab, b = g.body, t = this.time + p.id * 1.7;
    const q = new CANNON.Quaternion(), tilt = new CANNON.Quaternion();
    if (ent.kind === 'note') { // held up in front of the face to be read, text toward the carrier
      const pos = this.handPoint(p, this.carryY(p, false) + 0.4 + Math.sin(p.phase * 2) * 0.01, 0.55, g.yaw); // just under the eyes
      q.setFromEuler(0, g.yaw, 0);
      q.mult(tilt.setFromEuler(-1.15, 0, 0), q);
      return { pos, quat: q, firm: 1 };
    }
    if (ent.kind === 'item') { // a bag hugged to the chest; a crocodile lies across the arms, snout to the right
      const long = ODDITIES[ent.look].h[0] > 0.5;
      const pos = this.handPoint(p, this.carryY(p, false) - (long ? 0 : 0.12) + Math.sin(p.phase * 2) * 0.02, long ? CORPSE_FWD : 0.48, g.yaw);
      q.setFromEuler(0, g.yaw + (long ? 0 : Math.PI / 2), 0);
      if (ent.croc) q.mult(tilt.setFromEuler(Math.sin(t * 13) * 0.25, Math.sin(t * 9) * 0.3, 0), q); // it thrashes
      return { pos, quat: q, firm: long ? 0.4 : 0.7 };
    }
    if (!g.coffin) { // a body lies on its back across the arms, head to the carrier's right
      const pos = this.handPoint(p, this.carryY(p, false) + Math.sin(p.phase * 2) * 0.02, CORPSE_FWD, g.yaw);
      q.setFromEuler(0, g.yaw, 0);
      q.mult(tilt.setFromEuler(-Math.PI / 2, 0, 0), q);
      q.mult(tilt.setFromEuler(0, 0, -Math.PI / 2), q);
      return { pos, quat: q, firm: 0.35 };
    }
    const fz = b.quaternion.vmult(new CANNON.Vec3(0, 0, 1)), yawNow = Math.atan2(fz.x, fz.z);
    if (hs.length > 1) { // an end each: the coffin hangs level between the two, along the line from one to the other
      const a = hs[0].grab.end > 0 ? hs[0] : hs[1], z = a === hs[0] ? hs[1] : hs[0];
      const pa = a.body.position, pz = z.body.position;
      const pos = new CANNON.Vec3((pa.x + pz.x) / 2, (pa.y + pz.y + this.carryY(a, true) + this.carryY(z, true)) / 2, (pa.z + pz.z) / 2);
      q.setFromEuler(0, Math.atan2(pa.x - pz.x, pa.z - pz.z), 0);
      return { pos, quat: q, firm: 1 };
    }
    // alone: across the chest, whichever way round is nearer, and it sways the more the faster you go
    const k = Math.min(1, (p.speed || 0) / 1.8), w = 0.35 + 0.65 * k;
    const pos = this.handPoint(p, this.carryY(p, true) + Math.sin(t * 4.2) * 0.03 * k, COFFIN_FWD, g.yaw);
    let yaw = g.yaw + Math.PI / 2;
    if (Math.cos(yaw - yawNow) < 0) yaw += Math.PI;
    q.setFromEuler(0, yaw + Math.sin(t * 1.3) * 0.2 * w, 0);
    q.mult(tilt.setFromEuler(Math.sin(t * 1.9 + 1) * 0.16 * w, 0, Math.sin(t * 3.1) * 0.1 * w), q);
    return { pos, quat: q, firm: 0.5 };
  }
  // Steer every held thing toward its spot. The first quarter second is the jump: the thing (a coffin's passenger
  // included) moves as one rigid piece; after that only the gripped part is led and the rest hangs from it.
  driveHeld(h) {
    const seen = new Set();
    for (const p of this.ents) {
      if (p.kind !== 'digger' || !p.grab || seen.has(p.grab.ent)) continue;
      const ent = p.grab.ent, hs = this.holdersOf(ent), g = hs[0].grab, b = g.body;
      seen.add(ent);
      const t = this.holdTarget(ent, hs), tau = (this.time - g.t0) / HOP, hop = tau < 1;
      const goal = t.pos.clone();
      if (hop) {
        const e = tau * tau * (3 - 2 * tau);
        g.from.lerp(t.pos, e, goal);
        goal.y += Math.sin(Math.PI * tau) * 0.3;
      }
      const v = goal.vsub(b.position);
      v.scale(hop ? 1 / h : 14, v);
      const sp = v.length(), cap = hop ? 13 : 10;
      if (sp > cap) v.scale(cap / sp, v);
      if (!hop) for (const hp of hs) v.addScaledVector(1 / hs.length, hp.body.velocity, v); // keep up with the carriers, do not trail behind
      // rotation still to go, as an angular velocity
      const qe = t.quat.mult(b.quaternion.conjugate());
      if (qe.w < 0) qe.set(-qe.x, -qe.y, -qe.z, -qe.w);
      const sn = Math.hypot(qe.x, qe.y, qe.z), ang = 2 * Math.atan2(sn, qe.w);
      const w = new CANNON.Vec3(qe.x, qe.y, qe.z);
      w.scale(sn > 1e-6 ? Math.min(ang * (hop ? 14 : 9), 9) / sn : 0, w);
      const kv = hop ? 1 : 0.5 + 0.5 * t.firm, kw = hop ? 0.7 : 0.25 + 0.45 * t.firm;
      b.velocity.lerp(v, kv, b.velocity);
      b.angularVelocity.lerp(w, kw, b.angularVelocity);
      b.wakeUp();
      for (const hp of hs) hp.hand.position.copy(t.pos);
      if (hop) { // everything that belongs to it comes along as one piece
        const rest = this.bodiesOf(ent).filter((o) => o !== b);
        if (g.coffin) { const inside = this.coffinContents(ent); if (inside) rest.push(...inside.bodies); }
        for (const o of rest) {
          const r = o.position.vsub(b.position);
          b.angularVelocity.cross(r, o.velocity);
          o.velocity.vadd(b.velocity, o.velocity);
          o.angularVelocity.copy(b.angularVelocity);
          o.wakeUp();
        }
      }
    }
  }
  // A coffin let go over a dug grave is straightened and centered so it drops in (its passenger comes along).
  gravePlot(coffin) { // the dug grave this coffin would go into if let go right now
    const q = coffin.body.position;
    if (this.coffinUp(coffin) < 0.6 || q.y < 0) return null;
    return this.plots.find((pl) => !pl.buried && pl.depth >= 0.4 && Math.abs(q.x - pl.x) < PLOT_HALF.x + 1.2 && Math.abs(q.z - pl.z) < PLOT_HALF.z + 1.5) || null;
  }
  graveAssist(coffin) {
    const b = coffin.body, q = b.position;
    const plot = this.gravePlot(coffin);
    if (!plot) return;
    const body = this.coffinContents(coffin);
    const fz = b.quaternion.vmult(new CANNON.Vec3(0, 0, 1)).z;
    const newQ = new CANNON.Quaternion().setFromEuler(0, fz >= 0 ? 0 : Math.PI, 0);
    const newP = new CANNON.Vec3(plot.x, Math.max(q.y, COFFIN.hy + 0.08), plot.z);
    const inv = b.quaternion.inverse();
    for (const cb of body ? body.bodies : []) {
      const loc = b.pointToLocalFrame(cb.position);
      const rel = inv.mult(cb.quaternion);
      newQ.vmult(loc, cb.position);
      cb.position.vadd(newP, cb.position);
      newQ.mult(rel, cb.quaternion);
      cb.velocity.setZero(); cb.angularVelocity.setZero(); cb.wakeUp();
    }
    b.position.copy(newP);
    b.quaternion.copy(newQ);
    b.velocity.setZero(); b.angularVelocity.setZero(); b.wakeUp();
  }
  // A little forgiveness: a body let go right at an open, empty coffin is laid down inside it.
  // It stays a live ragdoll, so it still spills out if the coffin tips over.
  coffinAssist(corpse, hand) {
    const loc = new CANNON.Vec3();
    for (const e of this.ents) {
      if (e.kind !== 'coffin' || e.lid || this.coffinUp(e) < 0.7 || this.coffinContents(e)) continue;
      e.body.pointToLocalFrame(hand, loc);
      if (Math.abs(loc.x) > COFFIN.hx + 0.6 || Math.abs(loc.z) > COFFIN.hz + 0.6 || loc.y > 2 || loc.y < -0.5) continue;
      const c = e.body.position, q = e.body.quaternion, rig = corpseRig(corpse.seed);
      const m = new THREE.Matrix4().compose(new THREE.Vector3(c.x, c.y, c.z), new THREE.Quaternion(q.x, q.y, q.z, q.w), new THREE.Vector3(1, 1, 1))
        .multiply(new THREE.Matrix4().makeTranslation(0, -COFFIN.hy + 0.12 + rig.back, -rig.height / 2)) // on its back, centered
        .multiply(new THREE.Matrix4().makeRotationY(Math.PI))
        .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
      const xf = rigPose(rig, m, COFFIN_ROTS, new Float32Array(NCREW * 7));
      corpse.bodies.forEach((b, i) => {
        this.bodyFromXf(b, xf, i * 7);
        b.velocity.setZero(); b.angularVelocity.setZero(); b.wakeUp();
      });
      e.body.wakeUp();
      this.emit('sfx', { name: 'thud', pos: [c.x, c.y, c.z] });
      return true;
    }
    return false;
  }
  throwHeld(p) {
    const g = p.grab;
    if (!g) return;
    this.drop(p);
    g.ent.thrown = { by: p, t: this.time, until: this.time + 1.5 }; // a hit knocks someone over (see checkThrown)
    const f = this.fwd(p);
    const k = g.coffin ? 2.5 : 6;
    for (const b of this.bodiesOf(g.ent)) {
      b.wakeUp();
      b.velocity.x += f.x * k; b.velocity.z += f.z * k; b.velocity.y += g.coffin ? 2 : 3.5;
    }
    this.emit('sfx', { name: 'throw', pos: [p.body.position.x, 1.2, p.body.position.z] });
  }
  releaseGrabsOn(bodies) {
    for (const e of this.ents) if (e.kind === 'digger' && e.grab && bodies.has(e.grab.body)) this.drop(e);
  }
  holders(ent) { return this.holdersOf(ent).length; }

  // ---------- coffins & graves ----------
  coffinContents(coffin) {
    if (coffin.lid) return null; // a closed coffin keeps its passenger as data (see closeLid)
    const b = coffin.body, loc = new CANNON.Vec3();
    for (const e of this.ents) {
      if (e.kind !== 'corpse' || (e.z && e.z.mode !== 'down')) continue;
      b.pointToLocalFrame(e.bodies[0].position, loc); // the belly is in the box: that body is in the coffin
      if (Math.abs(loc.x) < COFFIN.hx && Math.abs(loc.z) < COFFIN.hz && loc.y > -COFFIN.hy - 0.05 && loc.y < COFFIN.hy + 0.45) return e;
    }
    return null;
  }
  coffinUp(coffin) { return coffin.body.quaternion.vmult(new CANNON.Vec3(0, 1, 0)).y; }
  coffinInPlot(plot) {
    for (const e of this.ents) {
      if (e.kind !== 'coffin') continue;
      const q = e.body.position;
      if (Math.abs(q.x - plot.x) < PLOT_HALF.x + 0.1 && Math.abs(q.z - plot.z) < PLOT_HALF.z + 0.1 && q.y < -0.05) return e;
    }
    return null;
  }
  nearestPlot(p) {
    const f = p.body.position;
    let best = null, bd = 1.1;
    for (const pl of this.plots) {
      if (!pl.active) continue;
      const dx = Math.max(0, Math.abs(f.x - pl.x) - PLOT_HALF.x), dz = Math.max(0, Math.abs(f.z - pl.z) - PLOT_HALF.z);
      const d = Math.hypot(dx, dz);
      if (d < bd) { bd = d; best = pl; }
    }
    return best;
  }
  plotStatus(plot) {
    if (plot.buried) return { act: null, hint: `Here lies ${plot.name}. R.I.P.` };
    const c = this.coffinInPlot(plot);
    if (c) {
      if (this.coffinUp(c) < 0.5) return { act: null, hint: 'The coffin is upside down! Flip it.' };
      if (!c.lid) return this.coffinStatus(c); // close (and maybe nail) it first
      if (plot.depth < PLOT_MIN_DEPTH) return { act: null, hint: 'Too shallow. Pull the coffin out and dig deeper.' };
      return { act: 'fill', coffin: c, hint: 'Hold F to fill the grave' };
    }
    const it = this.itemInPlot(plot);
    if (it) {
      if (it.croc) return { act: null, hint: "It's alive! The police want it, not the grave." };
      if (plot.depth < PLOT_MIN_DEPTH) return { act: null, hint: 'Too shallow to hide it. Dig deeper.' };
      return { act: 'fill', item: it, hint: 'Hold F to bury it quietly' };
    }
    if (plot.depth < PLOT_MAX_DEPTH) return { act: 'dig', hint: plot.depth > 0 ? 'Hold F to keep digging' : 'Hold F to dig a grave' };
    return { act: null, hint: 'Grave ready. Drop a coffin in it.' };
  }
  setDepth(plot, d) {
    plot.depth = d;
    plot.floor.position.y = -d - 1;
    plot.floor.aabbNeedsUpdate = true;
    for (const e of this.ents) for (const b of this.bodiesOf(e)) {
      if (Math.abs(b.position.x - plot.x) < 1.5 && Math.abs(b.position.z - plot.z) < 2) b.wakeUp();
    }
  }
  workPlot(p, plot, h) {
    const st = this.plotStatus(plot);
    plot.workT = this.time;
    if (st.act === 'dig') {
      this.setDepth(plot, Math.min(PLOT_MAX_DEPTH, plot.depth + h / 3.5));
      if (this.time - plot.digSfx > 0.45) { plot.digSfx = this.time; this.emit('sfx', { name: 'dig', pos: [plot.x, 0, plot.z] }); }
    } else if (st.act === 'fill') {
      plot.fill += h / 2.5;
      if (this.time - plot.digSfx > 0.45) { plot.digSfx = this.time; this.emit('sfx', { name: 'dig', pos: [plot.x, 0, plot.z] }); }
      if (plot.fill >= 1) { if (st.coffin) this.bury(plot, st.coffin); else this.buryItem(plot, st.item); }
    }
  }
  // The laying-to-rest checklist. Each missed item makes the grave restless: zombies go for restless graves first,
  // and a coffin that is not nailed shut is dug up twice as fast.
  bury(plot, coffin) {
    if (coffin.passenger.item != null) { this.buryItem(plot, null, coffin); return; } // nailed up with no body in it
    plot.item = null;
    const who = coffin.passenger, named = who.tag === who.name, dressed = who.outfit === who.suit, nailed = coffin.lid === 2;
    const blessed = !!who.blessed && who.blessed === who.rite;
    const mark = (ok) => (ok ? '✓' : '✗');
    plot.name = who.tag || 'Nobody Knows';
    plot.seed = who.seed;
    plot.unrest = (named ? 0 : 1) + (dressed ? 0 : 1) + (nailed ? 0 : 1) + (blessed ? 0 : 1);
    plot.nailed = nailed;
    plot.who = who;
    plot.cand = who.cand; plot.candles = null; plot.candleScored = false;
    plot.baseUnrest = plot.unrest; plot.unrest += 1; // no candles yet (see candleKey)
    this.removeEnt(coffin);
    for (const n of this.ents.filter((e) => e.kind === 'note' && e.of === who.id)) this.removeEnt(n); // laid to rest: the paperwork goes with them
    plot.buried = true;
    plot.buriedAt = this.time;
    plot.fill = 0;
    this.setDepth(plot, 0);
    this.buried++;
    this.payQuota([plot.x, 2.9, plot.z]);
    this.score += 1 + (named ? 1 : 0) + (dressed ? 1 : 0) + (nailed ? 1 : 0) + (blessed ? 1 : 0);
    this.emit('sfx', { name: 'bury', pos: [plot.x, 0, plot.z] });
    // the ghost waits for the candles, the last step (see candleKey): this is what it knows so far
    plot.ritesOk = named && dressed && blessed; // nails are not a mistake: they make a bad grave dig out slower
    plot.ghostGone = false;
    plot.happy = false; plot.rising = null;
    this.emit('toast', { text: `R.I.P. ${plot.name}`, pos: [plot.x, 2.3, plot.z], big: true });
    this.emit('toast', { text: `${mark(named)} name  ${mark(dressed)} outfit  ${mark(blessed)} blessed  ${mark(nailed)} nailed`, pos: [plot.x, 1.7, plot.z] });
    if (plot.unrest >= 3) this.emit('toast', { text: 'The ground grumbles...', pos: [plot.x, 1.1, plot.z] });
    else this.emit('toast', { text: 'Now light their candles at the headstone (E)', pos: [plot.x, 1.1, plot.z] });
    if (this.plots.every((pl) => pl.buried || !pl.active) && !this.markRow()) {
      const old = this.plots.filter((pl) => pl.active).reduce((a, b) => (a.buriedAt < b.buriedAt ? a : b));
      old.buried = false;
      this.emit('toast', { text: 'Graveyard full! An old plot was cleared.', pos: [old.x, 2, old.z] });
    }
  }

  // How many diggers play (bots do not count): the day's load and the night's crowd grow with it.
  crewSize() { return Math.max(1, this.ents.filter((e) => e.kind === 'digger' && !e.bot).length); }
  // Deliveries still to be dealt with: bodies to lay to rest (on the yard, in the morgue, in a closed coffin, in the
  // hearse), odd things to hand in or bury (loose or nailed up in a coffin), and what is still to come today.
  outstanding() {
    const t = this.truck, coming = t.pending == null ? TUNING.bodies(this.dayN, this.crewSize()) : t.pending;
    return this.ents.filter((e) => e.kind === 'corpse' || e.kind === 'item' || (e.kind === 'coffin' && e.passenger)).length + coming;
  }
  // "Buried X of Y": Y is today's burials plus everything still waiting
  dayTotal() { return this.today + this.outstanding(); }
  // One more delivery dealt with today (laid to rest, handed in, buried quietly); the last of the day's pays a little
  // cash (supplies come with the morning hearse). pos: where the toast goes.
  payQuota(pos) {
    this.today++;
    if (this.allDone || this.outstanding() > 0) return;
    this.allDone = true;
    const r = DAY_REWARD;
    this.cash += r.cash;
    this.emit('toast', { text: `All of today's dead laid to rest! +$${r.cash}`, pos, big: true });
    this.emit('sfx', { name: 'bell', pos });
    this.emit('reward', { kind: 'quota', text: `Buried ${this.today} of ${this.today}`, gain: `+$${r.cash}` });
  }

  // ---------- the gates ----------
  // Open by day (the hearse drives through), shut at sunset once the hearse is clear of them. A gate at 0 HP is broken:
  // the zombies walk out onto the road to town, and that is the end (see lose).
  updateGates(h) {
    const night = this.phase === 'night', tx = this.truck.body.position.x;
    this.gates.forEach((g, i) => {
      const shut = night && g.hp > 0;
      if (shut && g.open && (this.truck.state === 'away' || Math.abs(tx - g.x) > 6)) {
        g.open = false;
        const b = new CANNON.Body({ mass: 0, material: this.mGround, collisionFilterGroup: G_GROUND, collisionFilterMask: ALL });
        b.addShape(new CANNON.Box(new CANNON.Vec3(0.15, 1.2, GATE_HALF)));
        b.position.set(g.x, 1.2, g.z);
        this.world.addBody(b);
        g.body = b;
        this.emit('sfx', { name: 'thud', pos: [g.x, 1, g.z] });
      } else if (!shut && !g.open) {
        g.open = true;
        if (g.body) this.world.removeBody(g.body);
        g.body = null;
      }
      // a repair nobody is hammering at any more starts over
      if (g.work && !this.ents.some((d) => d.kind === 'digger' && d.digging && d.workKey === 'repairg' + i)) g.work = 0;
    });
  }
  damageGate(i, dmg) {
    const g = this.gates[i];
    if (!g || g.hp <= 0) return;
    g.hp = Math.max(0, g.hp - dmg);
    this.emit('sfx', { name: 'thud', pos: [g.x, 1, g.z] });
    if (g.hp > 0) return;
    if (g.body) this.world.removeBody(g.body);
    g.body = null;
    g.open = true;
    this.emit('toast', { text: 'The gate is broken! They are out on the road!', pos: [g.x, 2.6, g.z], big: true });
    this.emit('sfx', { name: 'bonk', pos: [g.x, 1, g.z] });
    this.lose('gate');
  }
  repairGate(g) {
    const c = TUNING.gateRepairCost;
    if (this.boards < c.boards || this.nails < c.nails || g.hp <= 0) return;
    this.boards -= c.boards;
    this.nails -= c.nails;
    g.hp = Math.min(TUNING.gateHp, g.hp + TUNING.gateRepair);
    g.patches++;
    this.emit('sfx', { name: 'bonk', pos: [g.x, 1, g.z] });
    this.emit('toast', { text: `Gate ${Math.round(g.hp)}/${TUNING.gateHp}`, pos: [g.x, 2.4, g.z] });
  }
  // The game is lost: a gate broke, or a body walked off to town. The screen comes a moment later (TUNING.defeatDelay).
  lose(why) {
    if (this.lost) return;
    this.lost = { t: this.time, days: Math.max(0, this.dayN - 1), buried: this.buried, why };
    this.emit('toast', { text: 'ZOMBIES IN TOWN!', pos: [0, 4, ROAD_Z], big: true });
  }
  // a hammer blow every TUNING.hammerEvery while nailing or repairing: the swing, the sound
  hammer(p, h, pos) {
    const E = TUNING.hammerEvery;
    p.hamT = (p.hamT || 0) + h;
    if (Math.floor(p.hamT / E) === Math.floor((p.hamT - h) / E)) return;
    p.hammerT = this.time;
    this.emit('sfx', { name: 'bonk', pos });
  }

  // ---------- fence, traps and repairs ----------
  buildFence(f) {
    for (const [p0, p1] of f.pieces) {
      const c = (p0 + p1) / 2, half = (p1 - p0) / 2;
      const b = new CANNON.Body({ mass: 0, material: this.mGround, collisionFilterGroup: G_GROUND, collisionFilterMask: ALL });
      b.addShape(new CANNON.Box(f.axis === 'z' ? new CANNON.Vec3(half, 1, 0.15) : new CANNON.Vec3(0.15, 1, half)));
      if (f.axis === 'z') b.position.set(c, 1, f.at); else b.position.set(f.at, 1, c);
      this.world.addBody(b);
      f.bodies.push(b);
    }
  }
  fenceMid(f) { return f.axis === 'z' ? [(f.a0 + f.a1) / 2, f.at] : [f.at, (f.a0 + f.a1) / 2]; }
  // the fence section nearest to a point by the fence line (-1: none)
  fenceNear(q) {
    return Math.abs(Math.abs(q.x) - FENCE) < Math.abs(Math.abs(q.z) - FENCE) ? fenceSectionAt(Math.sign(q.x) * FENCE, q.z) : fenceSectionAt(q.x, Math.sign(q.z) * FENCE);
  }
  damageFence(i, dmg) {
    const f = this.fence[i];
    if (!f || f.hp <= 0) return;
    f.hp = Math.max(0, f.hp - dmg);
    const [x, z] = this.fenceMid(f);
    if (this.time > f.bashSfx) { f.bashSfx = this.time + 0.7; this.emit('sfx', { name: 'thud', pos: [x, 1, z] }); }
    if (f.hp <= 0) {
      for (const b of f.bodies) this.world.removeBody(b);
      f.bodies = [];
      this.emit('toast', { text: 'The fence gave way!', pos: [x, 2.4, z], big: true });
      this.emit('sfx', { name: 'bonk', pos: [x, 1, z] });
    }
  }
  // A walker shoving the fence wears it down; an armed trap under it snaps shut. True when the trap got it.
  walkerHazards(e, h) {
    const z = e.z;
    if (z.mode !== 'walk' && z.mode !== 'attack') return false;
    const q = z.body.position;
    for (const t of this.traps) {
      if (!t.armed || t.dur <= 0 || Math.hypot(q.x - t.x, q.z - t.z) >= 0.6) continue;
      t.armed = false;
      t.rearm = this.time + 4;
      t.dur--;
      const a = Math.atan2(q.x - t.x, q.z - t.z);
      this.knock(e, Math.sin(a) * 1.5, 2.5, Math.cos(a) * 1.5);
      this.emit('toast', { text: t.dur ? 'SNAP!' : 'SNAP! The trap broke.', pos: [t.x, 1.4, t.z] });
      this.emit('sfx', { name: 'bonk', pos: [t.x, 0.3, t.z] });
      return true;
    }
    return false;
  }
  // what needs fixing within reach: a used-up trap or a worn fence section
  repairTarget(p) {
    const q = p.body.position;
    const gi = gateNear(q.x, q.z);
    if (gi >= 0) {
      const g = this.gates[gi], c = TUNING.gateRepairCost;
      if (g.hp > 0 && g.hp < TUNING.gateHp) {
        if (this.boards < c.boards) return { act: null, hint: 'No boards' };
        if (this.nails < c.nails) return { act: null, hint: 'No nails' };
        return { act: 'repair', gate: gi, hint: `Hold F to repair the gate (${Math.round(g.hp)}/${TUNING.gateHp} · 1 board, 2 nails)` };
      }
    }
    for (let i = 0; i < this.traps.length; i++) {
      const t = this.traps[i];
      if (t.dur < TRAP_DUR && Math.hypot(q.x - t.x, q.z - t.z) < 1.4) {
        return this.nails >= 2 ? { act: 'repair', trap: i, hint: `Hold F to fix the trap (2 of ${this.nails} nails)` } : { act: null, hint: 'This trap needs 2 nails to fix.' };
      }
    }
    return null; // the fence takes no damage any more (the zombies go for the gates)
  }
  repair(w) {
    if (w.trap !== undefined) {
      const t = this.traps[w.trap];
      if (this.nails < 2) return;
      this.nails -= 2;
      t.dur = TRAP_DUR;
      t.armed = true;
      this.emit('toast', { text: 'Trap fixed and set', pos: [t.x, 1.2, t.z] });
      return;
    }
    const f = this.fence[w.fence];
    if (this.boards < 1 || this.nails < 2) return;
    this.boards -= 1;
    this.nails -= 2;
    const down = f.hp <= 0;
    f.hp = FENCE_HP;
    if (down) this.buildFence(f);
    const [x, z] = this.fenceMid(f);
    this.emit('toast', { text: down ? 'Fence rebuilt' : 'Fence patched', pos: [x, 2, z] });
  }
  updateTraps() {
    for (const t of this.traps) if (!t.armed && t.dur > 0 && this.time > t.rearm) t.armed = true;
  }

  // ---------- the morgue: hatch, tags, outfits, lids, nails ----------
  coffinDist(p, c) {
    const loc = c.body.pointToLocalFrame(p.body.position);
    return Math.abs(loc.y) > 1.5 ? Infinity : Math.hypot(Math.max(0, Math.abs(loc.x) - COFFIN.hx), Math.max(0, Math.abs(loc.z) - COFFIN.hz));
  }
  coffinStatus(c) {
    if (this.coffinUp(c) < 0.5) return { act: null, hint: 'The coffin is upside down! Flip it.' };
    if (!c.lid) {
      const body = this.coffinContents(c), item = !body && this.coffinItem(c);
      if (item) return { act: 'lid', coffin: c, item, hint: 'Hold F to close the lid on it' };
      return body ? { act: 'lid', coffin: c, body, hint: 'Hold F to close the lid' } : { act: null, hint: 'Empty coffin. Lay a body in it.' };
    }
    if (c.lid === 2) return { act: null, hint: 'Nailed shut. Carry it to a dug grave.' };
    return this.nails >= NAIL_COST
      ? { act: 'nail', coffin: c, hint: `Hold F to nail it shut (${NAIL_COST} of ${this.nails} nails)` }
      : { act: null, hint: 'Out of nails. Carry it to a dug grave as it is.' };
  }
  // What F does right now: fill a grave, repair, close or nail a coffin, or dig.
  workTarget(p) {
    const plot = this.nearestPlot(p), ps = plot && this.plotStatus(plot);
    if (ps && ps.act === 'fill') return { ...ps, plot };
    const rt = this.repairTarget(p);
    if (rt && rt.act) return rt;
    const dr = this.stationBody(p, MORGUE.dress);
    if (dr && dr.outfit !== 'shroud' && !p.choose) return { act: 'redress', body: dr, hint: 'Hold F to change their clothes' };
    const rg = this.stationBody(p, MORGUE.desk);
    if (rg && rg.tag && !p.naming) return { act: 'retag', body: rg, hint: 'Hold F to write the toe tag again' };
    // a blessing gone wrong (or a change of mind): hold F at the bier to take the charms again
    const bl = this.nearStation(p, MORGUE.chapel) && !p.grab && p.charm < 0 && !p.chant && this.stationBody(p, MORGUE.chapel);
    if (bl && bl.blessed) return { act: 'rebless', body: bl, hint: 'Hold F to bless them again' };
    const near = this.ents.filter((e) => e.kind === 'coffin' && this.coffinDist(p, e) < 1.15).sort((a, b) => this.coffinDist(p, a) - this.coffinDist(p, b));
    const cs = near.map((c) => this.coffinStatus(c)).find((st) => st.act);
    return cs || (ps ? { ...ps, plot } : near.length ? this.coffinStatus(near[0]) : rt);
  }
  doWork(p, h) {
    const w = this.workTarget(p);
    p.tool = w && w.act;
    if (!w || !w.act) { p.work = 0; p.workKey = ''; return; }
    const key = w.act + (w.coffin ? w.coffin.id : w.plot ? w.plot.i : w.gate !== undefined ? 'g' + w.gate : w.trap !== undefined ? 't' + w.trap : w.fence !== undefined ? 'f' + w.fence : w.body ? 'b' + w.body.id : '');
    if (p.workKey !== key) { p.workKey = key; p.work = 0; p.hamT = TUNING.hammerEvery - 0.05; }
    // digging, filling and repairing a gate go faster together, but not endlessly (TUNING.crewWork): one shared job
    const crew = this.ents.filter((d) => d.kind === 'digger' && !d.rag && d.digging && d.workKey === key).length || 1;
    const share = TUNING.crewWork(crew) / crew;
    if (w.act === 'dig' || w.act === 'fill') { this.workPlot(p, w.plot, h * share); return; }
    if (w.gate !== undefined) {
      const g = this.gates[w.gate];
      g.work += h * share;
      this.hammer(p, h, [g.x, 1, g.z]);
      if (g.work >= TUNING.gateRepairTime) { g.work = 0; this.repairGate(g); }
      return;
    }
    p.work += h;
    if (w.act === 'nail' || w.act === 'repair') { // hammer blows
      const q = w.coffin ? w.coffin.body.position : p.body.position;
      this.hammer(p, h, [q.x, q.y, q.z]);
    }
    if (p.work < (w.act === 'redress' || w.act === 'rebless' || w.act === 'retag' ? 0.5 : w.act === 'lid' ? 1 : w.act === 'repair' ? 2 : 1.6)) return;
    p.work = 0;
    if (w.act === 'redress') this.openWardrobe(p, w.body);
    else if (w.act === 'retag') this.openNames(p, w.body);
    else if (w.act === 'rebless') this.takeCharms(p);
    else if (w.act === 'lid') this.closeLid(w.coffin, w.body || w.item);
    else if (w.act === 'repair') this.repair(w);
    else this.nailLid(w.coffin);
  }
  // The lid goes on: from here the passenger is data on the coffin, not a ragdoll, and the coffin weighs for both.
  closeLid(c, body) {
    const item = body.kind === 'item';
    c.passenger = item ? { item: body.look, id: body.id }
      : { name: body.name, seed: body.seed, suit: body.suit, outfit: body.outfit, tag: body.tag, rite: body.rite, cand: body.cand, blessed: body.blessed, id: body.id };
    this.releaseGrabsOn(new Set(this.bodiesOf(body)));
    this.removeEnt(body);
    c.lid = 1;
    const b = c.body;
    b.addShape(new CANNON.Box(new CANNON.Vec3(COFFIN.hx, 0.03, COFFIN.hz)), new CANNON.Vec3(0, COFFIN.hy, 0));
    b.mass = 25 + (item ? ODDITIES[body.look].mass : CORPSE_MASS);
    b.updateMassProperties();
    b.aabbNeedsUpdate = true;
    b.wakeUp();
    this.version++;
    this.emit('sfx', { name: 'thud', pos: [b.position.x, b.position.y, b.position.z] });
    this.emit('toast', { text: item ? 'Nobody needs to know. Nail it, bury it.' : `Goodnight, ${body.tag || 'whoever you are'}`, pos: [b.position.x, b.position.y + 1, b.position.z] });
  }
  nailLid(c) {
    if (this.nails < NAIL_COST || c.lid !== 1) return;
    this.nails -= NAIL_COST;
    c.lid = 2;
    this.version++;
    const q = c.body.position;
    this.emit('toast', { text: `Nailed shut! ${this.nails} nails left`, pos: [q.x, q.y + 1, q.z] });
  }
  atHatch(p) {
    const q = p.body.position, tb = MORGUE.table;
    return Math.abs(q.x - tb.x) < tb.hx + 0.6 && q.z > tb.z - 1.6 && q.z < MORGUE.z1 && insideMorgue(q.x, q.z);
  }

  // ---------- the morgue's stations ----------
  // Bodies lying on a station's table (nobody holding them).
  bodiesOn(st) {
    return this.ents.filter((e) => {
      if (e.kind !== 'corpse' || e.z || this.holders(e)) return false;
      const q = e.bodies[0].position;
      return Math.abs(q.x - st.x) < st.hx + 0.25 && Math.abs(q.z - st.z) < st.hz + 0.4 && q.y > st.top - 0.15 && q.y < st.top + 1.2;
    });
  }
  // The body on a station the digger stands at, or null.
  stationBody(p, st) {
    const q = p.body.position;
    if (p.rag || !insideMorgue(q.x, q.z) || !atStation(st, q.x, q.z)) return null;
    return this.bodiesOn(st)[0] || null;
  }
  nearStation(p, st) { const q = p.body.position; return !p.rag && insideMorgue(q.x, q.z) && atStation(st, q.x, q.z); }
  // Lay a body on its back along a table (the intake table, the registry desk, the dressing table).
  layOn(body, st, stacked = 0) {
    const rig = corpseRig(body.seed);
    const m = new THREE.Matrix4().makeTranslation(st.x + rig.height / 2, st.top + rig.back + 0.08 + stacked * 0.45, st.z)
      .multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2))
      .multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
    const xf = rigPose(rig, m, limpRots(rng(body.seed)), new Float32Array(NCREW * 7));
    body.bodies.forEach((b, i) => {
      this.bodyFromXf(b, xf, i * 7);
      b.velocity.setZero(); b.angularVelocity.setZero(); b.wakeUp();
    });
  }
  // A body let go over a free station table is laid out straight on it (like coffinAssist for coffins).
  tableAssist(body, hand) {
    for (const st of [MORGUE.desk, MORGUE.dress, MORGUE.chapel, MORGUE.table]) {
      if (Math.abs(hand.x - st.x) > st.hx + 0.6 || Math.abs(hand.z - st.z) > st.hz + 0.9 || hand.y > st.top + 1.8) continue;
      if (this.bodiesOn(st).some((e) => e !== body)) continue;
      this.layOn(body, st);
      this.emit('sfx', { name: 'thud', pos: [st.x, st.top, st.z] });
      return true;
    }
    return false;
  }
  // ---------- the slot machine at intake (built round the hatch; ?bandit=solid: closing it) ----------
  // E pulls the lever while the hearse waits behind the wall with deliveries aboard and the intake table is clear. The
  // three reels always stop on three of a kind; TUNING.slotSpin later that delivery drops out of the machine onto the
  // table: the next body from the hearse, or (by the symbol) something else in its place.
  tableClear() {
    const tb = MORGUE.table;
    return !this.bodiesOn(tb).length && !this.ents.some((e) => e.kind === 'item' && !this.holders(e)
      && Math.abs(e.body.position.x - tb.x) < tb.hx + 0.25 && Math.abs(e.body.position.z - tb.z) < tb.hz + 0.4 && e.body.position.y > tb.top - 0.15);
  }
  // Symbols the game can deliver so far (the rest of SLOT come with later pieces: they never come up until then).
  slotReady(s) { return s.id === 'body' || !!s.odd; }
  rollSlot() {
    const W = TUNING.slotWeights, ok = SLOT.map((s) => (this.slotReady(s) ? W[s.id] || 0 : 0));
    let r = this.rand() * ok.reduce((a, b) => a + b, 0);
    for (let i = 0; i < ok.length; i++) if ((r -= ok[i]) < 0) return i;
    return 0;
  }
  canSpin() { return this.truck.state === 'wait' && !this.slot.spinning && this.cargoInBed().length > 0 && this.tableClear(); }
  spin(p) {
    const s = this.slot, B = MORGUE.bandit, pos = [B.x, 1.5, MORGUE.z1 - 0.5];
    s.n++; s.out = this.rollSlot(); s.t = this.time; s.spinning = true;
    this.truck.t = this.time; // the driver waits while it spins
    this.emit('sfx', { name: 'lever', pos });
    this.emit('sfx', { name: 'reels', pos });
  }
  updateSlot() {
    const s = this.slot;
    if (!s.spinning || this.time - s.t < TUNING.slotSpin) return;
    s.spinning = false;
    const body = this.cargoInBed()[0];
    if (!body) return; // the hearse left in the meantime (nightfall): nothing to deliver
    const sym = SLOT[s.out], tb = MORGUE.table;
    this.emit('sfx', { name: 'jackpot', pos: [tb.x, 1.6, MORGUE.z1 - 0.5] });
    if (!sym.odd) { this.acceptBody(body); return; }
    // something else came out in the body's place: the body was never there (it and its note go)
    for (const n of this.notesOf(body)) this.removeEnt(n);
    this.removeEnt(body);
    this.acceptItem(ODDITIES.findIndex((o) => o.id === sym.odd));
  }
  // The next body from the hearse out of the chute onto the intake table.
  acceptBody(body) {
    if (!body) return false;
    const tb = MORGUE.table;
    this.layOn(body, tb, this.bodiesOn(tb).filter((e) => e !== body).length);
    body.greeted = true;
    for (const n of this.notesOf(body)) this.removeEnt(n); // one note per body
    this.spawnNote(body, tb.x + tb.hx - 0.22, tb.top + 0.01, tb.z - tb.hz + 0.16, 0.12); // its note, at the front corner of the table
    this.truck.t = this.time; // the driver waits again for the next one (see the 'wait' state in the truck update)
    this.emit('sfx', { name: 'thud', pos: [tb.x, tb.top, tb.z] });
    this.emit('toast', { text: `Note: ${body.name}, ${outfitLabel(body.suit).toLowerCase()}`, pos: [tb.x, tb.top + 1.1, tb.z] });
    return true;
  }
  // a digger standing at the slot machine (in front of the intake table)
  atBandit(p) { return this.atHatch(p); }
  // The registry desk: E opens a choice of four names that look alike (similarNames); the one picked (pk/pv, like the
  // outfits) is written on a toe tag tied to the body's foot. Pick wrong and the name is wrong: the ghost will be sad.
  openNames(p, body) {
    p.naming = { id: body.id, names: similarNames(body.name, body.seed) };
    const q = body.bodies[0].position;
    this.emit('sfx', { name: 'grab', pos: [q.x, q.y, q.z] });
  }
  pickName(p, i) {
    const n = p.naming, body = n && this.byId(n.id);
    p.naming = null;
    if (!body || !n.names[i]) return;
    body.tag = n.names[i];
    this.version++;
    const q = body.bodies[0].position;
    this.emit('sfx', { name: 'grab', pos: [q.x, q.y, q.z] });
    this.emit('toast', { text: `Toe tag: ${body.tag}`, pos: [q.x, q.y + 0.8, q.z] });
  }
  checkNames(p) {
    if (!p.naming) return;
    const body = this.byId(p.naming.id);
    if (!body || p.rag || p.grab || !this.nearStation(p, MORGUE.desk) || !this.bodiesOn(MORGUE.desk).includes(body)) p.naming = null;
  }
  // The dressing table: E opens the outfit choice for the body on it; the pick comes in through the input (pk/pv).
  openWardrobe(p, body) {
    p.choose = body.id;
    const q = body.bodies[0].position;
    this.emit('sfx', { name: 'grab', pos: [q.x, q.y, q.z] });
  }
  pickOutfit(p, i) {
    const body = p.choose && this.byId(p.choose);
    p.choose = null;
    if (!body || !OUTFITS[i]) return;
    body.outfit = OUTFITS[i].id;
    this.version++;
    const q = body.bodies[0].position, pos = [q.x, q.y + 0.8, q.z];
    this.emit('toast', { text: `Dressed in the ${outfitLabel(body.outfit).toLowerCase()}`, pos });
    this.emit('sfx', { name: 'grab', pos });
  }
  // the outfit choice stays open only while you stand at the dressing table with that body on it
  checkWardrobe(p) {
    if (!p.choose) return;
    const body = this.byId(p.choose);
    if (!body || p.rag || p.grab || !this.nearStation(p, MORGUE.dress) || !this.bodiesOn(MORGUE.dress).includes(body)) p.choose = null;
  }
  // The chapel: take the charms from the rack (E), pick one (wheel, keys 1-4 or a tap: input cw), then E or a click
  // over a body on the bier hums the blessing for CHANT_TIME while the digger waves the charm. The body is blessed with
  // the charm in hand; the note says which one it should be. Walk off and the charms go back on the rack.
  takeCharms(p) {
    p.charm = Number.isFinite(p.input.cw) ? ((Math.round(p.input.cw) % RITES.length) + RITES.length) % RITES.length : 0;
    const q = p.body.position;
    this.emit('sfx', { name: 'grab', pos: [q.x, 1.2, q.z] });
  }
  putCharmsBack(p) { p.charm = -1; p.chant = null; }
  startChant(p, body) {
    p.chant = { t0: this.time, body: body.id, charm: p.charm };
    const q = body.bodies[0].position;
    this.emit('sfx', { name: 'hum', pos: [q.x, q.y, q.z] });
  }
  updateChant(p) {
    const c = p.chant, body = this.byId(c.body);
    // stepping away or the body leaving the bier breaks it off
    if (!body || !this.nearStation(p, MORGUE.chapel) || !this.bodiesOn(MORGUE.chapel).includes(body)) { p.chant = null; return; }
    if (this.time - c.t0 < CHANT_TIME) return;
    body.blessed = RITES[c.charm].id;
    p.chant = null;
    p.charm = -1; // done: the charms go back on the rack, the hands are free for the body
    const q = body.bodies[0].position, pos = [q.x, q.y + 0.9, q.z];
    this.emit('toast', { text: `Blessed with the ${riteLabel(body.blessed)}`, pos });
    this.emit('sfx', { name: 'bell', pos });
  }
  checkCharms(p) { if (p.charm >= 0 && (p.rag || p.grab || !this.nearStation(p, MORGUE.chapel))) this.putCharmsBack(p); }
  chapelKey(p) {
    if (!this.nearStation(p, MORGUE.chapel) || p.grab || p.chant) return !!p.chant;
    const body = this.stationBody(p, MORGUE.chapel);
    if (p.charm >= 0) { if (body) this.startChant(p, body); return true; } // charms in hand: bless whoever lies there
    if (body && body.blessed) return false;  // already blessed: the click picks them up
    this.takeCharms(p);
    return true;
  }

  // Candles at the headstone. At a filled grave E opens the choice (a color: input cc, how many: input cn) and E again
  // lights them. The note says what the dead want; the right candles take one unrest off the grave, so a grave
  // without candles (or with the wrong ones) stays a little restless. They can be changed later.
  stonePlot(p) {
    const q = p.body.position;
    return this.plots.find((pl) => pl.buried && pl.item == null && Math.abs(q.x - pl.x) < PLOT_HALF.x + 0.9 && Math.abs(q.z - pl.z) < PLOT_HALF.z + 0.9) || null;
  }
  readCandleInput(p) {
    const inp = p.input;
    if (Number.isFinite(inp.cc)) p.cc = Math.max(0, Math.min(CANDLES.length - 1, Math.round(inp.cc)));
    if (Number.isFinite(inp.cn)) p.cn = Math.max(1, Math.min(MAX_CANDLES, Math.round(inp.cn)));
  }
  candleKey(p) {
    if (p.candle != null) { // the choice is open: light them
      const plot = this.plots[p.candle];
      p.candle = null;
      if (!plot || !plot.buried) return true;
      plot.candles = { c: CANDLES[p.cc].id, n: p.cn };
      const ok = !!plot.cand && plot.candles.c === plot.cand.c && plot.candles.n === plot.cand.n;
      plot.unrest = (plot.baseUnrest || 0) + (ok ? 0 : 1);
      if (ok && !plot.candleScored) { plot.candleScored = true; this.score += 1; }
      const pos = [plot.x, 1.3, plot.z - PLOT_HALF.z + 0.5];
      this.emit('sfx', { name: ok ? 'bell' : 'grab', pos });
      this.emit('toast', { text: ok ? `${candleLabel(plot.candles)} candles: just as they wished` : `${candleLabel(plot.candles)} candles... not what the note said`, pos });
      // the candles are the last step: now the ghost leaves the grave, happy only if everything was right, candles too
      // (lighting them again later changes the unrest, but the ghost has gone)
      if (!plot.ghostGone) {
        plot.ghostGone = true;
        const happy = !!plot.ritesOk && ok;
        plot.happy = happy; // a happy ghost: nobody rises from this grave
        this.emit('ghost', { pos: [plot.x, 0.2, plot.z], happy });
        this.emit('sfx', { name: happy ? 'ghostHappy' : 'ghostSad', pos: [plot.x, 1, plot.z] });
      }
      return true;
    }
    if (p.grab || p.charm >= 0) return false;
    const plot = this.stonePlot(p);
    if (!plot) return false;
    p.candle = this.plots.indexOf(plot);
    p.cc = 0; p.cn = 1;
    this.readCandleInput(p);
    return true;
  }
  checkCandles(p) {
    if (p.candle == null) return;
    const plot = this.plots[p.candle];
    if (p.rag || p.grab || !plot || !plot.buried || this.stonePlot(p) !== plot) p.candle = null;
  }

  // The big red NO DELIVERY button on the morgue's north wall: by day E switches today's remaining deliveries off (the
  // load at the hatch stays) and back on. Held back, they arrive with tomorrow's first load (see startDay, updateTruck).
  atNoDelivery(p) {
    const q = p.body.position, nb = MORGUE.noDelivery;
    return !p.rag && !p.grab && insideMorgue(q.x, q.z) && Math.abs(q.x - nb.x) < 0.9 && q.z > MORGUE.z1 - 1.7;
  }
  toggleNoDelivery(p) {
    const nb = MORGUE.noDelivery, pos = [nb.x, nb.y + 0.6, MORGUE.z1 - 0.4];
    if (this.phase !== 'day') { this.emit('toast', { text: 'No hearse comes at night anyway', pos }); return; }
    this.noDelivery = !this.noDelivery;
    this.emit('sfx', { name: 'buzzer', pos }); // a low buzzer either way
    this.emit('toast', { text: this.noDelivery ? 'NO DELIVERY TODAY. Tomorrow brings them all!' : 'Deliveries are back on for today', pos, big: true });
  }

  // A coffin on the belt: slides from the slot to the middle of the table in BELT_TIME, then lands as an ordinary coffin.
  updateBelt() {
    for (const c of this.ents) {
      if (c.kind !== 'coffin' || !c.belt) continue;
      const b = c.body, k = Math.min(1, (this.time - c.belt.t) / 2.4), S = MORGUE.stock;
      b.position.set(S.x, S.top + COFFIN.hy + 0.03, c.belt.z0 + (c.belt.z1 - c.belt.z0) * k);
      b.velocity.set(0, 0, k < 1 ? (c.belt.z1 - c.belt.z0) / 2.4 : 0);
      if (k >= 1) {
        c.belt = null;
        b.type = CANNON.Body.DYNAMIC; b.mass = 25; b.updateMassProperties(); b.collisionFilterMask = ALL; b.velocity.setZero(); b.wakeUp();
        this.emit('sfx', { name: 'thud', pos: [S.x, S.top + 0.3, S.z] });
      }
    }
  }
  // The coffin waiting on the stock table, if any.
  stockCoffin() {
    const S = MORGUE.stock;
    return this.ents.find((e) => {
      if (e.kind !== 'coffin') return false;
      const q = e.body.position;
      return Math.abs(q.x - S.x) < S.hx + 0.4 && Math.abs(q.z - S.z) < S.hz + 0.4 && q.y > S.top - 0.1 && q.y < S.top + 1.2;
    });
  }
  // A fresh coffin comes in from the stockroom whenever the stock table is clear.
  restockCoffin(quiet = false) {
    const S = MORGUE.stock;
    if (this.coffinStock <= 0 || this.stockCoffin() || this.ents.filter((e) => e.kind === 'coffin').length >= 8) return;
    const onTable = (q) => Math.abs(q.x - S.x) < S.hx + 0.3 && Math.abs(q.z - S.z) < S.hz + 0.3 && q.y > S.top - 0.3;
    if (this.ents.some((e) => (e.kind === 'digger' && onTable(this.feet(e))) || (e.kind === 'corpse' && onTable(e.bodies[0].position)))) return;
    this.coffinStock--;
    if (quiet) { this.spawnCoffin(S.x, S.top + 0.02, S.z, Math.PI / 2); return; }
    // it rides in on the belt: out of the slot in the south wall, across the rollers onto the table
    const c = this.spawnCoffin(S.x, S.top + 0.03, MORGUE.z0 - 0.62, Math.PI / 2);
    c.body.type = CANNON.Body.KINEMATIC; c.body.collisionFilterMask = 0; c.body.updateMassProperties();
    c.belt = { t: this.time, z0: MORGUE.z0 - 0.62, z1: S.z };
    this.emit('sfx', { name: 'shutter', pos: [S.x, S.top + 0.3, MORGUE.z0] });
    this.emit('toast', { text: 'A coffin rides in on the belt', pos: [S.x, S.top + 1.2, S.z] });
  }
  // The workbench in the carpenter's corner by the shed: E opens it, and the digger hammers a coffin together to the
  // beat (the timing game runs on that player's screen, main.js: runQte). The result comes back in the input (qk/qv:
  // how many beats were hit); enough of them and a coffin goes into the stockroom, to come out on the stock table.
  atBench(p) { const q = p.body.position; return !p.rag && !p.grab && Math.hypot(q.x - CARPENTER.x, q.z - CARPENTER.z) < 1.9; }
  openBench(p) {
    p.craft = { t: this.time };
    this.emit('sfx', { name: 'grab', pos: [CARPENTER.x, 1, CARPENTER.z] });
  }
  finishBench(p, hits) {
    if (!p.craft) return;
    p.craft = null;
    const pos = [CARPENTER.x, 1.8, CARPENTER.z];
    if (hits >= TUNING.craftHits) {
      this.coffinStock++;
      this.emit('toast', { text: `A coffin! It goes onto the belt (${this.coffinStock} waiting)`, pos, big: true });
      this.emit('sfx', { name: 'bury', pos });
    } else {
      this.emit('toast', { text: `Botched it (${hits}/${TUNING.craftNotes} in time). Try again`, pos });
      this.emit('sfx', { name: 'thud', pos });
    }
  }
  checkBench(p) { if (p.craft && !this.atBench(p)) p.craft = null; }
  // E in the morgue: take a body in at the hatch, write the name tag at the registry desk, choose an outfit at the
  // dressing table. False when none of that applies, so the usual grab / shovel swing happens.
  // The next body comes through the hatch only onto a clear intake table: with one lying there, E picks it up.
  // With the outfit choice open, E picks the body up too (the choice closes), so nobody is stuck dressing them.
  morgueKey(p) {
    if (this.atBandit(p) && this.slot.spinning) return true; // the reels are turning: wait for it
    if (this.atBandit(p) && this.canSpin()) { this.spin(p); return true; }
    const reg = this.stationBody(p, MORGUE.desk);
    if (reg && !reg.tag && !p.naming) { this.openNames(p, reg); return true; }
    const dr = this.stationBody(p, MORGUE.dress);
    if (dr && dr.outfit === 'shroud' && !p.choose) { this.openWardrobe(p, dr); return true; }
    if (this.atNoDelivery(p)) { this.toggleNoDelivery(p); return true; }
    return this.chapelKey(p);
  }
  morgueHint(p) {
    if (p.choose) return 'Pick an outfit: wheel and E, or keys 1-5 · Q to cancel';
    if (p.naming) return 'Which name is on the note? Wheel and E, or keys 1-4 · Q to cancel';
    const wk = this.windowNear(p);
    if (wk) {
      const s = this.windows[wk].state, name = WINDOW_LABEL[wk];
      if (this.phase === 'night') return `${name}: closed for the night`;
      if (s === 'closed') return `E: ring the ${name} bell`;
      if (s === 'ringing') return `${name}: someone is coming to the window...`;
      return p.grab && p.grab.ent.kind === 'item' ? `E: hand it over to ${name}` : `${name} is open: hand things over here`;
    }
    if (this.atNoDelivery(p) && this.phase === 'day') return this.noDelivery ? 'E: take deliveries again today' : 'E: NO MORE DELIVERIES today (tomorrow brings twice as many)';
    if (p.chant) return 'Humming the blessing... stay by the bier';
    if (this.nearStation(p, MORGUE.chapel) && !p.grab) {
      const body = this.stationBody(p, MORGUE.chapel), held = p.charm >= 0 ? RITES[p.charm].label : '';
      if (held) return body ? `${held} · wheel or 1-4 to change · E: bless ${body.name}` : `${held} in hand · lay a body on the bier · Q: put back`;
      if (body && body.blessed) return `${body.name} is blessed (${riteLabel(body.blessed)}) · E: pick them up · hold F: bless again`;
      return body ? `Chapel: E to take the charms and bless ${body.name}` : 'Chapel: lay a body on the bier to bless them';
    }
    if (this.atBandit(p) && this.slot.spinning) return 'The reels are turning...';
    if (this.truck.state === 'wait' && this.atBandit(p) && this.cargoInBed().length) {
      const on = this.bodiesOn(MORGUE.table)[0];
      if (on) return `E: pick up ${on.name} · the machine pays out when the table is clear`;
      if (!this.tableClear()) return 'Clear the table first: the machine pays out onto it';
      return `E: pull the lever (${this.cargoInBed().length} to come today)`;
    }
    if (this.truck.state === 'wait' && this.atBandit(p)) return this.truck.pending > 0 ? 'The hearse is empty: it goes back for the rest' : "The hearse is empty: that was today's last delivery";
    if (p.craft) return 'Hammer to the beat: 1-4 or Q W E R as each nail reaches the line · X: stop';
    if (this.atBench(p)) return `E: build a coffin at the workbench (${this.coffinStock} waiting for the belt)`;
    {
      const S = MORGUE.stock, q = p.body.position;
      if (!this.stockCoffin() && insideMorgue(q.x, q.z) && Math.abs(q.x - S.x) < S.hx + 1 && Math.abs(q.z - S.z) < S.hz + 1.2)
        return this.coffinStock > 0 ? 'A coffin is on its way, on the belt' : 'No coffins left: build one at the workshop (the doorway in the west wall)';
    }
    if (this.nearStation(p, MORGUE.desk)) {
      const reg = this.stationBody(p, MORGUE.desk);
      if (!reg) return 'Registry desk: lay a body on it to write its name tag';
      return !reg.tag ? 'E: write their toe tag (check the note!)' : `Toe tag: ${reg.tag} · E: pick them up · hold F: write it again`;
    }
    if (this.nearStation(p, MORGUE.dress)) {
      const dr = this.stationBody(p, MORGUE.dress);
      if (!dr) return 'Dressing table: lay a body on it to dress them';
      return dr.outfit === 'shroud' ? `E: choose an outfit for ${dr.name}` : 'Dressed! Hold F to change · carry them to the coffin';
    }
    return '';
  }
  // The delivery note of the body this player is dealing with, for the HUD card.
  cardFor(p) {
    const card = (o, more) => ({ name: o.name, suit: outfitLabel(o.suit), tag: o.tag, outfit: outfitLabel(o.outfit), tagOk: o.tag === o.name, suitOk: o.outfit === o.suit,
      rite: riteLabel(o.rite), blessed: o.blessed ? riteLabel(o.blessed) : '', riteOk: !!o.blessed && o.blessed === o.rite, cand: candleLabel(o.cand), ...more });
    if (p.grab && p.grab.ent.kind === 'corpse' && !p.grab.ent.z) return card(p.grab.ent, { stage: 'held' });
    if (p.grab && p.grab.ent.kind === 'note') { // reading a note: what it asks for, and how its body is doing if it is still around
      const n = p.grab.ent, b = this.byId(n.of);
      return card(b && b.kind === 'corpse' ? b : { ...n, outfit: 'shroud' }, { stage: 'note' });
    }
    const f = this.feet(p);
    let best = null, bd = 2.2;
    for (const e of this.ents) {
      if (e.kind === 'corpse' && !e.z) {
        const d = e.bodies[0].position.distanceTo(f);
        if (d < bd) { bd = d; best = card(e, { stage: this.ents.some((c) => c.kind === 'coffin' && this.coffinContents(c) === e) ? 'coffin' : 'loose' }); }
      } else if (e.kind === 'coffin' && e.passenger && e.passenger.item == null) {
        const d = e.body.position.distanceTo(f);
        if (d < bd) { bd = d; best = card(e.passenger, { stage: e.lid === 2 ? 'nailed' : 'closed' }); }
      }
    }
    return best;
  }

  // ---------- day and night ----------
  light() {
    const ss = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
    return this.phase === 'day' ? 1 - ss(this.dayLen - TWILIGHT, this.dayLen, this.phaseT) : ss(this.nightLen - TWILIGHT, this.nightLen, this.phaseT);
  }
  updatePhase(h) {
    if (this.lost) return; // the end: the clock stops, the screen says so
    this.phaseT += h;
    if (this.phase === 'day' && this.phaseT >= this.dayLen - TUNING.sunsetWarn && (!this.warned || this.time - this.outsideT >= TUNING.outsideWarnEvery)) this.sunsetWarning();
    if (this.phase === 'day' && this.phaseT >= this.dayLen) this.startNight();
    else if (this.phase === 'night' && this.phaseT >= this.nightLen) this.startDay();
    if (this.phase !== 'night') return;
    // the waves of normals (a spot too near a digger waits for them to move on)
    while (this.spawns.length && this.spawns[0].t <= this.time && this.ents.filter((e) => e.kind === 'zombie').length < MAX_ZOMBIES) {
      const at = this.zombieSpot();
      if (!at) break;
      const sp = this.spawns.shift(), e = this.spawnZombie(sp.look, at[0], at[1]);
      e.z.hp = TUNING.normalHp;
      e.z.spd = TUNING.normalSpeed * (0.9 + this.rand() * 0.2);
      e.z.helper = sp.helper;
    }
    // a grave with a mistake in it: its tenant digs itself out (normals scratching at it speed that up)
    for (const pl of this.plots) {
      if (!pl.rising) continue;
      const helpers = this.ents.filter((e) => e.kind === 'zombie' && e.z && e.z.digging && e.z.target && e.z.target.plot === pl).length;
      const rate = (h / (TUNING.digOut * (pl.nailed ? TUNING.nailedDigOut : 1))) * (1 + TUNING.digHelp * helpers);
      pl.rising.k += rate;
      if (Math.floor(pl.rising.k * 6) !== Math.floor((pl.rising.k - rate) * 6)) this.emit('sfx', { name: 'dig', pos: [pl.x, 0, pl.z] });
      if (pl.rising.k >= 1) this.unbury(pl);
    }
    for (const e of this.ents) if (e.kind === 'corpse' && e.riseAt && e.riseAt <= this.time && !e.z) { e.riseAt = 0; this.riseCorpse(e); }
  }
  // A minute before sunset: the sky reddens (the view reads `warn`), the timer blinks, and anything left outside the
  // fence is called out (a body out there at sunset rises outside and walks to town).
  sunsetWarning() {
    if (!this.warned) {
      this.warned = true;
      this.emit('toast', { text: 'One minute to sunset!', pos: [0, 3.5, 4], big: true });
      this.emit('sfx', { name: 'night' });
    }
    this.outsideT = this.time;
    const outside = (q) => Math.abs(q.x) > FENCE || Math.abs(q.z) > FENCE;
    const aboard = new Set(this.cargoInBed());
    const out = this.ents.find((e) => (e.kind === 'corpse' && !aboard.has(e) && outside(e.bodies[0].position)) || (e.kind === 'coffin' && e.passenger && e.passenger.item == null && outside(e.body.position)));
    if (out) {
      const q = this.bodiesOf(out)[0].position;
      this.emit('toast', { text: 'Body outside the fence!', pos: [q.x, 2.2, q.z], big: true });
    }
  }
  startNight() {
    this.phase = 'night';
    this.phaseT = 0;
    this.nightN++;
    this.nightLen = this.fixedNight || TUNING.nightLen(this.dayN);
    this.emit('toast', { text: 'Night falls. They are coming!', pos: [0, 3.5, 4], big: true });
    this.emit('sfx', { name: 'night' });
    const t = this.truck;
    if (t.state === 'wait' || t.state === 'arrive') { // the driver does not work nights: what is still aboard is dumped by the hatch
      t.state = 'leave'; t.t = this.time;
      this.dumpCargo();
    }
    // the specials: every body not in a filled grave gets up where it lies (a body in a closed coffin climbs out) ...
    for (const c of this.ents.filter((e) => e.kind === 'coffin' && e.passenger && e.passenger.item == null)) this.openCoffin(c);
    for (const e of this.ents) if (e.kind === 'corpse' && !e.z) e.riseAt = this.time + 0.4 + this.rand() * 2;
    // an unfinished burial never sent its ghost off: it leaves now, sad, out of the body
    for (const e of this.ents) if (e.kind === 'corpse' && !e.z && !e.ghostGone) {
      e.ghostGone = true;
      const q = e.bodies[0].position;
      this.emit('ghost', { pos: [q.x, q.y + 0.2, q.z], happy: false });
      this.emit('sfx', { name: 'ghostSad', pos: [q.x, 1, q.z] });
    }
    // ... and the graves with a mistake in them (no happy ghost left them) start to stir
    for (const pl of this.plots) if (pl.buried && pl.item == null && !pl.happy) {
      if (!pl.ghostGone) { // no candles were lit: the ghost goes now, sad
        pl.ghostGone = true;
        this.emit('ghost', { pos: [pl.x, 0.2, pl.z], happy: false });
        this.emit('sfx', { name: 'ghostSad', pos: [pl.x, 1, pl.z] });
      }
      pl.rising = { k: 0 };
      this.emit('toast', { text: `Something stirs in ${pl.name}'s grave...`, pos: [pl.x, 1.6, pl.z] });
    }
    // the normals: in equal waves from the old headstones; some go to help a stirring grave first
    const n = TUNING.normals(this.dayN, this.crewSize()), W = TUNING.waves;
    this.spawns = [];
    for (let w = 0; w < W; w++) {
      const k = Math.round(((w + 1) * n) / W) - Math.round((w * n) / W);
      for (let j = 0; j < k; j++) this.spawns.push({ look: NORMAL_LOOKS[Math.floor(this.rand() * NORMAL_LOOKS.length)], t: this.time + 2 + w * TUNING.waveGap + j * 0.5, helper: this.rand() < TUNING.helperShare });
    }
  }
  startDay() {
    this.phase = 'day';
    this.phaseT = 0;
    this.dayN++;
    this.dayLen = this.fixedDay || TUNING.dayLen(this.dayN);
    this.warned = false;
    this.spawns = [];
    this.emit('toast', { text: `Morning! Day ${this.dayN}`, pos: [0, 3.5, 4], big: true });
    this.emit('sfx', { name: 'rooster' });
    const left = this.outstanding() - (this.truck.pending || 0);
    if (left > 0) this.emit('toast', { text: `${left} bod${left > 1 ? 'ies' : 'y'} still to lay to rest from yesterday`, pos: [0, 2.4, 4] });
    this.today = 0;
    this.allDone = false;
    // the morning hearse: today's load (day + players - 1) and whatever could not be delivered yesterday, plus supplies
    const t = this.truck;
    t.pending = (t.pending || 0) + TUNING.bodies(this.dayN, this.crewSize());
    t.supplies = true;
    this.noDelivery = false;
    if (t.state === 'away') t.t = this.time - 12; // it sets off at once
    { // what the night broke
      const worn = this.gates.filter((g) => g.hp < TUNING.gateHp).map((g) => `${g.x < 0 ? 'west' : 'east'} gate ${Math.round(g.hp)}/${TUNING.gateHp}`);
      const traps = this.traps.filter((tr) => tr.dur <= 0).length;
      const list = [...worn, traps && `${traps} trap${traps > 1 ? 's' : ''} broken`].filter(Boolean);
      if (list.length) this.emit('toast', { text: `Last night: ${list.join(', ')}. Time for repairs.`, pos: [0, 2.8, 4] });
    }
    for (const pl of this.plots) pl.rising = null;
    for (const e of [...this.ents]) {
      e.riseAt = 0;
      if (!e.z) continue;
      if (e.kind === 'zombie') this.poof(e); // normals crumble in the sun
      else this.layDown(e);                  // specials drop where they stand, a body again with its note
    }
    // more bodies than free plots: the next row is marked, further from the morgue
    const free = () => this.plots.filter((pl) => pl.active && !pl.buried).length;
    while (free() < this.outstanding() && this.markRow());
  }
  // At nightfall the hearse drives off and the bodies nobody took in are dumped on the verge by the hatch, where they
  // get up with the rest (leaving them aboard is no way to dodge the night). Odd deliveries go back with the driver.
  dumpCargo() {
    const hx = (MORGUE.hatch[0] + MORGUE.hatch[1]) / 2;
    let i = 0;
    for (const e of this.cargoInBed()) {
      if (e.kind !== 'corpse') { this.removeEnt(e); continue; }
      const x = hx - 1.5 + (i % 3) * 1.5, z = MORGUE.z1 + 0.9 + Math.floor(i / 3) * 0.9;
      const m = new THREE.Matrix4().makeTranslation(x, 0.4, z).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
      const xf = rigPose(corpseRig(e.seed), m, REST_ROTS, new Float32Array(NCREW * 7));
      e.bodies.forEach((b, k) => { this.bodyFromXf(b, xf, k * 7); b.velocity.setZero(); b.angularVelocity.setZero(); b.collisionFilterMask |= G_TRUCK; b.wakeUp(); });
      e.greeted = true;
      if (!this.notesOf(e).length) this.spawnNote(e, x + 0.6, 0.01, z - 0.5, 0.2);
      i++;
    }
    if (i) this.emit('toast', { text: `The driver dumped ${i} bod${i > 1 ? 'ies' : 'y'} by the hatch!`, pos: [hx, 2.5, MORGUE.z1 + 1.5], big: true });
  }
  // mark the next row of five plots (false: there is none left)
  markRow() {
    const next = this.plots.find((pl) => !pl.active);
    if (!next) return false;
    for (const pl of this.plots) if (pl.row === next.row) pl.active = true;
    this.emit('toast', { text: 'A new row of graves is marked out', pos: [0, 2.2, PLOT_ROWS[next.row]], big: true });
    return true;
  }
  // Where the next normal comes up: by one of the old headstones (ZOMBIE_SPAWNS: inside the fence, never in the
  // morgue), and never within TUNING.noSpawnNear of a digger. Null: every spot is too close to someone right now.
  zombieSpot() {
    const feet = this.ents.filter((e) => e.kind === 'digger').map((d) => this.feet(d));
    for (let i = 0; i < 30; i++) {
      const sp = ZOMBIE_SPAWNS[Math.floor(this.rand() * ZOMBIE_SPAWNS.length)];
      if (feet.some((f) => Math.hypot(f.x - sp.x, f.z - sp.z) < TUNING.noSpawnNear)) continue;
      return [sp.x + (this.rand() - 0.5) * 0.4, sp.z + (this.rand() - 0.5) * 0.4];
    }
    return null;
  }
  // A closed coffin at sunset: the lid comes off and the body inside climbs out (it is not buried, so it is a special).
  openCoffin(c) {
    const who = c.passenger, q = c.body.position;
    const m = new THREE.Matrix4().makeTranslation(q.x, q.y + 0.25, q.z).multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2)).multiply(new THREE.Matrix4().makeRotationX(-Math.PI / 2));
    c.passenger = null;
    c.lid = 0;
    const b = c.body;
    if (b.shapes.length > 5) b.removeShape(b.shapes[b.shapes.length - 1]); // the lid closeLid added
    b.mass = 25; b.updateMassProperties(); b.aabbNeedsUpdate = true; b.wakeUp();
    const e = this.spawnCorpse(m, REST_ROTS, who.seed);
    e.outfit = who.outfit; e.tag = who.tag; e.blessed = who.blessed || null; e.greeted = true;
    for (const n of this.ents) if (n.kind === 'note' && n.of === who.id) n.of = e.id; // their note is theirs again
    this.version++;
    this.emit('sfx', { name: 'thud', pos: [q.x, q.y, q.z] });
    return e;
  }

  // ---------- zombies ----------
  // Anything on its feet at night has a walker in `e.z`: a simple capsule that is steered around, plus a pose.
  // Visitors are entities of kind 'zombie' (six parts, drawn by the crew shader). A delivered body that gets up stays
  // a 'corpse' entity: its ragdoll bodies turn into ghosts that follow the pose, and turn back into a ragdoll when hit.
  makeWalker(x, y, z, def) {
    const dog = def.type === ZTYPE.dog;
    const body = new CANNON.Body({ mass: dog ? 25 : 60, fixedRotation: true, material: this.mPlayer, collisionFilterGroup: G_ZOMBIE, collisionFilterMask: ALL, allowSleep: false });
    body.addShape(new CANNON.Sphere(dog ? 0.26 : 0.3), new CANNON.Vec3(0, dog ? 0.26 : 0.3, 0));
    if (!dog) body.addShape(new CANNON.Sphere(0.28), new CANNON.Vec3(0, 0.95, 0));
    body.position.set(x, y, z);
    this.world.addBody(body);
    return { body, def, yaw: this.rand() * Math.PI * 2, phase: 0, speed: 0, hp: def.hp, mode: 'rise', t: this.time, think: 0, target: null, cool: 0, hit: false, digT: 0, slow: 0, hop: 0 };
  }
  spawnZombie(look, x, z) {
    const e = this.addEnt({ kind: 'zombie', look, seed: this.seedCounter++, rag: null });
    e.z = this.makeWalker(x, 0.05, z, ZOMBIES[look]);
    this.emit('sfx', { name: ZOMBIES[look].type === ZTYPE.dog ? 'bark' : 'groan', pos: [x, 0.5, z] });
    this.emit('puff', { pos: [x, 0.25, z], kind: 2 }); // dirt flies where it breaks the ground
    return e;
  }
  ghost(e, on) {
    for (const b of e.bodies) {
      b.type = on ? CANNON.Body.KINEMATIC : CANNON.Body.DYNAMIC;
      b.collisionFilterGroup = on ? 0 : G_PROP;
      b.collisionFilterMask = on ? 0 : ALL;
      b.velocity.setZero(); b.angularVelocity.setZero();
      b.wakeUp();
    }
  }
  riseCorpse(e) {
    if (e.z || e.rested === this.nightN) return;
    this.releaseGrabsOn(new Set(e.bodies));
    const q = e.bodies[0].position;
    this.ghost(e, true);
    e.z = this.makeWalker(q.x, Math.max(q.y - 0.12, -PLOT_MAX_DEPTH - 0.1), q.z, RISEN);
    this.emit('sfx', { name: 'groan', pos: [q.x, 0.5, q.z] });
    this.emit('toast', { text: `${e.name} is up!`, pos: [q.x, 1.8, q.z] });
  }
  walkerRoot(e) {
    const z = e.z, b = z.body.position;
    // visitors climb out of the ground; a body that was lying there just stands up
    const k = z.mode === 'rise' && e.kind === 'zombie' ? 1 - Math.min(1, (this.time - z.t) / RISE_TIME) : 0;
    const depth = k * k * (z.def.type === ZTYPE.dog ? 0.9 : 2.1);
    return this._root.makeRotationY(z.yaw).setPosition(b.x, b.y - depth, b.z);
  }
  attackOf(z) {
    if (z.mode !== 'attack') return 0;
    return Math.min(1, (this.time - z.t) / (z.def.atk || (z.def.type === ZTYPE.dog ? 0.4 : z.def.type === ZTYPE.dragger ? 0.95 : 0.75)));
  }
  zombieXf(e, out) {
    const z = e.z, s = this._pose;
    s.speed = z.speed; s.phase = z.phase; s.t = this.time + e.id; s.attack = this.attackOf(z); s.dig = z.digging ? 1 : 0; s.dizzy = z.stunT > this.time ? 1 : 0;
    return zombiePose(zombieRig(e.look), this.walkerRoot(e), s, out);
  }
  // a risen body walks like any zombie; the pose is written straight into its ghost bodies
  poseRisen(e) {
    const z = e.z, s = this._pose;
    s.speed = z.speed; s.phase = z.phase; s.t = this.time + e.id; s.attack = this.attackOf(z); s.dig = z.digging ? 1 : 0; s.dizzy = z.stunT > this.time ? 1 : 0;
    const xf = zombiePose(corpseRig(e.seed), this.walkerRoot(e), s, e.xf);
    e.bodies.forEach((b, i) => this.bodyFromXf(b, xf, i * 7));
  }
  // What a zombie is after: the nearest gate (break it and they are off to town). A digger who comes within
  // TUNING.aggro is attacked, and let go past TUNING.giveUp. A helper first scratches at a stirring grave. Anything
  // outside the fence just walks off to town.
  pickTarget(e) {
    const z = e.z, q = z.body.position, dog = z.def.type === ZTYPE.dog;
    const aggro = dog ? 6 : TUNING.aggro, keep = TUNING.giveUp, foe = z.target && z.target.p;
    let near = null, nd = Infinity;
    for (const d of this.ents) {
      if (d.kind !== 'digger' || d.rag) continue;
      const dist = Math.hypot(d.body.position.x - q.x, d.body.position.z - q.z);
      if (dist < (d === foe ? keep : aggro) && dist < nd) { nd = dist; near = d; }
    }
    if (near) return { p: near };
    if (Math.abs(q.x) > FENCE + 0.4 || Math.abs(q.z) > FENCE + 0.4) return { town: 1 };
    if (z.helper) {
      let plot = null, pd = Infinity;
      for (const pl of this.plots) if (pl.rising) { const d = Math.hypot(pl.x - q.x, pl.z - q.z); if (d < pd) { pd = d; plot = pl; } }
      if (plot) return { plot };
    }
    let gate = 0, gd = Infinity;
    this.gates.forEach((g, i) => { const d = Math.hypot(g.x - q.x, g.z - q.z); if (d < gd) { gd = d; gate = i; } });
    return { gate };
  }
  updateWalker(e, h) {
    const z = e.z, b = z.body, def = z.def, dog = def.type === ZTYPE.dog;
    if (z.mode === 'down') {
      const lying = this.time - z.t, held = this.holders(e);
      if (z.hp > 0) { if (lying > (held ? 6 : TUNING.knockDown)) this.standWalker(e); }
      // beaten: a normal turns to dust, a special lies down as a body again (rebury it)
      else if (e.kind === 'zombie') { if (lying > TUNING.crumble) this.poof(e); }
      else if (lying > 1 && !held) this.layDown(e);
      return;
    }
    if (e.kind === 'corpse') this.poseRisen(e);
    if (z.mode === 'rise') {
      b.velocity.x = b.velocity.z = 0;
      if (this.time - z.t > (e.kind === 'zombie' ? RISE_TIME : 1)) z.mode = 'walk';
      return;
    }
    if (z.stunT > this.time) { // seeing stars: stands swaying, does nothing
      b.velocity.x = b.velocity.z = 0;
      z.speed = 0; z.digging = false;
      if (z.mode === 'attack') z.mode = 'walk';
      return;
    }
    if (this.time > z.think) { z.think = this.time + 0.4 + this.rand() * 0.3; z.target = this.pickTarget(e); }
    if (z.lane === undefined) z.lane = (this.rand() - 0.5) * 2 * (GATE_HALF - 0.6); // where along the gate it pushes
    const tg = z.target, q = b.position;
    let tx = 0, tz = 0, stop = 0.5, atGate = -1;
    if (tg && tg.p) {
      if (tg.p.rag || !this.ents.includes(tg.p)) { z.target = null; z.think = 0; }
      else { tx = tg.p.body.position.x; tz = tg.p.body.position.z; stop = def.reach * 0.75; }
    } else if (tg && tg.plot) {
      if (!tg.plot.rising) { z.target = null; z.think = 0; }
      else { tx = tg.plot.x + (z.lane > 0 ? 1 : -1) * (PLOT_HALF.x + 0.5); tz = tg.plot.z + z.lane * 0.5; stop = 0.3; }
    } else if (tg && tg.town) { // off down the road, away from the yard
      if (Math.abs(q.x) > Math.abs(q.z)) { tx = Math.sign(q.x) * (FENCE + 20); tz = q.z; } else { tx = q.x; tz = Math.sign(q.z) * (FENCE + 20); }
    } else if (tg && tg.gate !== undefined) {
      const g = this.gates[tg.gate], side = Math.sign(g.x);
      if (g.hp <= 0 || g.open) { tx = g.x + side * 20; tz = g.z; } // through it and away
      else { tx = g.x - side * 0.75; tz = g.z + z.lane; stop = 0.25; atGate = tg.gate; }
    }
    // indoors (a special that got up on a table or out of a coffin): out through the south door first, along the walkway
    // between the north tables and the south wall's furniture, then on to whatever it was after
    if (!(tg && tg.p) && insideMorgue(q.x, q.z, -0.3)) {
      const dx = (MORGUE.door[0] + MORGUE.door[1]) / 2, lane = 10.0;
      if (Math.abs(q.x - dx) > 0.5) { if (Math.abs(q.z - lane) > 0.35) { tx = q.x; tz = lane; } else { tx = dx; tz = lane; } }
      else { tx = dx; tz = MORGUE.z0 - 1.8; }
      stop = 0.1; atGate = -1;
    }
    // out in town: lost
    if (Math.abs(q.x) > FENCE + 6 || Math.abs(q.z) > FENCE + 6) { this.lose(e.kind === 'corpse' ? 'walked' : 'gate'); this.poof(e); return; }
    const dx = tx - q.x, dz = tz - q.z, dist = Math.hypot(dx, dz);
    let dy = Math.atan2(dx, dz) - z.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    const turn = (dog ? 7 : 3.5) * h;
    z.yaw += Math.max(-turn, Math.min(turn, dy));

    if (z.mode === 'attack') {
      const a = this.attackOf(z);
      if (!z.hit && a >= 0.6) {
        z.hit = true;
        const p = tg && tg.p;
        if (z.bashGate != null) { // a blow on the gate
          this.damageGate(z.bashGate, def.special ? TUNING.specialGateDmg : TUNING.normalGateDmg);
        } else if (p && !p.rag && dist < def.reach + 0.6) {
          const [k, up] = def.push || (dog ? [2.5, 2] : def.type === ZTYPE.dragger ? [8, 5.5] : [3.8, 3.2]), n = Math.max(dist, 0.01);
          this.toRagdoll(p, new CANNON.Vec3((dx / n) * k, up, (dz / n) * k));
          p.autoUpT = this.time + TUNING.playerGetUp; // back on their feet in a couple of seconds
          if (this.rand() < BITE_INFECT) this.infect(p);
          this.emit('sfx', { name: dog ? 'bark' : 'bonk', pos: [tx, 1, tz] });
          this.emit('toast', { text: dog ? 'Chomp!' : k > 6 ? 'WHAM!' : 'Oof!', pos: [tx, 1.9, tz] });
        }
      }
      if (a >= 1) { z.mode = 'walk'; if (z.bashGate == null) z.cool = this.time + (def.cool || (dog ? 3 : 2)); z.bashGate = null; }
    // nobody gets hit again the moment they are back on their feet
    } else if (tg && tg.p && dist < def.reach && this.time > z.cool && Math.abs(dy) < 0.6 && this.time - tg.p.upT > 1.5) {
      z.mode = 'attack'; z.t = this.time; z.hit = false; z.bashGate = null;
    } else if (atGate >= 0 && dist < 0.9 && this.time > (z.bashT || 0)) { // at the gate: a blow every TUNING.gateHitEvery
      z.mode = 'attack'; z.t = this.time; z.hit = false; z.bashGate = atGate; z.bashT = this.time + TUNING.gateHitEvery;
    }
    z.digging = !!(tg && tg.plot && dist < 0.8) && z.mode === 'walk'; // a helper scratching at a stirring grave
    if (z.digging && Math.floor(this.time / 0.6) !== Math.floor((this.time - h) / 0.6)) this.emit('sfx', { name: 'dig', pos: [tx, 0, tz] });
    if (this.walkerHazards(e, h)) return; // a trap under its feet knocks it over

    let sp = dist > stop ? z.spd || def.speed : 0;
    if (z.mode === 'attack') sp = dog ? def.speed * 0.7 : 0;
    sp *= Math.max(0, Math.cos(dy));
    const k = Math.min(1, h * 8);
    b.velocity.x += (Math.sin(z.yaw) * sp - b.velocity.x) * k;
    b.velocity.z += (Math.cos(z.yaw) * sp - b.velocity.z) * k;
    z.speed = Math.hypot(b.velocity.x, b.velocity.z);
    z.phase += z.speed * h * (dog ? 5 : 3.2);
    // stuck against something, or down a hole: hop
    z.slow = sp > 0.5 && z.speed < 0.3 ? z.slow + h : 0;
    if ((z.slow > 0.7 || q.y < -0.3) && this.time > z.hop) { z.hop = this.time + 1; z.slow = 0; b.velocity.y = 5.8; b.velocity.x += Math.cos(z.yaw) * 1.5; b.velocity.z -= Math.sin(z.yaw) * 1.5; }
  }
  // The face a digger pulls (shown by the crew shader, see crewMood in chars/material.js): 3 angry while swinging the
  // shovel (and a moment after), 2 straining under a heavy load alone (a coffin, a crocodile), 1 focused while carrying
  // or working (digging, nailing, a station's choice, the blessing), 0 calm otherwise.
  moodOf(p) {
    if (p.rag) return 0;
    if (this.time - p.swingT < SWING_TIME + 0.5) return 3;
    if (p.grab) {
      if (p.grab.coffin) return this.holders(p.grab.ent) > 1 ? 1 : 2;
      if (p.grab.ent.kind === 'item' && ODDITIES[p.grab.ent.look].h[0] > 0.5) return 2;
      return 1;
    }
    if (p.digging || p.craft || p.choose || p.naming || p.chant || p.charm >= 0 || p.candle != null) return 1;
    return 0;
  }
  // A bite may infect (BITE_INFECT). Only the one bitten is told (their own HUD: the state carries `inf`, the screen
  // shows it only for yourself); what the infection does next is to come (stages each night, serum, turning: see
  // docs/concept-grave-quota.md).
  infect(p) { if (!p.infected) p.infected = { t: this.time, night: this.nightN }; }
  // knocked off its feet: back to a ragdoll, flying
  knock(e, vx, vy, vz) {
    const z = e.z;
    if (!z || z.mode === 'down') return false;
    if (z.def.split && e.kind === 'zombie') { // two in one coat: the blow knocks them apart, each still good for one more
      const q = z.body.position, x = q.x, y = q.y, zz = q.z;
      this.emit('puff', { pos: [x, y + 0.8, zz], kind: 0 });
      this.removeEnt(e);
      z.def.split.forEach((look, i) => {
        const s = i ? 1 : -1, n = this.spawnZombie(look, x + s * 0.3, zz);
        n.z.mode = 'walk'; n.z.body.position.y = y; n.z.yaw = z.yaw;
        this.knock(n, vx * 0.6 + s * vz * 0.4, vy, vz * 0.6 - s * vx * 0.4);
      });
      return true;
    }
    z.hp--;
    const fly = z.def.fly || 1;
    if (e.kind === 'zombie') {
      const xf = this.zombieXf(e, new Float32Array(NCREW * 7));
      e.rag = this.makeCrewRagdoll(zombieRig(e.look), xf, z.def.mass || (z.def.type === ZTYPE.dog ? 14 : 38));
      for (const b of e.rag.bodies) b.ent = e;
    } else this.ghost(e, false);
    const bodies = this.bodiesOf(e);
    for (const b of bodies) b.velocity.set(vx * fly, vy * fly, vz * fly);
    bodies[0].angularVelocity.set((this.rand() - 0.5) * 9, (this.rand() - 0.5) * 5, (this.rand() - 0.5) * 9);
    this.world.removeBody(z.body);
    z.mode = 'down'; z.t = this.time; z.speed = 0;
    return true;
  }
  standWalker(e) {
    const z = e.z, bodies = this.bodiesOf(e), q = bodies[0].position;
    this.releaseGrabsOn(new Set(bodies));
    z.body.position.set(q.x, Math.max(q.y - 0.12, -PLOT_MAX_DEPTH - 0.1), q.z);
    z.body.velocity.setZero();
    if (e.kind === 'zombie') {
      for (const c of e.rag.constraints) this.world.removeConstraint(c);
      for (const b of bodies) this.world.removeBody(b);
      e.rag = null;
    } else this.ghost(e, true);
    this.world.addBody(z.body);
    z.mode = 'walk'; z.think = 0; z.cool = this.time + 0.8;
  }
  // a risen body goes back to being an ordinary one (it will not get up again tonight)
  layDown(e) {
    const z = e.z;
    if (z.mode !== 'down') { this.ghost(e, false); this.world.removeBody(z.body); }
    e.z = null;
    e.rested = this.nightN;
  }
  poof(e) {
    const q = e.rag ? e.rag.bodies[0].position : e.z.body.position;
    this.emit('sfx', { name: 'poof', pos: [q.x, 0.5, q.z] });
    this.emit('puff', { pos: [q.x, 0.7, q.z], kind: 0 });
    this.removeEnt(e);
  }
  // A grave with a mistake in it gives its tenant back as they were buried; the hole stays dug, ready to be used again.
  unbury(plot) {
    plot.buried = false;
    plot.rising = null; plot.happy = false;
    this.score = Math.max(0, this.score - 1);
    const m = new THREE.Matrix4().makeTranslation(plot.x, 0.35, plot.z + PLOT_HALF.z + 0.7).multiply(new THREE.Matrix4().makeRotationX(Math.PI / 2));
    const e = this.spawnCorpse(m, REST_ROTS, plot.seed);
    if (plot.who) { e.outfit = plot.who.outfit; e.tag = plot.who.tag; e.blessed = plot.who.blessed || null; plot.who = null; } // dug up as they were buried
    this.buried = Math.max(0, this.buried - 1);
    plot.unrest = 0; plot.baseUnrest = 0; plot.candles = null;
    plot.nailed = false;
    this.setDepth(plot, PLOT_MAX_DEPTH);
    e.greeted = true;
    e.ghostGone = true;
    this.spawnNote(e, plot.x + PLOT_HALF.x + 0.5, 0.01, plot.z, 0.3); // a fresh copy of their note: they need burying again
    this.emit('toast', { text: `${plot.name} is back!`, pos: [plot.x, 2, plot.z], big: true });
    this.emit('puff', { pos: [plot.x, 0.3, plot.z], kind: 2 });
    this.riseCorpse(e);
  }

  // ---------- the shovel ----------
  swinging(p) { return this.time - p.swingT < SWING_TIME; }
  hammering(p) { return p.digging && p.hammerT != null && this.time - p.hammerT < TUNING.hammerEvery; }
  // zombies on their feet within a shovel's reach in front of the digger
  whackable(p) {
    const f = this.fwd(p), b = p.body.position, out = [];
    for (const e of this.ents) {
      if (!e.z || e.z.mode === 'down') continue;
      if (e.kind === 'zombie' && e.z.mode === 'rise' && this.time - e.z.t < RISE_TIME * 0.6) continue; // still mostly underground
      const q = e.z.body.position, dx = q.x - b.x, dz = q.z - b.z, d = Math.hypot(dx, dz);
      if (d < SHOVEL_REACH && Math.abs(q.y - b.y) < 1.6 && (d < 0.6 || (dx * f.x + dz * f.z) / d > 0.3)) out.push(e);
    }
    return out;
  }
  // a zombie closing in from the front: the click should be a swing, not a grab at whatever lies nearby
  threatened(p) {
    const f = this.fwd(p), b = p.body.position;
    return this.ents.some((e) => {
      if (!e.z || e.z.mode !== 'walk' && e.z.mode !== 'attack') return false;
      const q = e.z.body.position, dx = q.x - b.x, dz = q.z - b.z, d = Math.hypot(dx, dz);
      return d < 4.5 && (dx * f.x + dz * f.z) / (d + 1e-6) > 0.5;
    });
  }
  whack(p) {
    if (this.time - p.swingT < SWING_TIME + 0.12) return;
    p.swingT = this.time;
    p.swingHit = false;
    this.emit('sfx', { name: 'swish', pos: [p.body.position.x, 1.2, p.body.position.z] });
  }
  landWhack(p) {
    p.swingHit = true;
    const f = this.fwd(p), hit = this.whackable(p);
    for (const e of hit) {
      const q = e.z.body.position;
      const kb = TUNING.knockBack * 1.2;
      this.knock(e, f.x * kb + (this.rand() - 0.5) * 0.4, 2.2 + this.rand() * 0.3, f.z * kb + (this.rand() - 0.5) * 0.4);
      this.emit('toast', { text: this.rand() < 0.5 ? 'BONK!' : 'THWACK!', pos: [q.x, 1.8, q.z] });
      this.emit('puff', { pos: [q.x, q.y + 1.0, q.z], kind: 1 });
    }
    // a crocodile in reach is knocked out cold for a while: stars, a dizzy face, no tail, no wriggling (then carry it)
    const b = p.body.position;
    for (const e of this.ents) {
      if (e.kind !== 'item' || !e.croc || this.holders(e)) continue;
      const q = e.body.position, dx = q.x - b.x, dz = q.z - b.z, d = Math.hypot(dx, dz);
      if (d < SHOVEL_REACH + 0.5 && (d < 0.8 || (dx * f.x + dz * f.z) / d > 0.2)) { this.stunCroc(e); hit.push(e); }
    }
    // anyone else in the swing goes flying too (friends included: mind where you swing)
    for (const o of this.ents) {
      if (o.kind !== 'digger' || o === p || o.rag) continue;
      const q = o.body.position, dx = q.x - b.x, dz = q.z - b.z, d = Math.hypot(dx, dz);
      if (d > SHOVEL_REACH || Math.abs(q.y - b.y) > 1.6 || (d > 0.6 && (dx * f.x + dz * f.z) / d < 0.3)) continue;
      this.toRagdoll(o, new CANNON.Vec3(f.x * 3.2, 3, f.z * 3.2));
      o.autoUpT = this.time + TUNING.playerGetUp;
      this.emit('toast', { text: 'WHACK! Watch that shovel', pos: [q.x, 1.9, q.z] });
      hit.push(o);
    }
    if (hit.length) this.emit('sfx', { name: 'bonk', pos: [b.x, 1.2, b.z] });
  }
  stunCroc(e, secs = CROC_STUN) {
    e.croc.stunT = this.time + secs;
    const q = e.body.position;
    this.emit('toast', { text: 'Out cold! Quick, carry it', pos: [q.x, 1.2, q.z] });
    this.emit('puff', { pos: [q.x, q.y + 0.4, q.z], kind: 1 });
  }
  stunned(e) { return e.z ? e.z.stunT > this.time : e.croc ? e.croc.stunT > this.time : false; }
  // A thrown thing that hits someone: a digger (anyone but the thrower, just after the throw) is knocked off their feet;
  // a zombie or a crocodile is stunned for a few seconds (stars) but not hurt. One hit per throw.
  checkThrown() {
    for (const e of this.ents) {
      const th = e.thrown;
      if (!th) continue;
      if (this.time > th.until || this.holders(e)) { e.thrown = null; continue; }
      const bs = this.bodiesOf(e);
      if (!bs.length) { e.thrown = null; continue; }
      const c = bs[0].position, v = bs[0].velocity, speed = v.length();
      if (e.kind === 'corpse' && this.throwCatch(e, th, c)) { e.thrown = null; continue; }
      if (speed < 2.5) continue;
      for (const o of this.ents) {
        if (o === e) continue;
        let q = null, r = 0;
        if (o.kind === 'digger' && !o.rag && !(o === th.by && this.time - th.t < 0.5)) { q = o.body.position; r = 0.55; }
        else if (o.z && o.z.mode !== 'down') { q = o.z.body.position; r = 0.55; }
        else if (o.kind === 'item' && o.croc) { q = o.body.position; r = 0.6; }
        if (!q || Math.abs(c.x - q.x) > 1.5 || Math.abs(c.z - q.z) > 1.5) continue;
        if (Math.hypot(c.x - q.x, c.z - q.z) > r + 0.25 || c.y < q.y - 0.3 || c.y > q.y + 2.0) continue;
        const pos = [q.x, 1.8, q.z];
        if (o.kind === 'digger') { this.toRagdoll(o, new CANNON.Vec3(v.x * 0.5, 2.5, v.z * 0.5)); this.emit('toast', { text: 'BONK! Down you go', pos }); }
        else if (o.z) { o.z.stunT = this.time + ZOMBIE_STUN; this.emit('toast', { text: 'Seeing stars!', pos }); }
        else this.stunCroc(o);
        this.emit('sfx', { name: 'bonk', pos });
        v.scale(0.3, v); // it drops off whoever it hit
        e.thrown = null;
        break;
      }
    }
  }

  // A thrown body: a friend with free hands it flies into catches it; a free station table it lands on lays it out.
  throwCatch(e, th, c) {
    for (const o of this.ents) {
      if (o.kind !== 'digger' || o.rag || o.grab || o === th.by) continue;
      const q = o.body.position;
      if (Math.hypot(c.x - q.x, c.z - q.z) > 0.95 || c.y < q.y + 0.2 || c.y > q.y + 2.1) continue;
      this.grab(o, { body: e.bodies[0], ent: e, pivot: new CANNON.Vec3() });
      this.emit('toast', { text: 'Caught!', pos: [q.x, 2, q.z] });
      return true;
    }
    if (this.time - th.t < 0.15) return false;
    if (c.y < 2 && this.coffinAssist(e, c)) { this.emit('toast', { text: 'Right in!', pos: [c.x, c.y + 1, c.z] }); return true; }
    for (const st of [MORGUE.table, MORGUE.desk, MORGUE.dress, MORGUE.chapel]) {
      if (Math.abs(c.x - st.x) > st.hx + 0.2 || Math.abs(c.z - st.z) > st.hz + 0.35 || c.y < st.top - 0.1 || c.y > st.top + 0.9) continue;
      if (this.bodiesOn(st).some((b) => b !== e)) continue;
      this.layOn(e, st);
      this.emit('sfx', { name: 'thud', pos: [st.x, st.top, st.z] });
      this.emit('toast', { text: 'Nice throw!', pos: [st.x, st.top + 1, st.z] });
      return true;
    }
    return false;
  }

  // ---------- main loop ----------
  update(dt) {
    this.acc = Math.min(this.acc + dt, STEP * 4);
    while (this.acc >= STEP) { this.step(STEP); this.acc -= STEP; }
    for (const e of this.ents) this.writeXf(e);
  }

  step(h) {
    this.time += h;
    this.updatePhase(h);
    this.updateGates(h);
    this.updateTruck(h);
    this.updateSlot();
    this.updateTraps();
    this.updateBelt();
    for (const e of [...this.ents]) if (e.z) this.updateWalker(e, h);
    for (const e of this.ents) if (e.kind === 'digger') this.updatePlayer(e, h);
    for (const e of this.ents) if (e.kind === 'digger' && e.grab) this.updateHand(e, h);
    this.driveHeld(h);
    this.checkThrown();
    this.updateWindows();
    for (const e of this.ents) if (e.kind === 'item' && e.croc) this.updateCroc(e, h);
    this.moveDiggers(h);
    this.world.step(h);
    this.afterStep(h);
  }

  updatePlayer(p, h) {
    const inp = p.input, last = p.last || (p.last = { g: inp.g, th: inp.th, fl: inp.fl, pk: inp.pk, us: inp.us, wk: inp.wk, qk: inp.qk });
    if (inp.us !== last.us) { last.us = inp.us; this.unstick(p); }
    if (inp.fl !== last.fl) {
      last.fl = inp.fl;
      if (!p.rag) { this.toRagdoll(p); this.emit('sfx', { name: 'flop', pos: [p.body.position.x, 1, p.body.position.z] }); }
      else if (this.time - p.ragT > 0.6) this.getUp(p);
    }
    if (p.rag) {
      last.g = inp.g; last.th = inp.th;
      // gentle auto get-up so nobody stays a pancake forever (unless a friend is carrying them); a zombie's blow
      // only floors you for a couple of seconds
      if ((this.time - p.ragT > 7 || (p.autoUpT && this.time > p.autoUpT)) && !this.holders(p)) { p.autoUpT = 0; this.getUp(p); }
      return;
    }
    const prevYaw = p.yaw;
    p.yaw = inp.yaw;
    let dy = p.yaw - prevYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    p.turn = Math.abs(dy) / h;

    const b = p.body;
    this._ray.reset();
    this.world.raycastClosest(new CANNON.Vec3(b.position.x, b.position.y + 0.3, b.position.z),
      new CANNON.Vec3(b.position.x, b.position.y - 0.12, b.position.z), { collisionFilterMask: G_GROUND | G_PROP | G_TRUCK, skipBackfaces: true }, this._ray);
    p.grounded = this._ray.hasHit || !!p.ccGround; // on something, or resting in a crease (see capsule.js)

    const f = this.fwd(p), r = new CANNON.Vec3(-f.z, 0, f.x);
    let mx = inp.mx, mz = inp.mz;
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    const mate = p.grab && p.grab.coffin ? this.holdersOf(p.grab.ent).find((o) => o !== p) : null;
    const soloCoffin = p.grab && p.grab.coffin && !mate;
    let speed = inp.run && !soloCoffin ? 6.2 : 3.6; // no sprinting with a coffin on your own
    if (p.grab) {
      if (p.grab.coffin) speed = mate ? TUNING.pairCoffinSpeed : speed * 0.5; // two on a coffin: nearly a run, no stamina
      else speed *= 0.85;
      // a load that lags behind (stuck, heavy) holds you back instead of stretching forever
      speed *= Math.max(0.15, 1 - Math.max(0, (p.grab.stretch || 0) - 0.3) * 1.2);
    }
    // F digs (and does the other work); the left button digs too while you stand at a plot to dig or fill
    p.digging = !!((inp.dig || (inp.lmb && this.digZone(p))) && !p.grab && p.grounded);
    if (p.digging) speed = 0;
    let tx = (f.x * mz + r.x * mx) * speed, tz = (f.z * mz + r.z * mx) * speed;
    if (soloCoffin) { // too heavy for one: the carrier staggers from side to side
      const t = this.time + p.id * 1.7, sway = (Math.sin(t * 2.3) * 0.75 + Math.sin(t * 3.7) * 0.4) * Math.min(1, Math.hypot(mx, mz));
      tx += r.x * sway; tz += r.z * sway;
    }
    if (mate) { // the coffin between two carriers keeps them a coffin apart: the one behind is towed, the one ahead held back
      const o = mate.body.position, dx = o.x - b.position.x, dz = o.z - b.position.z, d = Math.hypot(dx, dz) || 1;
      const pull = Math.max(-3, Math.min(3, (d - TRAIN) * 4));
      tx += (dx / d) * pull; tz += (dz / d) * pull;
    }
    const k = Math.min(1, h * (!p.grounded ? 3 : p.grab && p.grab.coffin ? 5 : 14));
    b.velocity.x += (tx - b.velocity.x) * k;
    b.velocity.z += (tz - b.velocity.z) * k;
    if (inp.jump && p.grounded && this.time - p.jumpT > 0.35) { b.velocity.y = 5.8; p.jumpT = this.time; }
    p.speed = Math.hypot(b.velocity.x, b.velocity.z);
    p.phase += p.speed * h * 2.6;

    // one button: let go of what you hold, whack a zombie in reach, do the morgue thing in front of you (use the tag
    // or outfit in hand, take a body in at the hatch, take a tag or an outfit), grab what is there, or swing at the air
    if (inp.g !== last.g) {
      last.g = inp.g;
      const wk = this.windowNear(p);
      if (wk && this.windows[wk].state === 'closed') this.ringBell(wk); // a shut window: E rings its bell (even with your hands full)
      else if (p.grab) this.drop(p, true);
      else if (p.candle != null) this.candleKey(p); // the candle choice is open: light them
      else if (!p.craft && this.atBench(p) && !this.whackable(p).length) this.openBench(p); // the workbench: build a coffin
      else if (this.whackable(p).length || this.threatened(p)) this.whack(p);
      else if (!this.morgueKey(p)) { if (this.findGrab(p)) this.grab(p); else if (!this.candleKey(p) && inp.tc) this.whack(p); } // on a touch screen GRAB swings too
    }
    // the mouse's left button only swings the shovel (picking up and putting down is E's: no more grabbing by mistake)
    if (inp.wk !== last.wk) { last.wk = inp.wk; if (!p.grab && !p.choose && !p.naming && p.candle == null && p.charm < 0 && !this.digZone(p)) this.whack(p); }
    if (!p.swingHit && this.time - p.swingT >= SWING_TIME * 0.35) this.landWhack(p);
    if (inp.th !== last.th) { last.th = inp.th; if (p.choose) p.choose = null; else if (p.naming) p.naming = null; else if (p.craft) p.craft = null; else if (p.candle != null) p.candle = null; else if (p.charm >= 0) this.putCharmsBack(p); else this.throwHeld(p); }
    if (p.candle != null) this.readCandleInput(p);
    // the charm in hand: cw is the client's pick (wheel, keys 1-4 or a tap); not while a blessing is under way
    if (p.charm >= 0 && !p.chant && Number.isFinite(inp.cw)) p.charm = ((Math.round(inp.cw) % RITES.length) + RITES.length) % RITES.length;
    if (p.chant) this.updateChant(p);
    // a pick from the outfit choice: pk counts the picks, pv is the outfit (index into OUTFITS)
    if (inp.pk !== last.pk) { last.pk = inp.pk; if (p.choose) this.pickOutfit(p, inp.pv); else if (p.naming) this.pickName(p, inp.pv); }
    if (inp.qk !== last.qk) { last.qk = inp.qk; this.finishBench(p, +inp.qv || 0); } // the workbench's result

    if (p.digging) this.doWork(p, h); // dig, fill, close a lid, nail it, repair
    else { p.tool = null; p.work = 0; }
  }

  // Diggers on their feet move like a game's character controller, not like loose physics (capsule.js): their spheres
  // are swept along the step's move against every solid box and slide along what they meet, and the body gets exactly
  // the velocity that carries it there in world.step. Nothing solid is ever overlapped, so the engine never pushes back.
  moveDiggers(h) {
    const diggers = this.ents.filter((e) => e.kind === 'digger' && !e.rag);
    if (!diggers.length) return;
    const boxes = solidBoxes(this.world, PLAYER_BITS), g = this.world.gravity;
    for (const p of diggers) {
      const b = p.body;
      const vel = new CANNON.Vec3(b.velocity.x + g.x * h, b.velocity.y + g.y * h, b.velocity.z + g.z * h);
      const r = moveCapsule(b, boxes, vel.scale(h), vel, p.grounded, h);
      b.position.vadd(r.push, b.position); // out of whatever it overlapped (a teleport, a grave filled under it): a move, not a speed
      // world.step adds gravity and then moves the body by its velocity: give it exactly what lands it on the spot
      b.velocity.set(r.moved.x / h - g.x * h, r.moved.y / h - g.y * h, r.moved.z / h - g.z * h);
      p.ccGround = r.ground;
      p.ccHits = r.hits;
    }
  }

  updateHand(p, h) {
    const g = p.grab, hs = this.holdersOf(g.ent), hop = this.time - g.t0 < HOP;
    for (const b of this.bodiesOf(g.ent)) b.wakeUp();
    const lose = (text, sfx = 'slip') => {
      const q = g.body.position;
      this.drop(p);
      this.emit('toast', { text, pos: [q.x, q.y + 0.6, q.z] });
      this.emit('sfx', { name: sfx, pos: [q.x, q.y, q.z] });
    };
    // how far the load is from where it should be: something is in the way, or the other carrier went elsewhere
    if (hs.length > 1) {
      const o = hs.find((e) => e !== p).body.position, q = p.body.position;
      g.stretch = Math.max(0, Math.hypot(o.x - q.x, o.z - q.z) - TRAIN);
    } else g.stretch = hop ? 0 : g.body.position.distanceTo(this.holdTarget(g.ent, hs).pos);
    g.strT = g.stretch > 1.1 ? g.strT + h : 0;
    if (g.strT > 0.35 || g.stretch > 2.4) return lose('Lost my grip!'); // it stayed behind (snagged, or the other carrier left)
    // whipping the camera around swings the load after you instead of teleporting it
    const dy = Math.atan2(Math.sin(p.yaw - g.yaw), Math.cos(p.yaw - g.yaw));
    g.yaw += dy * Math.min(1, h * (g.coffin ? 5 : 10));
    if (g.coffin) {
      // the passenger of a held coffin must not collide with the carrier either, or walking into
      // the coffin would shove the body through its walls
      const inside = this.coffinContents(g.ent);
      if (inside !== g.contents) {
        if (g.contents) this.restores.push({ ent: g.contents, p, t: this.time + 0.45 });
        g.contents = inside;
      }
      if (inside) for (const b of inside.bodies) { b.wakeUp(); b.collisionFilterMask &= ~p.bit; } // a sleeping passenger would pin the coffin
      if (hs.length > 1) { g.grip = Math.min(1, g.grip + 0.5 * h); return; } // two carriers: no trouble at all
      // Alone the arms give out: walking wears the grip down (a full coffin faster), turning and hopping more;
      // stand still to get it back.
      const moving = (p.speed || 0) > 0.5 || !p.grounded;
      const drain = moving ? (inside || g.ent.passenger ? 0.11 : 0.08) + Math.min(p.turn, 8) * 0.03 + (!p.grounded ? 0.6 : 0) : -0.3;
      g.grip = Math.min(1, g.grip - drain * h);
      if (g.grip <= 0) {
        const b = g.body, ax = b.quaternion.vmult(new CANNON.Vec3(0, 0, 1));
        lose('Too heavy!', 'thud');
        if (this.rand() < 0.4) ax.scale(this.rand() < 0.5 ? 3 : -3, ax), b.angularVelocity.vadd(ax, b.angularVelocity); // now and then it rolls over
      }
      return;
    }
    if (g.ent.kind !== 'corpse') return;
    // A body in the arms stays put at a walk. Running, spinning and jumping make it slide out.
    let drain = (p.input.run && p.speed > 3 ? 0.45 : 0) + Math.max(0, Math.min(p.turn, 8) - 2) * 0.04 + (!p.grounded ? 0.4 : 0);
    if (drain > 0 && this.rand() < h * 0.18) drain += (0.45 / h) * this.rand(); // random butterfingers
    g.grip = Math.min(1, g.grip - (drain > 0 ? drain * g.ent.slip : -0.25) * h);
    if (g.grip <= 0) lose(this.rand() < 0.5 ? 'Whoops!' : 'Butterfingers!');
  }

  afterStep(h) {
    const t = this.truck;
    const tv = t.body.velocity.x;
    for (const e of [...this.ents]) {
      if (e.kind === 'digger') {
        const pos = this.feet(e);
        if (!e.rag && Math.abs(tv) > 1.5) {
          const lx = pos.x - t.body.position.x, lz = pos.z - t.body.position.z;
          if (Math.abs(lx) < TRUCK.half[0] + 0.3 && Math.abs(lz) < TRUCK.half[2] + 0.3 && pos.y < 2.2) {
            this.toRagdoll(e, new CANNON.Vec3(tv * 1.3, 5, Math.sign(lz || 1) * 4));
            this.emit('toast', { text: 'SPLAT!', pos: [pos.x, 2, pos.z], big: true });
            this.emit('sfx', { name: 'honk', pos: [pos.x, 1, pos.z] });
          }
        }
        if (pos.y < -8 || Math.abs(pos.x) > 70 || Math.abs(pos.z) > 70) {
          if (e.rag) this.getUp(e);
          e.body.position.set(SPAWN.x, 0.5, SPAWN.z);
          e.body.velocity.set(0, 0, 0);
        }
      } else if (e.kind === 'zombie') {
        const pos = e.rag ? e.rag.bodies[0].position : e.z.body.position;
        if (pos.y < -8 || Math.abs(pos.x) > 45 || Math.abs(pos.z) > 45) this.removeEnt(e);
      } else if (e.kind === 'corpse' || e.kind === 'coffin' || e.kind === 'item' || e.kind === 'note') {
        const pos = e.kind === 'corpse' ? e.bodies[0].position : e.body.position;
        if (pos.y < -8 || Math.abs(pos.x) > 45 || Math.abs(pos.z) > 45) {
          if (e.kind !== 'note') this.emit('toast', { text: e.kind === 'corpse' ? `${e.name} got away...` : e.kind === 'item' ? `The ${e.name.toLowerCase()} got away...` : 'A coffin got away', pos: [0, 3, ROAD_Z] });
          this.removeEnt(e);
        }
      }
    }
    for (const pl of this.plots) {
      if (pl.fill > 0 && !this.coffinInPlot(pl)) pl.fill = Math.max(0, pl.fill - h);
    }
    // a digger on its feet never shoots off: running is 6.2 m/s, a jump 5.8 up (a shove out of an overlap stays gentle)
    for (const e of this.ents) if (e.kind === 'digger' && !e.rag) {
      const v = e.body.velocity, hs = Math.hypot(v.x, v.z);
      if (hs > 8) { v.x *= 8 / hs; v.z *= 8 / hs; }
      if (v.y > 6.5) v.y = 6.5;
    }
    // safety net: no prop may ever move faster than a hard throw (stops physics blow-ups)
    for (const e of this.ents) for (const b of this.bodiesOf(e)) {
      const v = b.velocity.length(), w = b.angularVelocity.length();
      if (v > 14) b.velocity.scale(14 / v, b.velocity);
      if (w > 18) b.angularVelocity.scale(18 / w, b.angularVelocity);
    }
    this.restores = this.restores.filter((r) => {
      if (this.time < r.t) return true;
      if (!(r.p.grab && (r.p.grab.ent === r.ent || r.p.grab.contents === r.ent))) for (const b of this.bodiesOf(r.ent)) b.collisionFilterMask |= r.p.bit;
      return false;
    });
    // a fresh coffin comes in from the stockroom whenever the stock table is clear
    if (Math.floor(this.time / 2) !== Math.floor((this.time - h) / 2)) this.restockCoffin();
    if (Math.floor(this.time * 5) !== Math.floor((this.time - h) * 5)) {
      for (const e of this.ents) if (e.kind === 'digger') { this.checkWardrobe(e); this.checkNames(e); this.checkBench(e); this.checkCharms(e); this.checkCandles(e); e.hint = this.hintFor(e); e.card = e.rag ? null : this.cardFor(e); if (e.card) e.memo = e.card; }
    }
  }

  corpsesInBed() {
    const tb = this.truck.body.position;
    return this.ents.filter((e) => e.kind === 'corpse' && !e.z).filter((e) => {
      const q = e.bodies[0].position;
      const lx = q.x - tb.x, lz = q.z - tb.z;
      return lx > TRUCK.bed.x0 - 0.2 && lx < TRUCK.bed.x1 + 0.3 && Math.abs(lz) < 1.1 && q.y > 0.6;
    });
  }

  updateTruck(h) {
    const t = this.truck, b = t.body, x = b.position.x;
    let vx = 0;
    if (t.state === 'arrive') {
      const d = x - TRUCK_STOP_X;
      vx = -Math.min(7, d * 0.8 + 0.3);
      if (d < 0.03) {
        vx = 0; b.position.x = TRUCK_STOP_X; t.state = 'wait'; t.t = this.time;
        this.emit('sfx', { name: 'honk', pos: [x, 1.5, ROAD_Z] });
        this.emit('toast', { text: 'Hearse at the hatch!', pos: [x, 3.2, ROAD_Z], big: true });
        if (t.supplies) { // the morning's supplies ride along on the first trip of the day
          t.supplies = false;
          this.nails += TUNING.morningNails;
          this.boards += TUNING.morningBoards;
          this.emit('toast', { text: `+${TUNING.morningNails} nails, +${TUNING.morningBoards} boards`, pos: [MORGUE.crate.x, 1.6, MORGUE.crate.z] });
        }
      }
    } else if (t.state === 'wait') {
      // it stays at the hatch all day, feeding the slot machine: it drives off empty only to fetch the rest of the
      // day's load (the coach holds 6); otherwise it leaves at nightfall (startNight), with what is still aboard dumped
      if (this.cargoInBed().length === 0 && this.time - t.t > 3 && t.pending > 0 && !this.noDelivery && this.phase === 'day' && this.phaseT < this.dayLen - 35) {
        t.state = 'leave'; t.t = this.time;
        this.emit('sfx', { name: 'honk', pos: [x, 1.5, ROAD_Z] });
      }
    } else if (t.state === 'leave') {
      vx = -Math.min(8, 0.5 + (this.time - t.t) * 2);
      if (x < -TRUCK_START_X) { t.state = 'away'; t.t = this.time; b.position.x = TRUCK_PARK_X; b.aabbNeedsUpdate = true; }
    } else if (t.state === 'away') {
      // the day's load comes in one go; only if the coach (6) cannot hold it all does it come back for the rest.
      // The NO DELIVERY button keeps it away today: what it would have brought comes tomorrow.
      if (t.pending == null && this.time > 1.5) t.pending = TUNING.bodies(this.dayN, this.crewSize());
      if (t.pending > 0 && this.time - t.t > 14 && !this.noDelivery && this.phase === 'day' && this.phaseT < this.dayLen - 35) {
        b.position.x = TRUCK_SPAWN_X; b.aabbNeedsUpdate = true; // back at the end of the road, the load on board
        t.cage.position.copy(b.position);
        t.loads++;
        const n = Math.min(6, t.pending);
        t.pending -= n;
        this.spawnLoad(n);
        t.state = 'arrive';
      }
    }
    b.velocity.set(vx, 0, 0);
    t.cage.position.copy(b.position);
    t.cage.velocity.set(vx, 0, 0);
    t.cage.collisionFilterMask = t.state === 'away' ? 0 : G_PROP; // bodies leave only through the hatch
    t.cage.aabbNeedsUpdate = true;
    t.wheel += (vx * h) / 0.5;
  }

  hintFor(p) {
    if (p.rag) return this.holders(p) ? 'A friend is carrying you. Enjoy the ride.' : 'Press R to get up';
    if (p.grab && p.grab.ent.kind === 'item' && this.windowNear(p)) return this.morgueHint(p); // at a window: ring, wait, hand over
    if (p.grab && p.grab.ent.kind === 'item') return p.grab.ent.croc ? "It's thrashing! Hand it in at a window in the office, quick"
      : 'Hand it in at Lost & Found or Police! (office) · or bury it quietly for cash';
    if (p.grab) {
      if (p.grab.coffin) return this.holders(p.grab.ent) > 1 ? 'Teamwork! Walk in file and drop it into a dug grave.' : 'Heavy! Stand still to rest, or get a friend on the other end.';
      if (p.grab.ent.kind === 'note') return 'Reading their note · E to put it down · N keeps it on screen';
      return 'Lay them in a coffin · E to drop · Right-click to throw';
    }
    if (this.whackable(p).length) return 'Click to whack!';
    const m = this.morgueHint(p);
    if (m) return m;
    if (p.candle != null) return 'Candles: wheel to choose · E to confirm, step by step · Q: back';
    const sp = !p.grab && this.stonePlot(p);
    if (sp && !this.findGrab(p)) return sp.candles ? `Candles burn for ${sp.name} · E to change them` : `E: light candles for ${sp.name}`;
    const w = this.workTarget(p);
    if (w && w.hint) return w.hint;
    if (this.findGrab(p)) return 'E to pick up';
    if (this.truck.state === 'wait' && this.cargoInBed().length && !insideMorgue(p.body.position.x, p.body.position.z)) return 'The hearse is here: pull the lever of the slot machine at intake, inside the morgue';
    return '';
  }

  // ---------- transforms / snapshots ----------
  diggerPose(p, out) {
    const b = p.body.position;
    this._root.makeRotationY(p.yaw).setPosition(b.x, b.y, b.z); // the bounce of the walk is part of the pose
    this._pose.speed = p.speed || 0; this._pose.phase = p.phase; this._pose.t = this.time + p.id;
    this._pose.carry = p.grab ? (p.grab.coffin ? (this.holders(p.grab.ent) > 1 ? 'coffin2' : 'coffin') : 'corpse') : null;
    this._pose.hold = p.grab ? this.mittenSpots(p) : null;
    this._pose.dig = p.digging; this._pose.air = !p.grounded;
    this._pose.swing = this.swinging(p) ? (this.time - p.swingT) / SWING_TIME : this.hammering(p) ? (this.time - p.hammerT) / TUNING.hammerEvery
      : p.craft ? ((this.time - p.craft.t) / TUNING.craftBeat) % 1 : 0; // at the workbench: a blow on every beat
    this._pose.charm = p.charm >= 0; this._pose.chant = p.chant ? this.time - p.chant.t0 : 0;
    return crewPose(crewRig(p.look), this._root, this._pose, out);
  }
  // where the two mittens go on what the digger holds (world space): under a body, on a coffin's side or end
  mittenSpots(p) {
    const g = p.grab, b = g.body, out = this._mitts;
    if (!g.coffin) {
      const f = this.fwd(p), c = b.position;
      for (let i = 0; i < 2; i++) { const s = i ? 0.22 : -0.22; out[i].set(c.x - f.z * s - f.x * 0.1, c.y - 0.14, c.z + f.x * s - f.z * 0.1); }
      return out;
    }
    const loc = new CANNON.Vec3(), w = new CANNON.Vec3();
    for (let i = 0; i < 2; i++) {
      const s = i ? 1 : -1;
      if (g.end) loc.set(s * 0.3, 0.05, g.end * COFFIN.hz);
      else loc.set(Math.sign(b.pointToLocalFrame(p.body.position).x || 1) * COFFIN.hx, 0.05, s * 0.42);
      b.pointToWorldFrame(loc, w);
      out[i].set(w.x, w.y, w.z);
    }
    return out;
  }
  writeXf(e) {
    if (e.kind === 'digger' && !e.rag) { this.diggerPose(e, e.xf); return; }
    if (e.kind === 'zombie' && !e.rag) { this.zombieXf(e, e.xf); return; }
    const bodies = e.kind === 'truck' ? [e.body] : this.bodiesOf(e);
    for (let i = 0; i < bodies.length; i++) {
      const b = bodies[i], o = i * 7, xf = e.xf;
      xf[o] = b.position.x; xf[o + 1] = b.position.y; xf[o + 2] = b.position.z;
      if (b.xfOff) { const d = b.quaternion.vmult(b.xfOff); xf[o] += d.x; xf[o + 1] += d.y; xf[o + 2] += d.z; } // an arm reports its forearm
      xf[o + 3] = b.quaternion.x; xf[o + 4] = b.quaternion.y; xf[o + 5] = b.quaternion.z; xf[o + 6] = b.quaternion.w;
    }
  }
  transforms() {
    let n = 0;
    for (const e of this.ents) n += e.xf.length;
    const out = new Float32Array(n);
    let o = 0;
    for (const e of this.ents) { out.set(e.xf, o); o += e.xf.length; }
    return out;
  }
  state() {
    const ev = this.events;
    this.events = [];
    return {
      score: this.score, buried: this.buried, cash: this.cash, coffins: this.coffinStock, quota: [this.today, this.dayTotal()], nodel: this.noDelivery ? 1 : 0,
      // per gate: HP, open (1) or shut, boards nailed on so far, repair progress 0..1
      gates: this.gates.map((g) => [Math.round(g.hp), g.open ? 1 : 0, g.patches, +(g.work / TUNING.gateRepairTime).toFixed(2)]),
      // the game is lost: [days survived, bodies buried, why] once the moment has passed (TUNING.defeatDelay)
      over: this.lost && this.time - this.lost.t >= TUNING.defeatDelay ? [this.lost.days, this.lost.buried, this.lost.why] : null,
      // the hand-in windows: [0 shut, 1 the bell rang, 2 open, 3 shut for the night; the clerk's face: 0 waiting,
      // 1 pleased, 2 cross; seconds to go: until it opens (1) or closes (2)]
      win: Object.fromEntries(Object.entries(this.windows).map(([k, w]) => [k, [this.phase === 'night' ? 3 : w.state === 'open' ? 2 : w.state === 'ringing' ? 1 : 0, w.react || 0,
        Math.max(0, Math.ceil(w.state === 'ringing' ? WINDOW_WAIT - (this.time - w.t) : w.state === 'open' ? WINDOW_OPEN - (this.time - w.t) : 0))]])), nails: this.nails, boards: this.boards,
      fence: this.fence.map((f) => Math.round(f.hp)),              // per section, 0 = down
      traps: this.traps.map((t) => t.dur * 2 + (t.armed ? 1 : 0)), // snaps left * 2 + armed
      // per plot: depth, fill, buried, seed, name, unrest, candles lit (color index, -1 none), how many, marked (1),
      // the grave's mood (0 safe or empty, 1 a mistake in it: it will stir at sunset, 2 stirring), a bar 0..1 (-1 none:
      // digging, filling or a tenant digging out)
      plots: this.plots.map((p) => [+p.depth.toFixed(3), +p.fill.toFixed(3), p.buried ? 1 : 0, p.seed, p.name, p.unrest || 0,
        p.buried && p.candles ? CANDLES.findIndex((k) => k.id === p.candles.c) : -1, p.buried && p.candles ? p.candles.n : 0, p.active ? 1 : 0,
        p.rising ? 2 : p.buried && p.item == null && !p.happy ? 1 : 0,
        p.rising ? +p.rising.k.toFixed(2) : this.time - (p.workT || -9) < 0.3 ? +(p.fill > 0 ? p.fill : p.depth / PLOT_MAX_DEPTH).toFixed(2) : -1]),
      truck: [+this.truck.wheel.toFixed(3), this.truck.state === 'wait' ? 1 : 0],
      // the slot machine: spin count (a new one starts the reels), the SLOT index it stops on, seconds since the lever
      slot: [this.slot.n, this.slot.out, +Math.min(99, this.time - this.slot.t).toFixed(2)],
      // night flag, seconds left in this half, day number, light (1 day .. 0 night), zombies on their feet
      // ... and the minute-to-sunset warning (1)
      phase: [this.phase === 'night' ? 1 : 0, Math.max(0, Math.ceil((this.phase === 'day' ? this.dayLen : this.nightLen) - this.phaseT)), this.dayN, +this.light().toFixed(3),
        this.ents.filter((e) => e.z).length, this.phase === 'day' && this.phaseT >= this.dayLen - TUNING.sunsetWarn ? 1 : 0,
        +(this.phaseT / (this.phase === 'day' ? this.dayLen : this.nightLen)).toFixed(4)], // ... and how far through this half (the sun's and moon's arcs)
      risen: this.ents.filter((e) => e.kind === 'corpse' && e.z).map((e) => e.id), // bodies that got up: drawn as zombies
      stun: this.ents.filter((e) => this.stunned(e)).map((e) => e.id), // out cold or seeing stars: stars over the head
      bed: this.cargoInBed().map((e) => e.id), // bodies riding in the hearse: not drawn (the doors stay shut), counted on the hatch sign
      players: this.ents.filter((e) => e.kind === 'digger').map((e) => ({
        id: e.id, name: e.name, color: e.color, hint: e.hint, rag: !!e.rag, dig: e.digging && (e.tool === 'dig' || e.tool === 'fill'),
        choose: e.choose ? 1 : 0, card: e.card || null, // choose: the outfit choice is open
        nm: e.naming ? e.naming.names : null, // the registry desk's choice of names is open
        memo: e.card ? null : e.memo || null, // the last note this digger saw (shown on demand with the note key)
        sw: this.swinging(e) || this.hammering(e) ? 1 : 0, hm: (e.digging && (e.tool === 'nail' || e.tool === 'repair')) || e.craft ? 1 : 0, qte: e.craft ? 1 : 0, hold: e.grab ? e.grab.ent.id : 0, busy: e.grab || e.charm >= 0 ? 1 : 0,
        cnd: e.candle != null ? [e.cc, e.cn, this.plots[e.candle].name] : null, // the candle choice: color index, count, whose grave
        inf: e.infected ? 1 : 0, // bitten and infected (shown only on that player's own screen)
        mood: this.moodOf(e),   // the face they pull: 0 calm, 1 focused, 2 straining, 3 angry
        ch: e.charm ?? -1, chant: e.chant ? 1 : 0, // the charm in hand (index into RITES, -1 none), humming the blessing
        grip: e.grab && e.grab.ent.kind !== 'note' && !(e.grab.coffin && this.holders(e.grab.ent) > 1) ? +Math.max(0, e.grab.grip).toFixed(2) : -1, // two on a coffin: nothing to lose
      })),
      ev,
    };
  }
}
