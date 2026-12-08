import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Batch, MAT, G, M, paintBox } from './models/environment.js';
import { spec, P, paintMat, paintAttrs, glowSprites } from '../shaders/paint-env.js';
import { lampsOn, toon, LIGHTING_C, day3 } from '../shaders/toon.js';
import { part } from './models/common.js';
import { PAL } from './palette.js';
import { rng } from '../shared/rng.js';
import { MORGUE, OUTFITS, RITES, morgueBoxes, TRAPS, FENCE_SECTIONS, FENCE_HP, fenceSectionAt } from '../shared/layout.js';
import { drawCharm } from './models/charms.js';
import { buildClerk } from './clerks.js';
import { buildShafts } from './shafts.js';
import { buildBandit } from './bandit.js';

// The morgue and what the night does to the yard.
// The morgue's walls, floor and furniture go into the yard's static Batch (no draw calls of their own). The roof is
// a mesh of its own so it can hide while a third-person camera follows you indoors. All lettering (the two signs
// and the name tags on the board) is drawn into one canvas at runtime and shown by one mesh.

const I = new THREE.Matrix4();

// batch: the yard's static Batch. Returns { roof, setDay(k) }.
export function buildMorgue(scene, batch) {
  let boardMat = null, costumeMat = null; // the jobs board's chalk and the costumes, dimmed at night
  const Mg = MORGUE, R = rng(4711), w = batch.sub(I);
  const plaster = spec('#6a5a72', { pat: P.planks, p1: 0.3, rim: 0.8 }), floor = spec(PAL.woodLight, { pat: P.planks, p1: 0.35 });
  const cx = (Mg.x0 + Mg.x1) / 2, cz = (Mg.z0 + Mg.z1) / 2, wd = Mg.x1 - Mg.x0, dp = Mg.z1 - Mg.z0;
  // walls (the colliders' own boxes), with a slight crooked lean
  for (const b of morgueBoxes(false)) w(G.box, plaster, M(b.c, [0, 0, R.range(-0.012, 0.012)], [b.h[0] * 2, b.h[1] * 2, b.h[2] * 2]), 0.014);
  // corner posts, posts along the long walls, and a beam along their tops
  // (posts stand clear of the door and the hatch: none in an opening)
  const clear = (x, z) => !((z === Mg.z1 && x > Mg.hatch[0] - 0.3 && x < Mg.hatch[1] + 0.3) || (z === Mg.z0 && x > Mg.door[0] - 0.3 && x < Mg.door[1] + 0.3));
  for (const x of [Mg.x0, Mg.x1, -6.5, 6.5, 8.6]) for (const z of [Mg.z0, Mg.z1]) if (clear(x, z) && !(x === 8.6 && z === Mg.z0)) w(G.box, MAT.woodDark, M([x, Mg.h / 2, z], [0, 0, R.range(-0.03, 0.03)], [0.22, Mg.h + 0.1, 0.22]), 0.016);
  for (const z of [Mg.z0, Mg.z1]) w(G.box, MAT.boardDark, M([cx, Mg.h - 0.06, z], [0, 0, 0.01], [wd + 0.3, 0.14, 0.3]), 0.016);
  w(G.box, floor, M([cx, 0.012, cz], [0, 0, 0], [wd, 0.024, dp]), 0);
  // tie beams across the hall
  for (const x of [-9.8, -6.5, -3.2, 3.2, 6.5, 9.8]) w(G.box, MAT.boardDark, M([x, Mg.h - 0.2, cz], [0, 0, 0], [0.16, 0.16, dp]), 0.012);
  // door frame with a little skull over it, and a stone step
  const dc = (Mg.door[0] + Mg.door[1]) / 2, dw = Mg.door[1] - Mg.door[0];
  for (const x of Mg.door) w(G.box, MAT.board, M([x, 1.1, Mg.z0], [0, 0, 0], [0.14, 2.2, 0.3]), 0.014);
  w(G.box, MAT.board, M([dc, 2.25, Mg.z0], [0, 0, 0.03], [dw + 0.3, 0.16, 0.32]), 0.014);
  w(G.sph, MAT.skull2, M([dc, 2.45, Mg.z0 - 0.18], [0, Math.PI, 0], [0.13, 0.14, 0.07]), 0.012);
  w(G.box, MAT.stone, M([dc, 0.06, Mg.z0 - 0.45], [0, 0.03, 0], [dw, 0.12, 0.6]), 0.016);
  // the slot machine at intake (view/bandit.js): its cabinet goes into this batch
  const hc = Mg.bandit.x, solid = Mg.bandit.kind === 'solid';
  const bandit = buildBandit(scene, w);
  if (!solid) { // the hatch it is built round: a frame and a little awning outside, the sill through the wall
    const hw = Mg.hatch[1] - Mg.hatch[0], hm = (Mg.hatch[0] + Mg.hatch[1]) / 2;
    for (const x of Mg.hatch) w(G.box, MAT.board, M([x, 1.45, Mg.z1 + 0.06], [0, 0, 0], [0.12, 1.2, 0.24]), 0.014);
    w(G.box, MAT.boardLight, M([hm, Mg.hatchSill, Mg.z1], [0, 0, 0], [hw + 0.2, 0.08, 0.5]), 0.014);
    w(G.box, MAT.shingle, M([hm, 2.2, Mg.z1 + 0.5], [0.45, 0, 0], [hw + 0.6, 0.06, 1.0]), 0.014);
  }
  // warm windows
  const glass = spec(PAL.amber, { pat: P.window, p1: 0.33, p2: 0.33 });
  // a window on both faces of a wall: (x, z) on the wall's center line, (nx, nz) its outward normal
  const off = Mg.t + 0.03;
  const win = (x, z, nx, nz) => {
    const tilt = R.range(-0.06, 0.06), ry = Math.atan2(nx, nz);
    for (const s of [1, -1]) w(paintBox(0.66, 0.66, 0.07), glass, M([x + nx * off * s, 1.7, z + nz * off * s], [0, ry, tilt]), 0.012);
  };
  for (const [x, z, nx, nz] of Mg.wins) win(x, z, nx, nz); // south wall either side of the door, north wall, the office end

  // --- the stations, in the order a body goes through them ---
  const slab = spec('#9a93ad', { pat: P.stone }), cloth = spec('#d9cbb0', { pat: P.stripes, p1: 3 });
  const legs = (st, h, mat = MAT.iron, t = 0.07) => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) w(G.box, mat, M([st.x + sx * (st.hx - 0.1), h / 2, st.z + sz * (st.hz - 0.08)], [0, 0, 0], [t, h, t]), 0.01);
  };
  // 1 intake: a stone slab on iron legs under the hatch
  const tb = Mg.table;
  w(G.box, slab, M([tb.x, tb.top - 0.05, tb.z], [0, 0, 0], [tb.hx * 2, 0.1, tb.hz * 2]), 0.016);
  legs(tb, tb.top - 0.1);
  // 2 registry: a long clerk's counter with a panelled front; the ledger, an inkwell and a quill at the back edge
  const dk = Mg.desk;
  w(G.box, MAT.board, M([dk.x, dk.top - 0.04, dk.z], [0, 0, 0], [dk.hx * 2 + 0.1, 0.08, dk.hz * 2 + 0.08]), 0.016);
  w(paintBox(dk.hx * 2, dk.top - 0.08, 0.06), spec('#4a3550', { pat: P.door, p1: dk.hx, p2: (dk.top - 0.08) / 2 }), M([dk.x, (dk.top - 0.08) / 2, dk.z - dk.hz + 0.03]), 0.012);
  for (const sx of [-1, 1]) w(G.box, MAT.boardDark, M([dk.x + sx * (dk.hx - 0.05), (dk.top - 0.08) / 2, dk.z], [0, 0, 0], [0.08, dk.top - 0.08, dk.hz * 2]), 0.012);
  for (let i = 0; i < 3; i++) w(G.box, spec(i % 2 ? '#3d2e5a' : '#7a2e3a'), M([dk.x + dk.hx + 0.35, 0.05 + i * 0.09, dk.z], [0, 0.3 * i - 0.2, 0], [0.42, 0.08, 0.3]), 0.008); // old ledgers on the floor
  w(G.cyl6, MAT.iron, M([dk.x - dk.hx + 0.15, dk.top + 0.05, dk.z + dk.hz - 0.1], [0, 0, 0], [0.05, 0.1, 0.05]), 0.008); // inkwell
  w(G.cone4, MAT.bone, M([dk.x - dk.hx + 0.2, dk.top + 0.22, dk.z + dk.hz - 0.12], [0, 0, -0.35], [0.03, 0.32, 0.01]), 0); // quill
  // a pigeonhole cabinet for the tags on the wall behind the counter
  w(G.box, MAT.boardDark, M([dk.x, 1.75, Mg.z1 - 0.2], [0, 0, 0], [1.6, 0.7, 0.22]), 0.014);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 2; j++) w(G.box, spec('#e9dcc0'), M([dk.x - 0.6 + i * 0.4, 1.6 + j * 0.3, Mg.z1 - 0.31], [0, 0, 0], [0.22, 0.12, 0.02]), 0);
  // 3 dressing: a table with a striped cloth, a tall mirror behind it, the outfits on show on the west wall
  const dr = Mg.dress;
  w(G.box, MAT.boardLight, M([dr.x, dr.top - 0.05, dr.z], [0, 0, 0], [dr.hx * 2, 0.1, dr.hz * 2]), 0.016);
  w(G.box, cloth, M([dr.x, dr.top - 0.18, dr.z - dr.hz - 0.01], [0, 0, 0], [dr.hx * 2, 0.28, 0.02]), 0);
  legs(dr, dr.top - 0.1, MAT.woodDark, 0.09);
  w(G.box, MAT.woodDark, M([dr.x, 1.55, Mg.z1 - 0.16], [0, 0, 0], [0.9, 1.5, 0.08]), 0.014);
  w(G.box, spec('#b9c4d6', { rim: 1.6 }), M([dr.x, 1.55, Mg.z1 - 0.21], [0, 0, 0], [0.72, 1.32, 0.02]), 0);
  const Rk = Mg.rack, rz = Rk.z0 + ((OUTFITS.length - 1) * Rk.dz) / 2;
  w(G.cyl6, MAT.iron, M([Rk.x + 0.2, Rk.y + 0.42, rz], [Math.PI / 2, 0, 0], [0.025, OUTFITS.length * Rk.dz + 0.3, 0.025]), 0.008);
  // The costumes on show, one per outfit, on wooden hangers along the rail, each with its name on a card: painted the
  // way the outfit looks on a body (uSuit in chars/material.js), so what hangs here is what the body will wear. One
  // canvas holds all five; each costume is a cut-out facing into the hall, spaced so none overlaps the next.
  {
    const CW = 220, CH = 470, cv = document.createElement('canvas'); cv.width = CW * OUTFITS.length; cv.height = CH;
    const g = cv.getContext('2d'), INK = '#120d1a';
    const shape = (x0, path, fill) => { g.save(); g.translate(x0, 0); g.beginPath(); path(g); g.closePath(); g.fillStyle = fill; g.fill(); g.lineWidth = 6; g.strokeStyle = INK; g.stroke(); g.restore(); };
    const clipTo = (x0, path, draw) => { g.save(); g.translate(x0, 0); g.beginPath(); path(g); g.closePath(); g.clip(); draw(); g.restore(); };
    // a shirt/jacket body with sleeves; long: down to the knees; skirt: a gown flaring to the floor
    const top = (g2, long = false) => { g2.moveTo(70, 40); g2.lineTo(150, 40); g2.lineTo(205, 70); g2.lineTo(200, 190); g2.lineTo(168, 190); g2.lineTo(165, long ? 300 : 230); g2.lineTo(55, long ? 300 : 230); g2.lineTo(52, 190); g2.lineTo(20, 190); g2.lineTo(15, 70); };
    const trousers = (g2) => { g2.moveTo(62, 228); g2.lineTo(158, 228); g2.lineTo(168, 430); g2.lineTo(118, 430); g2.lineTo(110, 300); g2.lineTo(102, 430); g2.lineTo(52, 430); };
    const gown = (g2) => { g2.moveTo(75, 40); g2.lineTo(145, 40); g2.lineTo(165, 150); g2.lineTo(210, 440); g2.lineTo(10, 440); g2.lineTo(55, 150); };
    const dot = (x, y, r, c) => { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = c; g.fill(); };
    OUTFITS.forEach((o, i) => {
      const x0 = i * CW;
      if (o.id === 'tux') { // black jacket with tails, a white shirt front in a V, a red bow tie, buttons
        shape(x0, (q) => { q.moveTo(95, 290); q.lineTo(60, 400); q.lineTo(108, 300); }, '#1c1822');
        shape(x0, (q) => { q.moveTo(125, 290); q.lineTo(160, 400); q.lineTo(112, 300); }, '#1c1822');
        shape(x0, (q) => top(q), '#1c1822');
        shape(x0, (q) => { q.moveTo(82, 40); q.lineTo(138, 40); q.lineTo(110, 200); }, '#f2eee6');
        shape(x0, (q) => { q.moveTo(86, 46); q.lineTo(110, 58); q.lineTo(86, 70); }, '#a01c34');
        shape(x0, (q) => { q.moveTo(134, 46); q.lineTo(110, 58); q.lineTo(134, 70); }, '#a01c34');
        for (let k = 0; k < 3; k++) dot(x0 + 110, 110 + k * 30, 6, '#120d1a');
      } else if (o.id === 'sailor') { // white blouse, a navy square collar with a white stripe, a red knot, navy trousers
        shape(x0, (q) => trousers(q), '#2c3e70');
        shape(x0, (q) => top(q), '#f2eee2');
        shape(x0, (q) => { q.moveTo(52, 40); q.lineTo(168, 40); q.lineTo(168, 95); q.lineTo(110, 150); q.lineTo(52, 95); }, '#2c3e70');
        g.strokeStyle = '#f2eee2'; g.lineWidth = 6; g.beginPath(); g.moveTo(x0 + 62, 50); g.lineTo(x0 + 62, 90); g.lineTo(x0 + 110, 136); g.lineTo(x0 + 158, 90); g.lineTo(x0 + 158, 50); g.stroke();
        shape(x0, (q) => { q.moveTo(96, 140); q.lineTo(124, 140); q.lineTo(118, 175); q.lineTo(102, 175); }, '#c8343a');
        clipTo(x0, (q) => top(q), () => { g.fillStyle = '#2c3e70'; g.fillRect(0, 205, CW, 30); });
      } else if (o.id === 'clown') { // a baggy white smock with big red, yellow and blue polka dots, a ruff, pompom buttons
        shape(x0, (q) => top(q, true), '#f4efe4');
        clipTo(x0, (q) => top(q, true), () => { const cs = ['#d8433a', '#f0c23a', '#3a6fd0']; let n = 0; for (let y = 80; y < 300; y += 46) for (let x = 10 + (y % 92 ? 23 : 0); x < 220; x += 46) dot(x, y, 13, cs[n++ % 3]); });
        shape(x0, (q) => { for (let k = 0; k <= 10; k++) { const a = Math.PI * (k / 10); q.lineTo(110 - Math.cos(a) * 70, 36 + Math.sin(a) * 26 + (k % 2) * 8); } }, '#fbf8f2');
        for (let k = 0; k < 3; k++) dot(x0 + 110, 120 + k * 55, 14, '#d8433a');
      } else if (o.id === 'gown') { // a long purple gown in folds, a lace neckline, a pale sash
        shape(x0, (q) => gown(q), '#6b3a7a');
        clipTo(x0, (q) => gown(q), () => {
          g.strokeStyle = 'rgba(30,10,40,0.45)'; g.lineWidth = 5;
          for (let k = -3; k <= 3; k++) { g.beginPath(); g.moveTo(110 + k * 8, 170); g.lineTo(110 + k * 30, 440); g.stroke(); }
          g.fillStyle = '#e9d9f0'; g.fillRect(0, 150, CW, 22);
        });
        for (let k = 0; k < 6; k++) dot(x0 + 80 + k * 12, 46, 7, '#efe4f4');
      } else { // pajamas: cream and blue stripes, a collar, buttons, and the trousers
        const stripes = () => { for (let x = 0; x < CW; x += 26) { g.fillStyle = '#5d6f8c'; g.fillRect(x, 0, 12, CH); } };
        shape(x0, (q) => trousers(q), '#e8e2d4'); clipTo(x0, (q) => trousers(q), stripes);
        shape(x0, (q) => top(q), '#e8e2d4'); clipTo(x0, (q) => top(q), stripes);
        shape(x0, (q) => { q.moveTo(80, 40); q.lineTo(110, 78); q.lineTo(140, 40); }, '#5d6f8c');
        for (let k = 0; k < 4; k++) dot(x0 + 110, 100 + k * 32, 6, '#f6f2e8');
        g.save(); g.translate(x0, 0); g.lineWidth = 6; g.strokeStyle = INK; g.beginPath(); top(g); g.closePath(); g.stroke(); g.restore();
      }
      // the hanger's name card at the bottom of the cell
      g.fillStyle = '#e9dcbc'; g.fillRect(x0 + 30, CH - 40, CW - 60, 34); g.strokeStyle = '#6a4a52'; g.lineWidth = 3; g.strokeRect(x0 + 30, CH - 40, CW - 60, 34);
      g.fillStyle = '#231d33'; g.font = 'bold 22px Georgia, serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(o.label, x0 + CW / 2, CH - 23, CW - 70);
    });
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const mat = new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, side: THREE.DoubleSide, fog: true });
    costumeMat = mat;
    const geos = [], gw = 0.4, gh = gw * CH / CW;
    OUTFITS.forEach((o, i) => {
      const z = Rk.z0 + i * Rk.dz, x = Rk.x + 0.22, topY = Rk.y + 0.36;
      // hook and wooden hanger (static)
      w(G.tube6, MAT.iron, M([x, Rk.y + 0.4, z], [0, 0, 0], [0.01, 0.08, 0.01]), 0);
      for (const sgn of [-1, 1]) w(G.box, MAT.boardLight, M([x, topY - 0.02, z + sgn * 0.09], [sgn * -0.42, 0, 0], [0.025, 0.025, 0.22]), 0.006);
      const pg = new THREE.PlaneGeometry(gw, gh);
      const uv = pg.attributes.uv;
      for (let k = 0; k < uv.count; k++) uv.setX(k, (i + uv.getX(k)) / OUTFITS.length);
      pg.rotateY(Math.PI / 2).translate(x, topY - gh / 2 + 0.04, z);
      geos.push(pg);
    });
    const costumes = new THREE.Mesh(mergeGeometries(geos), mat);
    costumes.name = 'costumes';
    scene.add(costumes);
  }
  // 5 the stock table: the end of the belt. Coffins built in the workshop ride in through a slot in the south wall
  // (a dark rubber-flap curtain, a hood outside) on rollers across the table top.
  const sk = Mg.stock, bs = Mg.beltSlot, bw = bs.x1 - bs.x0, bc = (bs.x0 + bs.x1) / 2;
  w(G.box, MAT.woodDark, M([sk.x, sk.top - 0.06, sk.z], [0, 0, 0], [sk.hx * 2, 0.08, sk.hz * 2]), 0.016);
  legs(sk, sk.top - 0.1, MAT.woodDark, 0.1);
  for (let i = 0; i < 9; i++) w(G.cyl6, MAT.iron, M([sk.x, sk.top - 0.005, sk.z - sk.hz + 0.08 + i * ((sk.hz * 2 - 0.16) / 8)], [0, 0, Math.PI / 2], [0.035, sk.hx * 2 - 0.1, 0.035]), 0); // rollers
  for (const sx of [-1, 1]) w(G.box, MAT.iron, M([sk.x + sx * (sk.hx - 0.02), sk.top + 0.03, sk.z], [0, 0, 0], [0.04, 0.08, sk.hz * 2]), 0); // side rails
  for (let i = 0; i < 7; i++) w(G.box, spec('#140f1c'), M([bs.x0 + 0.21 + i * ((bw - 0.42) / 6), (bs.y0 + bs.y1) / 2, Mg.z0 - 0.02], [0, 0, (i % 2 ? 1 : -1) * 0.04], [bw / 7 - 0.02, bs.y1 - bs.y0, 0.02]), 0); // rubber flaps
  w(G.box, MAT.board, M([bc, bs.y1 + 0.06, Mg.z0], [0, 0, 0], [bw + 0.3, 0.12, 0.3]), 0.012); // the slot's frame
  for (const x of [bs.x0, bs.x1]) w(G.box, MAT.board, M([x, (bs.y0 + bs.y1) / 2, Mg.z0], [0, 0, 0], [0.1, bs.y1 - bs.y0 + 0.1, 0.3]), 0.012);
  w(G.box, MAT.boardDark, M([bc, (bs.y1 + 0.1) / 2, Mg.z0 - Mg.t - 0.55], [0, 0, 0], [bw + 0.12, bs.y1 + 0.1, 1.1]), 0.014); // the hood outside
  w(G.box, MAT.boardDark, M([bc, bs.y1 + 0.16, Mg.z0 - Mg.t - 0.57], [0.18, 0, 0], [bw + 0.3, 0.06, 1.25]), 0.014); // its little roof
  // the workshop doorway in the west wall: an open frame with a lintel (the workbench stands just outside, under an awning)
  const sd = Mg.workshopDoor, sdc = (sd[0] + sd[1]) / 2, sdw = sd[1] - sd[0];
  for (const z of sd) w(G.box, MAT.board, M([Mg.x0, 1.15, z], [0, 0, 0], [0.3, 2.3, 0.14]), 0.012);
  w(G.box, MAT.board, M([Mg.x0, 2.36, sdc], [0, 0, 0], [0.32, 0.14, sdw + 0.3]), 0.012);
  w(G.box, MAT.stone, M([Mg.x0 - 0.35, 0.05, sdc], [0, 0, 0], [0.6, 0.1, sdw]), 0.012); // a step
  // 5 the chapel corner by the south wall: a draped bier, two tall candles at its ends, the charm board on the wall
  // (the charms themselves are painted on a quad below, with the signs' material)
  const cp = Mg.chapel, rk = Mg.charmRack;
  w(G.box, LIGHTING_C ? MAT.boardDark : MAT.woodDark, M([cp.x, cp.top - 0.05, cp.z], [0, 0, 0], [cp.hx * 2, 0.1, cp.hz * 2]), 0.016);
  w(G.box, spec('#4a2a5a', { pat: P.stripes, p1: 3 }), M([cp.x, cp.top - 0.2, cp.z + cp.hz + 0.01], [0, 0, 0], [cp.hx * 2, 0.3, 0.02]), 0);
  legs(cp, cp.top - 0.1, MAT.woodDark, 0.09);
  for (const sx of [-1, 1]) {
    w(G.cyl6, MAT.iron, M([cp.x + sx * (cp.hx + 0.28), 0.55, cp.z + 0.1], [0, 0, 0], [0.03, 1.1, 0.03]), 0.008);
    w(G.cyl6, spec('#efe6d0'), M([cp.x + sx * (cp.hx + 0.28), 1.2, cp.z + 0.1], [0, 0, 0], [0.05, 0.22, 0.05]), 0.008);
  }
  w(G.box, MAT.boardDark, M([rk.x, rk.y, rk.z + 0.03], [0, 0, 0.02], [1.08, 0.38, 0.05]), 0.012);

  // the NO DELIVERY button: a striped plate on the north wall; its big red cap is a mesh of its own (setNoDelivery)
  const nb = Mg.noDelivery, wallIn = Mg.z1 - Mg.t;
  w(G.box, spec('#e0b83a', { pat: P.stripes, p1: 7 }), M([nb.x, nb.y, wallIn - 0.025], [0, 0, 0.785], [0.6, 0.6, 0.05]), 0.012);
  w(G.box, MAT.boardDark, M([nb.x, nb.y, wallIn - 0.055], [0, 0, 0], [0.5, 0.5, 0.02]), 0);

  // the two hand-in windows in the office end of the south wall: a shuttered hatch with a frame, a counter, a bell
  for (const wd of Object.values(Mg.windows)) {
    w(G.box, MAT.boardDark, M([wd.x, 1.5, Mg.z0 + Mg.t + 0.01], [0, 0, 0], [1.0, 0.9, 0.02]), 0);                       // the booth behind (the shutter slides: below)
    for (const sx of [-1, 1]) w(G.box, MAT.board, M([wd.x + sx * 0.55, 1.45, Mg.z0 + Mg.t + 0.05], [0, 0, 0], [0.1, 1.1, 0.08]), 0.01);
    w(G.box, MAT.board, M([wd.x, 2.02, Mg.z0 + Mg.t + 0.05], [0, 0, 0], [1.2, 0.1, 0.08]), 0.01);
    w(G.box, MAT.boardLight, M([wd.x, wd.top - 0.04, wd.z + 0.2], [0, 0, 0], [1.1, 0.08, 0.36]), 0.012);                // the counter
    w(G.box, MAT.boardDark, M([wd.x, (wd.top - 0.08) / 2, wd.z + 0.34], [0, 0, 0], [1.0, wd.top - 0.08, 0.06]), 0.01);
    w(G.sph, MAT.iron, M([wd.x + 0.38, wd.top + 0.05, wd.z + 0.25], [0, 0, 0], [0.07, 0.05, 0.07]), 0.008);           // the bell
  }

  // the clerk's office in the east end: crate of nails and boards, a desk with a lamp, filing cabinets, a bench
  const cr = Mg.crate;
  w(G.box, MAT.board, M([cr.x, cr.hy, cr.z], [0, 0.1, 0], [cr.hx * 2, cr.hy * 2, cr.hz * 2]), 0.016);
  for (let i = 0; i < 3; i++) w(G.box, MAT.boardLight, M([cr.x - 0.05 + i * 0.04, cr.hy * 2 + 0.04 + i * 0.05, cr.z], [0, 0.3 - i * 0.25, 0], [1.1, 0.04, 0.16]), 0.01);
  for (let i = 0; i < 7; i++) w(G.cyl6, MAT.iron, M([cr.x + 0.28 - i * 0.07, cr.hy * 2 + 0.03, cr.z + 0.22], [0, 0, 1.45], [0.012, 0.13, 0.012]), 0);
  for (const o of Mg.office) {
    const [x, y, z] = o.c, [hx, hy, hz] = o.h;
    if (o.kind === 'desk') {
      w(G.box, MAT.board, M([x, hy * 2 - 0.04, z], [0, 0, 0], [hx * 2, 0.08, hz * 2]), 0.014);
      for (const sx of [-1, 1]) w(G.box, MAT.boardDark, M([x + sx * (hx - 0.2), hy - 0.04, z], [0, 0, 0], [0.4, hy * 2 - 0.08, hz * 2 - 0.04]), 0.012);
      w(G.box, spec('#e9dcc0'), M([x - 0.2, hy * 2 + 0.01, z - 0.05], [0, 0.3, 0], [0.32, 0.01, 0.24]), 0);
      w(G.cyl6, MAT.iron, M([x + 0.55, hy * 2 + 0.12, z + 0.15], [0, 0, 0], [0.04, 0.24, 0.04]), 0);
      w(G.cone6, MAT.iron, M([x + 0.55, hy * 2 + 0.3, z + 0.15], [0, 0, 0.4], [0.14, 0.12, 0.14]), 0.008);
    } else if (o.kind === 'cabinet') {
      w(G.box, MAT.woodDark, M(o.c, [0, 0, R.range(-0.02, 0.02)], [hx * 2, hy * 2, hz * 2]), 0.014);
      for (let i = 0; i < 3; i++) w(G.box, MAT.boardLight, M([x - hx - 0.01, 0.3 + i * 0.45, z], [0, 0, 0], [0.02, 0.34, hz * 2 - 0.12]), 0);
    } else {
      w(G.box, MAT.board, M([x, hy * 2 - 0.04, z], [0, 0, 0], [hx * 2, 0.08, hz * 2]), 0.012);
      for (const sx of [-1, 1]) w(G.box, MAT.boardDark, M([x + sx * (hx - 0.12), hy - 0.04, z], [0, 0, 0], [0.08, hy * 2 - 0.08, hz * 2]), 0.01);
    }
  }
  // hanging lamps along the hall
  for (const [lx, lz] of Mg.lamps) {
    w(G.cyl6, MAT.iron, M([lx, Mg.h - 0.3, lz], [0, 0, 0], [0.012, 0.6, 0.012]), 0);
    w(G.cone6, MAT.iron, M([lx, Mg.h - 0.62, lz], [0, 0, 0], [0.2, 0.14, 0.2]), 0.01);
    w(G.sph, MAT.glass, M([lx, Mg.h - 0.72, lz], [0, 0, 0], 0.09), 0.01);
  }

  // roof: two crooked shingle slopes, a ridge beam, gable ends and two chimneys
  const roofB = new Batch(), rw = roofB.sub(I);
  for (const sz of [-1, 1]) rw(G.box, MAT.shingle, M([cx, Mg.h + 0.62, cz + sz * dp * 0.26], [sz * 0.4, 0, 0.006], [wd + 0.8, 0.12, dp * 0.62]), 0.016);
  rw(G.box, MAT.boardDark, M([cx, Mg.h + 1.2, cz], [Math.PI / 4, 0, 0.004], [wd + 0.9, 0.16, 0.16]), 0.016);
  for (const x of [Mg.x0, Mg.x1]) rw(G.box, plaster, M([x, Mg.h + 0.5, cz], [0, 0, 0], [0.1, 1.0, dp * 0.95]), 0.014);
  for (const x of [Mg.x1 - 2.4, Mg.x0 + 3.2]) rw(G.box, spec('#5a4a62', { pat: P.stone }), M([x, Mg.h + 1.1, cz + 1.0], [0, 0.1, 0.06], [0.45, 1.3, 0.45]), 0.016);
  const roof = new THREE.Group();
  roof.name = 'morgue-roof';
  roofB.build(roof);
  scene.add(roof);

  // lettering: one canvas, one sign per 128-pixel row: the two outside, then one over each station inside
  const SIGNS = [['MORGUE', 64], ['DELIVERIES', 60], ['INTAKE', 60], ['REGISTRY', 58], ['DRESSING', 58], ['WORKSHOP', 56], ['OFFICE', 60], ['CHAPEL', 60], ['LOST & FOUND', 52], ['POLICE!', 62], ['NO DELIVERY', 50]];
  const CW = 512, CH = 128 * SIGNS.length, canvas = document.createElement('canvas');
  canvas.width = CW; canvas.height = CH;
  const g = canvas.getContext('2d'), tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const quads = [];
  const quad = (px, py, pw, ph, wm, hm, m) => {
    const q = new THREE.PlaneGeometry(wm, hm), uv = q.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, (px + uv.getX(i) * pw) / CW, 1 - (py + (1 - uv.getY(i)) * ph) / CH);
    quads.push(q.applyMatrix4(m));
  };
  SIGNS.forEach(([text, font], i) => {
    const py = i * 128;
    g.fillStyle = '#2a2236'; g.fillRect(0, py, CW, 128);
    g.strokeStyle = '#6a4a52'; g.lineWidth = 10; g.strokeRect(5, py + 5, CW - 10, 118);
    g.fillStyle = '#f0c060'; g.font = `bold ${font}px Georgia, serif`; g.textAlign = 'center'; g.fillText(text, CW / 2, py + 64 + font * 0.34, CW - 40);
  });
  const signAt = (i, wm, m) => quad(0, i * 128, CW, 128, wm, wm / 4, m);
  signAt(0, 1.68, M([dc, 2.68, Mg.z0 - 0.2], [0, Math.PI, 0.04]));
  signAt(1, 2.1, M([hc, 2.58, Mg.z1 + 0.2], [0, 0, 0.04]));
  // inside: on the north wall over the stations (facing into the hall), the workshop's over its doorway
  const north = (x, tilt) => M([x, 2.45, Mg.z1 - 0.2], [0, Math.PI, tilt]);
  const intakeX = solid ? Mg.table.x : hc - 2.75; // over the solid machine's head, or on the wall beside the wide one
  signAt(2, 1.2, solid ? M([intakeX, 2.6, Mg.z1 - 0.2], [0, Math.PI, 0.03]) : north(intakeX, 0.03));
  signAt(3, 1.2, north(Mg.desk.x, -0.04));
  signAt(4, 1.2, north(Mg.dress.x + 1.25, 0.05));
  signAt(5, 1.3, M([Mg.x0 + 0.2, 2.65, sdc], [0, Math.PI / 2, -0.03]));
  signAt(6, 1.1, north(Mg.office[0].c[0], -0.02));
  signAt(7, 1.2, M([Mg.chapel.x, 2.45, Mg.z0 + 0.2], [0, 0, -0.04])); // on the south wall over the bier, facing into the hall
  signAt(8, 1.3, M([Mg.windows.lost.x, 2.4, Mg.z0 + 0.2], [0, 0, 0.03]));
  signAt(9, 1.2, M([Mg.windows.police.x, 2.4, Mg.z0 + 0.2], [0, 0, -0.03]));
  signAt(10, 1.2, M([Mg.noDelivery.x, Mg.noDelivery.y + 0.62, Mg.z1 - 0.2], [0, Math.PI, 0.03]));
  const textMat = new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, fog: true });
  const textMesh = new THREE.Mesh(mergeGeometries(quads), textMat);
  textMesh.name = 'morgue-text';
  scene.add(textMesh);

  const glow = glowSprites('#ffc070', Mg.lamps.length);
  for (const [lx, lz] of Mg.lamps) glow.add(new THREE.Vector3(lx, Mg.h - 0.72, lz), 2.2, 0.75);
  glow.mesh.visible = false;
  scene.add(glow.mesh);

  // the hatch counter: a square plate beside the DELIVERIES sign outside and the INTAKE sign inside, with the number
  // of bodies still waiting in the hearse (a dash while it is away). Same material settings as the signs, so it draws
  // with their shader. Repainted only when the number changes.
  const cc = document.createElement('canvas');
  cc.width = cc.height = 128;
  const cg = cc.getContext('2d'), ctex = new THREE.CanvasTexture(cc);
  ctex.colorSpace = THREE.SRGBColorSpace;
  const countMat = new THREE.MeshBasicMaterial({ map: ctex, alphaTest: 0.5, fog: true });
  const paintCount = (text) => {
    cg.fillStyle = '#2a2236'; cg.fillRect(0, 0, 128, 128);
    cg.strokeStyle = '#6a4a52'; cg.lineWidth = 10; cg.strokeRect(5, 5, 118, 118);
    cg.fillStyle = '#f0c060'; cg.textAlign = 'center';
    cg.font = 'bold 78px Georgia, serif'; cg.fillText(text, 64, 84);
    cg.font = 'bold 15px Georgia, serif'; cg.fillText('IN THE HEARSE', 64, 112);
    ctex.needsUpdate = true;
  };
  paintCount('-');
  // the charms on their board in the chapel: four discs painted on one strip, same material settings as the signs
  {
    const rc = document.createElement('canvas');
    rc.width = 512; rc.height = 128;
    const rg = rc.getContext('2d');
    RITES.forEach((r, i) => {
      const cx = 64 + i * 128;
      rg.fillStyle = '#efe6d0'; rg.beginPath(); rg.arc(cx, 64, 54, 0, Math.PI * 2); rg.fill();
      rg.strokeStyle = '#7a5f4a'; rg.lineWidth = 7; rg.beginPath(); rg.arc(cx, 64, 50, 0, Math.PI * 2); rg.stroke();
      drawCharm(rg, r.id, cx, 66, 78);
    });
    const rt = new THREE.CanvasTexture(rc);
    rt.colorSpace = THREE.SRGBColorSpace;
    const rack = new THREE.Mesh(new THREE.PlaneGeometry(1.0, 0.25), new THREE.MeshBasicMaterial({ map: rt, alphaTest: 0.5, fog: true }));
    rack.position.set(Mg.charmRack.x, Mg.charmRack.y, Mg.charmRack.z + 0.065);
    rack.name = 'charm-rack';
    scene.add(rack);
  }
  // The hand-in windows (see ringBell in game.js): a plank shutter that rolls up once the clerk has come, and behind it
  // a "portal" into their office (a swirl painted by portalMaterial: violet and teal for Lost & Found, flashing red and
  // blue for the police) with the clerk standing at the counter: one of our own kind, dressed for the job (clerks.js).
  // Beside each window a little card counts down: until it opens after the bell, until it shuts, or says ring / night.
  const slats = toon('#6a4a3a', { mottle: 0.6, color2: '#55392c', stripes: 9, axis: 0, stripeDuty: 0.2 });
  const card = () => {
    const c = document.createElement('canvas'); c.width = 256; c.height = 176;
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
    let shown = '';
    return {
      mat: new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.5, fog: true }),
      paint(top, big) {
        const key = top + '|' + big;
        if (key === shown) return;
        shown = key;
        const g = c.getContext('2d');
        g.fillStyle = '#e9dcbc'; g.fillRect(0, 0, 256, 176);
        g.strokeStyle = '#6a4a52'; g.lineWidth = 10; g.strokeRect(5, 5, 246, 166);
        g.fillStyle = '#231d33'; g.textAlign = 'center';
        g.font = 'bold 22px Georgia, serif'; g.fillText(top, 128, big ? 50 : 96, 226);
        if (big) { g.font = 'bold 84px Georgia, serif'; g.fillText(big, 128, 148); }
        tex.needsUpdate = true;
      },
    };
  };
  const windows = Object.entries(Mg.windows).map(([k, wd]) => {
    const police = k === 'police';
    const portal = new THREE.Mesh(new THREE.PlaneGeometry(0.9, 0.79), portalMaterial(police));
    portal.position.set(wd.x, 1.5, Mg.z0 + Mg.t + 0.022);
    const clerk = buildClerk(k, scene, wd.x, Mg.z0 + 0.04, 1.6); // back against the wall: feet behind the counter's front
    const shutter = part(new THREE.BoxGeometry(0.98, 0.88, 0.03), slats, { outline: 0.008 });
    shutter.position.set(wd.x, 1.5, Mg.z0 + Mg.t + 0.05);
    const cd = card(), plate = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.275), cd.mat);
    plate.position.set(wd.x - 0.9, 1.62, Mg.z0 + Mg.t + 0.03); // clear of the window's frame
    cd.paint('RING THE BELL', '');
    portal.name = shutter.name = plate.name = `window-${k}`;
    scene.add(portal, shutter, plate);
    return { k, portal, clerk, shutter, card: cd, open: 0, state: 0, mood: -1 };
  });
  // The jobs board: a school chalkboard on the south wall beside the door, the day's jobs written in chalk (drawn into a
  // canvas at runtime, with a little jitter and smudge so it reads as chalk), in a wooden frame with a chalk tray.
  {
    const c = document.createElement('canvas'); c.width = 1024; c.height = 560;
    const g = c.getContext('2d'), R2 = rng(808);
    g.fillStyle = '#23402f'; g.fillRect(0, 0, 1024, 560);
    for (let i = 0; i < 40; i++) { // old wiped-off chalk
      g.fillStyle = `rgba(230,235,220,${0.03 + R2() * 0.04})`;
      g.beginPath(); g.ellipse(R2() * 1024, R2() * 560, 60 + R2() * 160, 18 + R2() * 40, R2() * 3, 0, Math.PI * 2); g.fill();
    }
    const chalk = (text, x, y, size, col = '#eeeee4') => {
      g.font = `${size}px "Segoe Print", "Bradley Hand", "Comic Sans MS", cursive`;
      for (let k = 0; k < 3; k++) { g.fillStyle = col; g.globalAlpha = 0.45; g.fillText(text, x + (R2() - 0.5) * 2.5, y + (R2() - 0.5) * 2.5); }
      g.globalAlpha = 1;
    };
    chalk("TODAY'S JOBS", 330, 82, 64, '#f2e6a0');
    g.strokeStyle = 'rgba(242,230,160,0.7)'; g.lineWidth = 4; g.beginPath(); g.moveTo(320, 98); g.lineTo(720, 94); g.stroke();
    [['1.', 'Spin them in at the machine'], ['2.', 'Register  ·  Dress  ·  Bless'], ['3.', 'Build a coffin (workbench by the shed)'],
      ['4.', 'Into the coffin  ·  lid  ·  nails'], ['5.', 'Dig  ·  Bury  ·  Light the candles']]
      .forEach(([n, t], i) => { chalk(n, 70, 170 + i * 76, 44, '#f6b8b8'); chalk(t, 130, 170 + i * 76, 44); });
    chalk('Guard the gates at night!', 540, 535, 34, '#bfe6ff');
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    const bx = 1.9, by = 1.62, bz = Mg.z0 + Mg.t + 0.025, bw = 2.3, bh = bw * 560 / 1024;
    const board = new THREE.Mesh(new THREE.PlaneGeometry(bw, bh), new THREE.MeshBasicMaterial({ map: tex, fog: true }));
    board.position.set(bx, by, bz);
    board.name = 'jobs-board';
    scene.add(board);
    boardMat = board.material;
    // the frame and the chalk tray (static, in the yard's batch)
    for (const [x, y, sx, sy] of [[bx, by + bh / 2 + 0.04, bw + 0.16, 0.08], [bx, by - bh / 2 - 0.04, bw + 0.16, 0.08], [bx - bw / 2 - 0.04, by, 0.08, bh], [bx + bw / 2 + 0.04, by, 0.08, bh]])
      w(G.box, MAT.board, M([x, y, bz - 0.005], [0, 0, 0], [sx, sy, 0.05]), 0.01);
    w(G.box, MAT.boardDark, M([bx, by - bh / 2 - 0.1, bz + 0.05], [0, 0, 0], [bw * 0.9, 0.04, 0.1]), 0.008);
    w(G.box, spec('#f2f0e6'), M([bx + 0.5, by - bh / 2 - 0.065, bz + 0.05], [0, 0.4, 0], [0.09, 0.025, 0.025]), 0); // a stick of chalk
  }
  // the button's cap: pushed in and gone dark red while today's deliveries are off
  const capOn = toon('#7a1e1a', { mottle: 0.3 }), capOff = toon('#e0402e', { mottle: 0.3, rim: 1.3 });
  const cap = part(new THREE.CylinderGeometry(0.17, 0.2, 0.12, 20).rotateX(Math.PI / 2), capOff, { outline: 0.012 });
  const capZ = Mg.z1 - Mg.t - 0.12;
  cap.position.set(Mg.noDelivery.x, Mg.noDelivery.y, capZ);
  cap.name = 'no-delivery-button';
  scene.add(cap);
  const plate = new THREE.PlaneGeometry(0.5, 0.5);
  const counters = [
    M([hc + 1.35, 2.58, Mg.z1 + 0.2], [0, 0, -0.05]),              // outside, right of DELIVERIES
    M([intakeX + (solid ? 0.95 : -0.95), solid ? 2.55 : 2.45, Mg.z1 - 0.2], [0, Math.PI, 0.05]), // inside, beside INTAKE
  ].map((m) => { const c = new THREE.Mesh(plate, countMat); c.applyMatrix4(m); c.name = 'hatch-counter'; scene.add(c); return c; });
  let shown = null;
  const shafts = buildShafts(scene); // the sun's and the moon's beams in the hall's air

  return {
    roof,
    setDay(k) {
      shafts.setDay(k);
      bandit.setDay(k);
      glow.mesh.visible = lampsOn(k) > 0;
      if (LIGHTING_C) for (let i = 0; i < glow.count; i++) glow.set(i, day3(0.75, 0.75, 0.40, k), day3(1, 1, 0.65, k));
      textMat.color.setScalar(0.5 + 0.5 * k); // the paper is not a lamp: dimmer at night
      if (boardMat) boardMat.color.setScalar(0.42 + 0.48 * k); // the board too (chalk catches the lamplight)
      if (costumeMat) costumeMat.color.setScalar(0.45 + 0.5 * k);
      countMat.color.copy(textMat.color);
    },
    // n bodies in the hearse; parked: it is waiting at the hatch (away and empty shows a dash)
    setWaiting(n, parked) {
      const text = n || parked ? String(n) : '-';
      if (text !== shown) { shown = text; paintCount(text); }
    },
    counters,
    setSlot(slot) { bandit.set(slot); },
    aimBandit(on) { bandit.aim(on); }, // the machine's outline glow while this screen's digger aims at it // the slot machine: [spin count, SLOT index, seconds since the lever]
    setNoDelivery(on) { cap.material = on ? capOn : capOff; cap.position.z = capZ + (on ? 0.05 : 0); },
    // from the host's state: win = { lost: [0 shut | 1 bell rung | 2 open | 3 night, clerk 0 waiting | 1 pleased | 2 cross,
    // seconds to go], police: [...] }
    setWindows(win) {
      if (!win) return;
      for (const w of windows) {
        const [s, m, left] = win[w.k] || [0, 0, 0];
        w.state = s;
        if (m !== w.mood) { w.mood = m; w.clerk.setMood(m); }
        if (s === 3) w.card.paint('CLOSED TILL DAWN', '');
        else if (s === 1) w.card.paint('OPENS IN', String(left));
        else if (s === 2) w.card.paint('OPEN · CLOSES IN', String(left));
        else w.card.paint('RING THE BELL', '');
      }
    },
    // per frame: the shutter rolls up when open (and rattles while the clerk is on the way), the clerk steps up to the
    // counter, the portal swirls
    updateWindows(dt, time) {
      shafts.update(time);
      bandit.update(dt, time);
      for (const w of windows) {
        w.open += ((w.state === 2 ? 1 : 0) - w.open) * Math.min(1, dt * 3);
        const rattle = w.state === 1 ? Math.sin(time * 40) * 0.006 : 0;
        w.shutter.position.y = 1.5 + w.open * 0.86 + rattle;
        w.portal.material.uniforms.uT.value = time;
        w.portal.visible = w.open > 0.02;
        w.clerk.update(dt, time, Math.max(0, (w.open - 0.4) / 0.6)); // hidden while the shutter is down
      }
    },

  };
}

