import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MAT, G, M } from './models/environment.js';
import { spec, P } from '../shaders/paint-env.js';
import { toon } from '../shaders/toon.js';
import { part } from './models/common.js';
import { PAL } from './palette.js';
import { MORGUE, SLOT } from '../shared/layout.js';
import { TUNING } from '../shared/tuning.js';

// The slot machine at intake (decided 2026-12-08, the "coffin slot machine" concept): a coffin cabinet of dark planks
// and black iron on the north wall, the hearse feeding it from behind. Three reels behind a window ringed with bulbs, a
// brass coin plate and a lever with a skull knob on its right side. Two cabinets (MORGUE.bandit.kind): 'frame', the
// default, built round the open loading hatch, which is its payout mouth; 'solid' (?bandit=solid, the first build),
// a narrow coffin on end that closes the hatch and drops the delivery out of a chute at its foot. The cabinet and its
// iron go into the yard's static batch; the reels, the lever, the bulbs and the shutter or the chute's flap move and
// are meshes of their own. The reels' pictures (SLOT) are drawn into one canvas at runtime.

const STOPS = [0.55, 0.75, 0.95]; // when each reel stops, as a share of TUNING.slotSpin (audio.js 'reels' matches)
const N = SLOT.length, CELL = 128, TAU = Math.PI * 2;