// Bear traps (armed / sprung / broken) and the fence as the night left it.
// fence: { bars: { mesh, mats }, rails: { mesh, mats } } from buildWorld (instanced; mats are the intact matrices).
// Returns { set(state) } fed with the host's state every snapshot.
export function buildYardDamage(scene, fence) {
  const teeth = spec('#b8b3c4');
  // one geometry per trap state, drawn instanced: three draw calls for all the traps
  const looks = ['armed', 'sprung', 'broken'].map((kind, ki) => {
    const b = new Batch(), w = b.sub(I), R = rng(500 + ki);
    w(G.cyl6, MAT.iron, M([0, 0.03, 0], [kind === 'broken' ? 0.25 : 0, 0, 0], [0.24, 0.05, 0.24]), 0);
    for (const side of [-1, 1]) for (let i = 0; i < 7; i++) {
      if (kind === 'broken' && i % 2) continue; // half the jaw is gone
      const a = (i / 6) * Math.PI, r = 0.3, sprung = kind === 'sprung';
      const pos = sprung ? [Math.cos(a) * r, 0.05 + Math.sin(a) * r, side * 0.02] : [Math.cos(a) * r, 0.06, side * Math.sin(a) * r];
      if (kind === 'broken') { pos[0] += R.range(-0.25, 0.25); pos[2] += R.range(-0.25, 0.25); }
      w(G.box, MAT.iron, M(pos, sprung ? [0, 0, a + Math.PI / 2] : [0, -side * a, 0], [0.03, 0.03, 0.09]), 0);
      if (i % 2 === 0) w(G.cone4, teeth, M([pos[0], pos[1] + (sprung ? 0 : 0.05), pos[2] - (sprung ? 0 : side * 0.03)], sprung ? [0, 0, a + Math.PI] : [0, 0, 0], [0.02, 0.06, 0.02]), 0);
    }
    const m = new THREE.InstancedMesh(mergeGeometries(b.geos), paintMat(), TRAPS.length);
    m.count = 0;
    m.frustumCulled = false;
    m.name = 'traps-' + kind;
    scene.add(m);
    return m;
  });
  const trapAt = TRAPS.map(([x, z], i) => M([x, 0, z], [0, rng(900 + i)() * 6.3, 0]));
  let trapKey = '', fenceKey = '';

  const section = (m) => fenceSectionAt(m.elements[12], m.elements[14]);
  const bars = fence.bars.mats.map((base) => ({ base, sec: section(base) }));
  const rails = fence.rails.mats.map((base) => ({ base, sec: section(base) }));
  const tmp = new THREE.Matrix4(), tilt = new THREE.Matrix4(), none = new THREE.Matrix4().makeScale(0, 0, 0);

  return {
    set(st) {
      const tk = (st.traps || []).join(',');
      if (tk !== trapKey) {
        trapKey = tk;
        const n = [0, 0, 0];
        (st.traps || []).forEach((v, i) => { // v = snaps left * 2 + armed
          const k = v >> 1 <= 0 ? 2 : v & 1 ? 0 : 1;
          if (trapAt[i]) looks[k].setMatrixAt(n[k]++, trapAt[i]);
        });
        looks.forEach((m, k) => { m.count = n[k]; m.instanceMatrix.needsUpdate = true; });
      }
      const fk = (st.fence || []).join(',');
      if (!st.fence || fk === fenceKey) return;
      fenceKey = fk;
      // a worn section leans, the more the worse it is; a broken one lies flat, pushed in
      bars.forEach((p, i) => {
        const hp = p.sec >= 0 ? st.fence[p.sec] : FENCE_HP;
        if (hp >= FENCE_HP) tmp.copy(p.base);
        else {
          const f = FENCE_SECTIONS[p.sec], inward = -(Math.sign(f.at) || 1), jit = Math.sin(i * 12.9898) ** 2;
          const lean = inward * (hp <= 0 ? 1.42 + 0.12 * jit : (1 - hp / FENCE_HP) * 0.55 * jit);
          if (f.axis === 'z') tilt.makeRotationX(lean); else tilt.makeRotationZ(-lean);
          tmp.copy(p.base).multiply(tilt);
        }
        fence.bars.mesh.setMatrixAt(i, tmp);
      });
      rails.forEach((p, i) => fence.rails.mesh.setMatrixAt(i, p.sec >= 0 && st.fence[p.sec] <= 0 ? none : p.base));
      fence.bars.mesh.instanceMatrix.needsUpdate = true;
      fence.rails.mesh.instanceMatrix.needsUpdate = true;
    },
  };
}