// --- the pictures on the reels: one 128 x 128 cell per symbol, the first at the bottom of the canvas ---
function drawSymbols() {
  const c = document.createElement('canvas');
  c.width = CELL; c.height = CELL * N;
  const g = c.getContext('2d');
  const eye = (x, y, r, dead = false) => {
    if (dead) {
      g.strokeStyle = '#1a1020'; g.lineWidth = 4; g.lineCap = 'round';
      g.beginPath(); g.moveTo(x - r, y - r); g.lineTo(x + r, y + r); g.moveTo(x + r, y - r); g.lineTo(x - r, y + r); g.stroke();
      return;
    }
    g.fillStyle = '#fff8ea'; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill();
    g.fillStyle = '#1a1020'; g.beginPath(); g.arc(x + r * 0.2, y + r * 0.15, r * 0.5, 0, TAU); g.fill();
  };
  const ink = (w = 4) => { g.strokeStyle = '#1a1020'; g.lineWidth = w; g.lineJoin = 'round'; g.stroke(); };
  const sack = (x, y, col) => { // a tied sack: round belly, a neck and a frill
    g.fillStyle = col;
    g.beginPath(); g.moveTo(x - 12, y - 22);
    g.bezierCurveTo(x - 40, y - 10, x - 42, y + 34, x, y + 36);
    g.bezierCurveTo(x + 42, y + 34, x + 40, y - 10, x + 12, y - 22); g.closePath(); g.fill(); ink();
    g.beginPath(); g.moveTo(x - 12, y - 22); g.lineTo(x - 20, y - 36); g.lineTo(x - 6, y - 30); g.lineTo(x, y - 38); g.lineTo(x + 6, y - 30);
    g.lineTo(x + 20, y - 36); g.lineTo(x + 12, y - 22); g.closePath(); g.fill(); ink();
    g.strokeStyle = '#7a4a2a'; g.lineWidth = 4; g.beginPath(); g.moveTo(x - 13, y - 22); g.lineTo(x + 13, y - 22); g.stroke();
  };
  const croc = (x, y, dead) => { // a crocodile's head in profile, snout to the right
    g.fillStyle = dead ? '#7f9a5a' : '#4f9a48';
    g.beginPath(); g.moveTo(x - 46, y - 18); g.quadraticCurveTo(x - 30, y - 34, x - 6, y - 22);
    g.lineTo(x + 46, y - 12); g.quadraticCurveTo(x + 54, y - 4, x + 46, y + 2); g.lineTo(x - 46, y + 8); g.closePath(); g.fill(); ink();
    g.beginPath(); g.moveTo(x - 46, y + 12); g.lineTo(x + 40, y + 10); g.quadraticCurveTo(x + 46, y + 18, x + 38, y + 22); g.lineTo(x - 46, y + 28); g.closePath(); g.fill(); ink();
    g.fillStyle = '#fff8ea'; // teeth along both jaws
    for (let i = 0; i < 6; i++) {
      const tx = x - 30 + i * 12;
      g.beginPath(); g.moveTo(tx, y + 4); g.lineTo(tx + 5, y + 11); g.lineTo(tx + 10, y + 4); g.fill();
      g.beginPath(); g.moveTo(tx + 3, y + 11); g.lineTo(tx + 8, y + 5); g.lineTo(tx + 13, y + 11); g.fill();
    }
    g.fillStyle = dead ? '#7f9a5a' : '#4f9a48'; g.beginPath(); g.arc(x - 20, y - 28, 11, 0, TAU); g.fill(); ink(3);
    eye(x - 20, y - 29, 7, dead);
    if (dead) { g.fillStyle = '#e07a8a'; g.beginPath(); g.ellipse(x + 30, y + 26, 6, 11, -0.3, 0, TAU); g.fill(); ink(3); }
    g.fillStyle = '#1a1020'; g.beginPath(); g.arc(x + 40, y - 10, 2.5, 0, TAU); g.fill(); // a nostril
  };
  const ghost = (x, y, body, inner, flame) => {
    g.fillStyle = body; g.beginPath();
    if (flame) { // three tongues of fire
      g.moveTo(x, y - 46); g.quadraticCurveTo(x + 10, y - 22, x + 22, y - 30); g.quadraticCurveTo(x + 44, y + 4, x + 28, y + 30);
      g.quadraticCurveTo(x, y + 46, x - 28, y + 30); g.quadraticCurveTo(x - 44, y + 4, x - 22, y - 32); g.quadraticCurveTo(x - 12, y - 18, x, y - 46);
    } else { // a drop with a wavy hem
      g.moveTo(x, y - 46); g.bezierCurveTo(x + 18, y - 22, x + 38, y - 4, x + 36, y + 22);
      g.quadraticCurveTo(x + 30, y + 42, x + 18, y + 32); g.quadraticCurveTo(x + 9, y + 44, x, y + 34);
      g.quadraticCurveTo(x - 9, y + 44, x - 18, y + 32); g.quadraticCurveTo(x - 30, y + 42, x - 36, y + 22);
      g.bezierCurveTo(x - 38, y - 4, x - 18, y - 22, x, y - 46);
    }
    g.closePath(); g.fill(); ink();
    g.fillStyle = inner; g.beginPath(); g.ellipse(x, y + 14, 16, 18, 0, 0, TAU); g.fill();
    eye(x - 11, y + 2, 8); eye(x + 11, y + 2, 8);
    g.strokeStyle = '#1a1020'; g.lineWidth = 3; g.beginPath(); g.arc(x, y + 16, 7, 0.2, Math.PI - 0.2); g.stroke();
  };
  const draw = {
    body(x, y) { // a body wrapped in a shroud, its face peeking out
      g.fillStyle = '#efe8dc'; g.beginPath(); g.ellipse(x, y + 4, 24, 46, 0, 0, TAU); g.fill(); ink();
      g.strokeStyle = '#b8ad9c'; g.lineWidth = 3;
      for (let i = 0; i < 4; i++) { g.beginPath(); g.moveTo(x - 22, y + 2 + i * 10); g.lineTo(x + 22, y - 6 + i * 10); g.stroke(); }
      g.fillStyle = '#d8c0a8'; g.beginPath(); g.ellipse(x, y - 24, 12, 13, 0, 0, TAU); g.fill(); ink(3);
      g.strokeStyle = '#1a1020'; g.lineWidth = 2.5;
      for (const s of [-1, 1]) { g.beginPath(); g.arc(x + s * 5, y - 25, 3, 0.2, Math.PI - 0.2); g.stroke(); }
    },
    water(x, y) { ghost(x, y, '#5aa8e8', '#bfe4ff', false); },
    fire(x, y) { ghost(x, y, '#f07a2a', '#ffd25a', true); },
    crocLive(x, y) { croc(x, y, false); },
    crocDead(x, y) { croc(x, y, true); },
    powder(x, y) {
      sack(x, y + 4, '#d9c8a4');
      g.fillStyle = '#ffffff'; g.beginPath(); g.ellipse(x + 26, y + 40, 20, 6, 0, 0, TAU); g.fill(); ink(2);
      g.fillStyle = '#ffffff'; for (const [dx, dy] of [[-8, -8], [6, 0], [-2, 12]]) { g.beginPath(); g.arc(x + dx, y + dy, 3, 0, TAU); g.fill(); }
    },
    chest(x, y) {
      g.fillStyle = '#8a5a34'; g.fillRect(x - 40, y - 4, 80, 40); g.strokeStyle = '#1a1020'; g.lineWidth = 4; g.strokeRect(x - 40, y - 4, 80, 40);
      g.beginPath(); g.moveTo(x - 40, y - 4); g.quadraticCurveTo(x, y - 46, x + 40, y - 4); g.closePath(); g.fillStyle = '#9a6a3e'; g.fill(); ink();
      g.fillStyle = '#d4a640'; g.fillRect(x - 44, y - 8, 88, 8); g.fillRect(x - 7, y - 10, 14, 22); g.strokeRect(x - 7, y - 10, 14, 22);
      g.fillStyle = '#1a1020'; g.fillRect(x - 2, y - 2, 4, 7);
    },
    gold(x, y) {
      sack(x - 8, y, '#a8743e');
      g.fillStyle = '#f0c040';
      for (let i = 0; i < 4; i++) { g.beginPath(); g.ellipse(x + 30, y + 36 - i * 8, 13, 5, 0, 0, TAU); g.fill(); ink(2); }
      g.fillStyle = '#f0c040'; g.beginPath(); g.arc(x - 8, y + 8, 10, 0, TAU); g.fill(); ink(3);
    },
  };
  SLOT.forEach((s, j) => {
    const y0 = c.height - (j + 1) * CELL, x = CELL / 2, y = y0 + CELL / 2;
    g.fillStyle = j % 2 ? '#f2e6cc' : '#ece0c4'; g.fillRect(0, y0, CELL, CELL);
    g.fillStyle = '#c9b48e'; g.fillRect(0, y0, CELL, 3); // a hairline between symbols
    draw[s.id](x, y);
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// a reel: an open band around the x axis, the pictures running round it (v = angle / 2pi; a = 0 faces -z, the hall)
function reelGeo(r, w, seg = 40) {
  const pos = [], nor = [], uv = [], idx = [];
  for (let i = 0; i <= seg; i++) {
    const a = (i / seg) * TAU, s = Math.sin(a), c = Math.cos(a);
    pos.push(w / 2, s * r, -c * r, -w / 2, s * r, -c * r); // u grows to the left as you face the machine (+z), so
    nor.push(0, s, -c, 0, s, -c);                          // the pictures are not mirrored
    uv.push(0, i / seg, 1, i / seg);
    if (i < seg) { const k = i * 2; idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}


// a coffin's hexagon (MORGUE.bandit): half widths at the foot, the shoulder (at sy) and the head (at the top)
const coffinShape = (B) => {
  const s = new THREE.Shape();
  s.moveTo(-B.foot, 0); s.lineTo(B.foot, 0); s.lineTo(B.shoulder, B.sy); s.lineTo(B.head, B.top); s.lineTo(-B.head, B.top); s.lineTo(-B.shoulder, B.sy); s.closePath();
  return s;
};
const rectHole = (x0, y0, x1, y1) => { const h = new THREE.Path(); h.moveTo(x0, y0); h.lineTo(x0, y1); h.lineTo(x1, y1); h.lineTo(x1, y0); h.closePath(); return h; };
const halfAt = (B) => (y) => (y < B.sy ? B.foot + ((B.shoulder - B.foot) * y) / B.sy : B.shoulder + ((B.head - B.shoulder) * (y - B.sy)) / (B.top - B.sy));

// iron straps along the rim of a coffin outline at depth z (inset a little), and bands across it at the heights ys
function rimIron(w, B, z, ys, wide = 0.08) {
  const iron = MAT.iron, half = halfAt(B), x0 = B.x;
  const pts = [[-B.foot, 0], [B.foot, 0], [B.shoulder, B.sy], [B.head, B.top], [-B.head, B.top], [-B.shoulder, B.sy]];
  for (let i = 0; i < 6; i++) {
    const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % 6], len = Math.hypot(bx - ax, by - ay);
    const nx = -(by - ay) / len, ny = (bx - ax) / len; // inward (the outline runs counter-clockwise)
    w(G.box, iron, M([x0 + (ax + bx) / 2 + nx * (wide / 2 - 0.01), (ay + by) / 2 + ny * (wide / 2 - 0.01), z], [0, 0, Math.atan2(by - ay, bx - ax)], [len + wide - 0.02, wide, 0.03]), 0.01);
  }
  for (const y of ys) w(G.box, iron, M([x0, y, z], [0, 0, 0], [half(y) * 2 - 0.02, 0.07, 0.03]), 0.01);
}

// the reels' window: its iron frame, the dark behind the reels and the dividers between them
function reelWindow(w, x0, WY, WHW, WHH, zF, zBack) {
  const iron = MAT.iron, fz = zF - 0.03;
  w(G.box, iron, M([x0, WY + WHH + 0.04, fz], [0, 0, 0], [WHW * 2 + 0.16, 0.08, 0.06]), 0.01);
  w(G.box, iron, M([x0, WY - WHH - 0.04, fz], [0, 0, 0], [WHW * 2 + 0.16, 0.08, 0.06]), 0.01);
  for (const s of [-1, 1]) w(G.box, iron, M([x0 + s * (WHW + 0.04), WY, fz], [0, 0, 0], [0.08, WHH * 2, 0.06]), 0.01);
  w(G.box, MAT.ink, M([x0, WY, zBack], [0, 0, 0], [WHW * 2, WHH * 2, 0.008]), 0);
  for (const s of [-1, 1]) w(G.box, iron, M([x0 + s * 0.15, WY, (zF + zBack) / 2], [0, 0, 0], [0.03, WHH * 2, zBack - zF]), 0);
  for (const s of [-1, 1]) w(G.box, iron, M([x0 + s * (WHW + 0.2), WY, zF - 0.03], [0, 0, 0], [0.05, 0.05, 0.06]), 0); // the lamp brackets
}

const PLUM = () => spec('#33203a', { pat: P.planks, p1: 0.2, rim: 0.8 });
const BRASS = () => spec('#9a8048', { rim: 1.3 });
const TIN = () => spec('#7a7488', { rim: 1.2 });

// ?bandit=solid: a narrow coffin on end that closes the hatch, its back outside on the road side, a chute at its foot
// whose flap swings out as the delivery drops onto the intake table.
// The machine's outline glow when a digger aims at it to pull the lever: a gold band round the front's silhouette, from
// `inset` inside the edge to `out` outside it (the hexagon offset along its edges' normals), hidden until lit.
function glowRing(B, z, inset = 0.03, out = 0.06) {
  const pts = [[-B.foot, 0], [B.foot, 0], [B.shoulder, B.sy], [B.head, B.top], [-B.head, B.top], [-B.shoulder, B.sy]];
  const offset = (d) => pts.map((p, i) => {
    const a = pts[(i + 5) % 6], b = pts[(i + 1) % 6];
    const n1 = [p[1] - a[1], a[0] - p[0]], n2 = [b[1] - p[1], p[0] - b[0]]; // outward normals of the edges meeting here
    const l1 = Math.hypot(...n1), l2 = Math.hypot(...n2);
    const u = [n1[0] / l1, n1[1] / l1], v = [n2[0] / l2, n2[1] / l2], k = d / (1 + u[0] * v[0] + u[1] * v[1]);
    return new THREE.Vector2(p[0] + (u[0] + v[0]) * k, p[1] + (u[1] + v[1]) * k);
  });
  const shape = new THREE.Shape(offset(out));
  shape.holes.push(new THREE.Path(offset(-inset)));
  const mesh = new THREE.Mesh(new THREE.ShapeGeometry(shape), GLOW);
  mesh.position.set(B.x, 0, z);
  mesh.visible = false;
  mesh.name = 'slot-glow';
  return mesh;
}
const GLOW = new THREE.MeshBasicMaterial({ color: '#ffd36a', transparent: true, opacity: 0.8, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false });

function solidCabinet(scene, w, mats) {
  const Mg = MORGUE, B = Mg.bandit, x0 = B.x, half = halfAt(B);
  const zW = Mg.z1 - Mg.t, zF = zW - B.d; // the wall's face in the hall, the machine's front
  const WY = 1.62, WHW = 0.45, WHH = 0.22;
  const front = coffinShape(B);
  front.holes.push(rectHole(-WHW, WY - WHH, WHW, WY + WHH));
  const plum = PLUM(), iron = MAT.iron;
  // the cabinet, its front toward the hall (turned half round: the extrusion's cap at +z becomes the front)
  w(new THREE.ExtrudeGeometry(front, { depth: B.d, bevelEnabled: false, curveSegments: 1 }), plum, M([x0, 0, zW], [0, Math.PI, 0]), 0.014);
  // its back on the road side, where the hearse docks
  w(new THREE.ExtrudeGeometry(coffinShape(B), { depth: B.back, bevelEnabled: false, curveSegments: 1 }), plum, M([x0, 0, zW + 2 * Mg.t], [0, 0, 0]), 0.014);
  rimIron(w, B, zF - 0.012, [0.32, 2.05]);
  rimIron(w, B, zW + 2 * Mg.t + B.back + 0.012, [0.32, 1.15, 2.05]);
  for (const s of [-1, 1]) w(G.box, iron, M([x0 + s * (B.shoulder + 0.012), B.sy, zW - B.d / 2], [0, 0, 0], [0.03, 0.09, B.d + 0.02]), 0.01);
  const RR = 0.21;
  reelWindow(w, x0, WY, WHW, WHH, zF, zF + 0.22);
  // the brass coin plate under the window (its slot painted in ink)
  w(G.box, BRASS(), M([x0, 1.2, zF - 0.015], [0, 0, 0], [0.34, 0.12, 0.03]), 0.01);
  w(G.box, MAT.ink, M([x0, 1.2, zF - 0.032], [0, 0, 0], [0.16, 0.025, 0.006]), 0);
  // the chute at the foot: an iron hood, its dark mouth, and a tin lip sloping onto the intake table
  const tb = Mg.table, mouthY = tb.top + 0.12;
  w(G.box, iron, M([x0, mouthY + 0.01, zF - 0.04], [0, 0, 0], [0.74, 0.26, 0.1]), 0.014);
  w(G.box, MAT.ink, M([x0, mouthY, zF - 0.092], [0, 0, 0], [0.58, 0.16, 0.01]), 0);
  w(G.box, TIN(), M([x0, tb.top + 0.04, zF - 0.1], [-0.35, 0, 0], [0.62, 0.02, 0.18]), 0.01);
  // the chute's flap: an iron plate hinged at its top, swung out as the delivery drops through
  const flap = new THREE.Group();
  flap.position.set(x0, mouthY + 0.09, zF - 0.1);
  flap.add(part(new THREE.BoxGeometry(0.6, 0.18, 0.02), mats.iron, { pos: [0, -0.09, 0], outline: 0.01 }));
  flap.name = 'slot-flap';
  scene.add(flap);
  // the bulbs round the window and the two shoulder lamps: [x, y, z, radius]
  const bulbs = [];
  for (let i = 0; i < 7; i++) { const x = x0 - WHW - 0.02 + ((WHW + 0.02) * 2 * i) / 6; bulbs.push([x, WY + WHH + 0.1, zF - 0.065, 0.026], [x, WY - WHH - 0.1, zF - 0.065, 0.026]); }
  for (const s of [-1, 1]) for (const y of [WY - 0.1, WY + 0.1]) bulbs.push([x0 + s * (WHW + 0.1), y, zF - 0.065, 0.026]);
  for (const s of [-1, 1]) bulbs.push([x0 + s * (WHW + 0.2), WY + 0.06, zF - 0.07, 0.045]);
  return {
    WY, RR, RZ: zF + RR + 0.04, bulbs, glowZ: zF - 0.035,
    lever: [x0 - half(1.3) - 0.07, 1.3, zF + 0.16],
    // the flap swings out as the delivery drops, then falls shut (e: seconds since the lever, T: the spin)
    mouth(e, T) {
      const f = e - T + 0.1;
      flap.rotation.x = f > 0 && f < 0.9 ? -1.1 * Math.sin(Math.min(1, f / 0.15) * Math.PI / 2) * (1 - Math.max(0, f - 0.3) / 0.6) : 0;
    },
  };
}

// The default (the playtest of 2026-12-08): a wide, shallow coffin cabinet built round the open loading hatch, after
// the concept sheet (a heavy iron hexagon, iron bars across, a ring of bulbs round the reels). The hatch is its payout
// mouth (the hearse and its open side door are seen through it), the reels sit over it in a dark box, the lever on its
// right with a brass coin plate beside it. A striped shutter rolled up on a tin roll under the hatch's top comes down
// while the reels turn and goes up as the delivery lands.
function frameCabinet(scene, w, mats) {
  const Mg = MORGUE, B = Mg.bandit, x0 = B.x, half = halfAt(B);
  const zW = Mg.z1 - Mg.t, zF = zW - B.d;
  const [h0, h1] = Mg.hatch, hs = Mg.hatchSill, ht = Mg.hatchTop, hh = (h1 - h0) / 2, hc = (h0 + h1) / 2;
  const WY = 2.42, WHW = 0.45, WHH = 0.16;
  // the shape is turned half round (x mirrored), so the hatch's hole is mirrored about the cabinet's middle too
  const front = coffinShape(B);
  front.holes.push(rectHole(x0 - h1, hs, x0 - h0, ht));
  front.holes.push(rectHole(-WHW, WY - WHH, WHW, WY + WHH));
  const iron = MAT.iron;
  w(new THREE.ExtrudeGeometry(front, { depth: B.d, bevelEnabled: false, curveSegments: 1 }), spec('#2a1830', { pat: P.planks, p1: 0.14, rim: 0.8 }), M([x0, 0, zW], [0, Math.PI, 0]), 0.014);
  rimIron(w, B, zF - 0.012, [0.32, hs - 0.04, ht + 0.04], 0.13);
  for (const s of [-1, 1]) w(G.box, iron, M([x0 + s * (B.shoulder + 0.012), B.sy, zW - B.d / 2], [0, 0, 0], [0.03, 0.09, B.d + 0.02]), 0.01);
  // the hatch's iron frame
  const fz = zF - 0.02;
  for (const s of [-1, 1]) w(G.box, iron, M([hc + s * (hh + 0.035), (hs + ht) / 2, fz], [0, 0, 0], [0.07, ht - hs, 0.05]), 0.01);
  // the reels sit over the hatch, their backs sunk into the wall
  const RR = 0.2;
  reelWindow(w, x0, WY, WHW, WHH, zF, zW - 0.004);
  // the dark box round the reels, where the bulbs sit
  const OW = WHW + 0.22, OH = WHH + 0.17, box = spec('#1c1222', { rim: 0.6 });
  for (const s of [-1, 1]) {
    w(G.box, box, M([x0, WY + s * (WHH + OH) / 2, zF - 0.008], [0, 0, 0], [OW * 2, OH - WHH, 0.016]), 0.01);
    w(G.box, box, M([x0 + s * (WHW + OW) / 2, WY, zF - 0.008], [0, 0, 0], [OW - WHW, WHH * 2, 0.016]), 0);
  }
  // the lever stands clear of the cabinet's slanted side (it widens upward: a lever hugging it at the hub would sink
  // its knob into the shoulder), on an iron bracket bolted to the cheek
  const lx = x0 - B.shoulder - 0.16, lz = zF - 0.04, lin = x0 - half(1.3) + 0.02;
  w(G.box, iron, M([(lx + lin) / 2, 1.3, lz + 0.04], [0, 0, 0], [lin - lx, 0.09, 0.08]), 0.01);
  w(G.box, iron, M([lin - 0.02, 1.3, zF - 0.02], [0, 0, 0], [0.05, 0.22, 0.04]), 0.01);
  // the brass coin plate on the right cheek (as you face it), by the lever, its slot painted in ink
  const px = hc - hh - (half(1.3) - hh) / 2 - 0.01;
  w(G.box, BRASS(), M([px, 1.3, zF - 0.015], [0, 0, 0], [0.13, 0.34, 0.03]), 0.01);
  w(G.box, MAT.ink, M([px, 1.34, zF - 0.032], [0, 0, 0], [0.025, 0.15, 0.006]), 0);
  // the shutter's roll under the hatch's top, and a tin lip from the sill onto the intake table
  const tb = Mg.table, tableBack = tb.z + tb.hz;
  w(G.cyl6, TIN(), M([hc, ht - 0.09, zF - 0.09], [0, 0, Math.PI / 2], [0.085, hh * 2 - 0.02, 0.085]), 0.012);
  for (const s of [-1, 1]) w(G.cyl6, iron, M([hc + s * (hh - 0.01), ht - 0.09, zF - 0.09], [0, 0, Math.PI / 2], [0.1, 0.04, 0.1]), 0.01);
  const lipD = zF - tableBack + 0.06, lipA = Math.atan2(hs - tb.top, zF - tableBack);
  w(G.box, TIN(), M([hc, (hs + tb.top) / 2 + 0.012, (zF + tableBack) / 2], [-lipA, 0, 0], [hh * 2, 0.02, lipD]), 0.01);
  // the shutter: striped canvas on slats, scaled down from the roll
  const H = ht - 0.09 - hs - 0.02;
  const shutter = new THREE.Group();
  shutter.position.set(hc, ht - 0.09, zF - 0.07);
  shutter.add(part(new THREE.BoxGeometry(hh * 2 - 0.06, 1, 0.012).translate(0, -0.5, 0), toon('#6a4a52', { mottle: 0.2 }), { outline: 0 }));
  for (let i = 1; i <= 6; i++) shutter.add(part(new THREE.BoxGeometry(hh * 2 - 0.06, 0.035, 0.02).translate(0, -i / 6.2, -0.004), mats.iron, { outline: 0 }));
  shutter.scale.y = 0.001;
  shutter.visible = false;
  shutter.name = 'slot-shutter';
  scene.add(shutter);
  // the bulbs: a ring round the window, seven over and under it, three down each side (in order round the ring, so the
  // chase runs round it)
  const bulbs = [], bx = (i) => x0 - WHW - 0.04 + ((WHW + 0.04) * 2 * i) / 6;
  for (let i = 0; i < 7; i++) bulbs.push([bx(i), WY + WHH + 0.1, zF - 0.06, 0.03]);
  for (const y of [WY + 0.11, WY, WY - 0.11]) bulbs.push([x0 + WHW + 0.13, y, zF - 0.06, 0.03]);
  for (let i = 6; i >= 0; i--) bulbs.push([bx(i), WY - WHH - 0.1, zF - 0.06, 0.03]);
  for (const y of [WY - 0.11, WY, WY + 0.11]) bulbs.push([x0 - WHW - 0.13, y, zF - 0.06, 0.03]);
  const ease = (u) => u * u * (3 - 2 * u);
  return {
    WY, RR, RZ: zF + RR + 0.03, bulbs, glowZ: zF - 0.035,
    lever: [lx, 1.3, lz],
    // the shutter comes down in 0.3 s as the lever is pulled and rolls up over the last 0.3 s of the spin
    mouth(e, T) {
      const k = e < 0 || e >= T ? 0 : e < 0.3 ? ease(e / 0.3) : e > T - 0.3 ? ease((T - e) / 0.3) : 1;
      shutter.visible = k > 0.005;
      shutter.scale.y = Math.max(0.001, k * H);
    },
  };
}

// w: the yard batch's adder (world space). Returns { set(slotState), update(dt, time), setDay(k) }.
export function buildBandit(scene, w) {
  const mats = { iron: toon(PAL.coal, { rim: 1.5 }), bone: toon(PAL.bone, { mottle: 0.2 }), ink: toon(PAL.ink) };
  const cab = (MORGUE.bandit.kind === 'solid' ? solidCabinet : frameCabinet)(scene, w, mats);
  const x0 = MORGUE.bandit.x, { WY, RR, RZ } = cab;

  // --- the moving parts ---
  const tex = drawSymbols();
  const reelMat = new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, fog: true });
  const rg = reelGeo(RR, 0.27);
  const reels = [0.3, 0, -0.3].map((dx) => { const m = new THREE.Mesh(rg, reelMat); m.position.set(x0 + dx, WY, RZ); m.name = 'slot-reel'; scene.add(m); return m; });
  // the lever on the machine's right side (as you face it: -x), pivoting on a hub; pulled, its knob comes toward you
  const lever = new THREE.Group();
  lever.position.set(...cab.lever);
  lever.name = 'slot-lever';
  lever.add(part(new THREE.CylinderGeometry(0.07, 0.07, 0.08, 10).rotateZ(Math.PI / 2), mats.iron, { outline: 0.01 }));
  lever.add(part(new THREE.CylinderGeometry(0.022, 0.028, 0.62, 6), mats.iron, { pos: [-0.03, 0.31, 0], outline: 0.01 }));
  const knob = new THREE.Group();
  knob.position.set(-0.03, 0.68, 0);
  knob.add(part(new THREE.SphereGeometry(0.085, 10, 8), mats.bone, { scale: [1, 0.95, 1.05], outline: 0.01 }));
  knob.add(part(new THREE.SphereGeometry(0.05, 8, 6), mats.bone, { pos: [0, -0.06, -0.02], scale: [1, 0.7, 1], outline: 0 })); // the jaw
  for (const s of [-1, 1]) knob.add(part(new THREE.SphereGeometry(0.024, 6, 4), mats.ink, { pos: [s * 0.032, 0.005, -0.075], outline: 0 }));
  lever.add(knob);
  const haloMat = GLOW.clone(); // drawn from inside, it rings the knob instead of washing over it
  haloMat.side = THREE.BackSide;
  const halo = new THREE.Mesh(new THREE.SphereGeometry(0.12, 12, 8), haloMat);
  halo.position.copy(knob.position);
  halo.visible = false;
  lever.add(halo);
  scene.add(lever);
  const ring = glowRing(MORGUE.bandit, cab.glowZ);
  scene.add(ring);
  let glow = 0; // 0..1, eased toward the aim
  // the bulbs: one mesh, its colors written per frame (chasing while it spins, all flashing on a win)
  const bulbGeos = cab.bulbs.map(([bx, by, bz, r]) => new THREE.SphereGeometry(r, 6, 4).translate(bx, by, bz));
  const bulbGeo = mergeGeometries(bulbGeos);
  const bulbCol = new Float32Array(bulbGeo.attributes.position.count * 3);
  bulbGeo.setAttribute('color', new THREE.BufferAttribute(bulbCol, 3));
  const bulbs = new THREE.Mesh(bulbGeo, new THREE.MeshBasicMaterial({ vertexColors: true, fog: true }));
  bulbs.name = 'slot-bulbs';
  scene.add(bulbs);
  const counts = bulbGeos.map((g) => g.attributes.position.count);
  const setBulb = (i, k) => { // k: 0 dark .. 1 lit
    let o = 0; for (let j = 0; j < i; j++) o += counts[j];
    for (let v = 0; v < counts[i]; v++) bulbCol.set([0.25 + 0.95 * k, 0.12 + 0.68 * k, 0.06 + 0.3 * k], (o + v) * 3);
  };

  // --- the spin, played from the host's state ---
  const angleOf = (j) => ((j + 0.5) / N) * TAU; // where symbol j sits on its reel
  const phi = [0, 0, 0], from = [0, 0, 0];      // reel turn: symbol j faces the hall at phi = -angleOf(j)
  let seen = null, out = 0, t0 = -99, now = 0;
  const settle = (j) => { for (let i = 0; i < 3; i++) phi[i] = -angleOf(j); };
  settle(0);
  return {
    // slot = [spin count, SLOT index, seconds since the lever]
    set(slot) {
      if (!slot) return;
      const [n, o, el] = slot;
      if (seen === null) { seen = n; out = o; if (el >= TUNING.slotSpin) settle(o); else t0 = now - el; return; }
      if (n === seen) return;
      seen = n; out = o; t0 = now - Math.min(el, 0.3);
      for (let i = 0; i < 3; i++) from[i] = ((phi[i] % TAU) + TAU) % TAU - TAU; // in (-2pi, 0]
    },
    setDay(k) { reelMat.color.setScalar(0.72 + 0.28 * k); }, // the reels are lit from inside: a little dimmer at night
    // the outline glow: on while this screen's digger aims at the machine and E would pull the lever
    aim(on) { this.aimed = !!on; },
    aimed: false,
    update(dt, time) {
      now = time;
      const T = TUNING.slotSpin, e = time - t0, spinning = e >= 0 && e < T;
      for (let i = 0; i < 3; i++) {
        const stop = STOPS[i] * T;
        const end = -angleOf(out) - TAU * (3 + i);
        if (e >= 0 && e < stop) { const u = e / stop; phi[i] = from[i] + (end - from[i]) * (1 - Math.pow(1 - u, 2.2)); }
        else if (e >= stop && e < stop + 0.35) { const v = (e - stop) / 0.35; phi[i] = end + Math.sin(v * Math.PI * 2) * 0.06 * (1 - v); } // a little clunk back
        else if (e >= stop + 0.35 || e < 0) phi[i] = end;
        reels[i].rotation.x = phi[i];
      }
      // the lever: yanked down in 0.15 s, back up in 0.5 s
      const pull = e < 0 ? 0 : e < 0.15 ? e / 0.15 : e < 0.65 ? 1 - (e - 0.15) / 0.5 : 0;
      lever.rotation.x = -1.0 * Math.sin((pull * Math.PI) / 2);
      cab.mouth(e, T);
      // the glow: fades in and out in about 0.15 s, breathing a little while on
      glow += ((this.aimed ? 1 : 0) - glow) * Math.min(1, dt * 12);
      ring.visible = halo.visible = glow > 0.02;
      GLOW.opacity = haloMat.opacity = glow * (0.55 + 0.25 * Math.sin(time * 5));
      // the bulbs
      const nb = cab.bulbs.length, won = e >= T && e < T + 1.4;
      for (let i = 0; i < nb; i++) {
        let k;
        if (spinning) k = (Math.floor(time * 14) + i) % 3 === 0 ? 1 : 0.15;
        else if (won) k = Math.floor(time * 8) % 2 ? 1 : 0.2;
        else if (this.aimed) k = 0.85 + 0.15 * Math.sin(time * 5);
        else k = 0.55 + 0.25 * Math.sin(time * 1.6 + i * 1.3);
        setBulb(i, k);
      }
      bulbs.geometry.attributes.color.needsUpdate = true;
    },
  };
}