// instanced rails for the fence (dark iron, no hull): returns the mesh for the given matrices
export function railMesh(mats) {
  const m = new THREE.InstancedMesh(paintAttrs(G.box.toNonIndexed(), MAT.iron), paintMat(), mats.length);
  mats.forEach((mat, i) => m.setMatrixAt(i, mat));
  m.frustumCulled = false;
  return m;
}

// The view through an open hand-in window: a swirling "portal" into the clerk's own office. Lost & Found swirls violet
// and teal with drifting sparkles; the police flash red and blue. One small ShaderMaterial (compiled in warmup.js).
export function portalMaterial(police) {
  return new THREE.ShaderMaterial({
    uniforms: { uT: { value: 0 }, uPolice: { value: police ? 1 : 0 } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform float uT, uPolice; varying vec2 vUv;
      void main() {
        vec2 p = (vUv - 0.5) * vec2(2.3, 2.0);
        float r = length(p), a = atan(p.y, p.x);
        float s = 0.5 + 0.5 * sin(a * 3.0 + r * 9.0 - uT * 2.6);
        vec3 c1 = mix(vec3(0.42, 0.22, 0.62), vec3(0.85, 0.15, 0.2), uPolice);
        vec3 c2 = mix(vec3(0.2, 0.62, 0.66), vec3(0.15, 0.3, 0.9), uPolice);
        if (uPolice > 0.5 && fract(uT * 1.3) > 0.5) { vec3 k = c1; c1 = c2; c2 = k; } // the lights on a police car
        vec3 col = mix(c1, c2, s) * (0.35 + 0.9 * smoothstep(1.4, 0.1, r));
        vec2 g = floor(p * 18.0 + vec2(uT * 2.0, -uT));
        float spark = step(0.97, fract(sin(dot(g, vec2(12.9898, 78.233))) * 43758.5453));
        col += spark * vec3(0.9, 0.85, 0.6) * (1.0 - uPolice * 0.5);
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }`,
  });
}
