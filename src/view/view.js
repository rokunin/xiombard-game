import * as THREE from 'three';
import { createSky } from '../shaders/sky.js';
import { buildCoffin, buildTruck } from './models.js';
import { buildNote } from './models/note.js';
import { createGhosts } from './ghost.js';
import { createStars } from './stars.js';
import { FACE_T } from '../chars/material.js';
// ?mood=0..3 shows every digger with that face (screenshots, tuning)
const MOOD_FORCED = (() => { const m = new URLSearchParams(location.search).get('mood'); return m === null ? null : +m; })();
import { buildOddity } from './models/oddities.js';
import { buildWorld } from './world.js';
import { createGraves } from './graves.js';
import { PLOTS, PLOT_HALF, insideMorgue, MORGUE, RITES } from '../shared/layout.js';
import { CP, crewRig } from '../shared/crew.js';
import { zombieRig } from '../shared/zombies.js';
import { corpseRig } from '../shared/corpses.js';
import { buildCrew } from './crew.js';
import { createViewmodel } from './viewmodel.js';
import { sfx } from '../audio.js';
import { isTouchDevice } from '../touch.js';
import { Post } from './post.js';
import { Sun } from './sun.js';
import { applyLightSet } from './lightset.js';
import { DAY, SUN, day3, dayColor, LIGHTING_C, GLOOM } from '../shaders/toon.js';

// Fog and sky horizon share this color (sRGB): a dark saturated violet, so distance reads as depth, not milk.
// FogExp2 at 0.0145 gives about 16% fog at 30 m, 50% at 57 m and 95% at 120 m.
const FOG_COLOR = '#353d70'; // lighter than the moonlit ground far away: distant figures read dark on light
const FOG_DENSITY = 0.0145;
// Day/night keys [night, dusk, day] for setDay; the night entries are the look above. By day only a light blue
// haze far away (the lighting concept: a clear golden afternoon under a turquoise sky).
// gloom (toon.js): a greyer mauve haze by day and a thicker one at every hour
// and at night a thick, dark fog over the yard: what is far fades away; the backdrop fades out completely but for the
// chapel on its hill, and the sky, the stars and the moon stand over it (backdrop.js: the fog caps)
const FOG_DAY = [GLOOM > 0.5 ? '#30354f' : FOG_COLOR, '#8a4e66', LIGHTING_C ? (GLOOM > 0.5 ? '#86707f' : '#bf8795') : '#cbe4ea'];
const FOG_DENSITY_DAY = [0.0125 + 0.024 * GLOOM, 0.0115 + 0.008 * GLOOM, (LIGHTING_C ? 0.0032 : 0.0026) + 0.0075 * GLOOM];
const SHADOW_DAY = ['#07040d', '#1a0c22', '#2a1f3c'];

const _q = new THREE.Quaternion(), _rgb = { r: 0, g: 0, b: 0 };
// the first-person eye sits this far ahead of the middle of the head (more and it comes too close to walls)
export const EYE_FWD = 0.05;

// The toe tag written at the registry desk: a card tied with a string to the right foot, with the name as it was
// written (right or wrong). The text is drawn into a canvas at runtime. The card hangs from its eyelet just past the
// tip of the foot and turns about the vertical toward the camera, so it reads from anywhere and never covers the toes
// (updateToeTag, every frame).
const TAG_W = 0.22, TAG_H = 0.11, EYE_X = (34 / 256) * TAG_W - TAG_W / 2; // the eyelet's place on the card
const TAG_GEO = new THREE.PlaneGeometry(TAG_W, TAG_H).translate(-EYE_X, -TAG_H * 0.18, 0); // hung from the eyelet
const STRING_MAT = new THREE.LineBasicMaterial({ color: '#3a2a30', fog: true });
function toeTag(text, rig) {
  const c = document.createElement('canvas'); c.width = 256; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#e9dcbc'; g.beginPath(); g.moveTo(40, 4); g.lineTo(252, 4); g.lineTo(252, 124); g.lineTo(40, 124); g.lineTo(4, 64); g.closePath(); g.fill();
  g.strokeStyle = '#6a4a52'; g.lineWidth = 6; g.stroke();
  g.fillStyle = '#6a4a52'; g.beginPath(); g.arc(34, 64, 9, 0, Math.PI * 2); g.fill(); // the eyelet
  g.fillStyle = '#231d33'; g.textAlign = 'center'; g.textBaseline = 'middle';
  const [a, ...b] = text.split(' ');
  g.font = 'bold 30px Georgia, serif'; g.fillText(a, 148, 40, 196);
  g.font = 'bold 40px Georgia, serif'; g.fillText(b.join(' '), 148, 88, 196);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const card = new THREE.Mesh(TAG_GEO, new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, alphaTest: 0.5, fog: true }));
  card.name = 'toe-tag';
  const string = new THREE.Line(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3)), STRING_MAT);
  string.frustumCulled = false;
  const foot = rig.rest[CP.legR].y; // the leg part's center is halfway down the leg: the foot is as far below it
  // where the string is tied (the tip of the foot) and the leg's own middle, both in the leg part's frame
  return { card, string, tie: new THREE.Vector3(0, -foot + 0.04, 0.03) };
}
const _ta = new THREE.Vector3(), _tb = new THREE.Vector3();
function updateToeTag(t, leg, belly, camera) {
  const tie = leg.localToWorld(_ta.copy(t.tie));
  // outward from the belly through the foot, kept level: away from the body, whichever way the legs lie
  const out = _tb.copy(tie).sub(belly.position); out.y = 0;
  if (out.lengthSq() < 1e-6) out.set(1, 0, 0);
  out.normalize();
  const c = t.card.position.copy(tie).addScaledVector(out, 0.16);
  c.y += 0.06; // the eyelet a little above the foot, the card clear of whatever the body lies on
  t.card.rotation.set(0, Math.atan2(camera.position.x - c.x, camera.position.z - c.z), 0);
  const a = t.string.geometry.attributes.position;
  a.setXYZ(0, tie.x, tie.y, tie.z); a.setXYZ(1, c.x, c.y, c.z);
  a.needsUpdate = true;
}

export class View {
  constructor(container) {
    // post quality: ?post=high|low|off overrides; phones get the light pipeline
    const q = new URLSearchParams(location.search).get('post');
    const quality = ['high', 'low', 'off'].includes(q) ? q : isTouchDevice() ? 'low' : 'high';
    // with post on, MSAA lives in the scene render target, so the canvas itself needs none
    const r = (this.renderer = new THREE.WebGLRenderer({ antialias: quality === 'off' }));
    r.setPixelRatio(Math.min(devicePixelRatio, 2));
    r.setSize(innerWidth, innerHeight);
    r.outputColorSpace = THREE.SRGBColorSpace;
    // several render calls per frame: reset the stats once per frame so info reports the whole frame
    r.info.autoReset = false;
    container.appendChild(r.domElement);
    this.post = new Post(r, quality);
    this.sun = new Sun(); // the sun's cast shadows (by day)
    this._sunFocus = new THREE.Vector3();
    this.scene = new THREE.Scene();
    // The fog color is an ordinary sRGB color: three.js converts the uniform to whatever space the fog is mixed in
    // (sRGB on the canvas, linear in the post render target), and the sky decodes the same value exactly at the
    // horizon, so the horizon line disappears in both paths. See post.js for the full note.
    const fogColor = new THREE.Color(FOG_COLOR);
    this.scene.fog = new THREE.FogExp2(fogColor, FOG_DENSITY);
    this.nightFog = 1; // a multiplier of the night's fog (the bench-tuned light, view/lightset.js), gone by dusk
    applyLightSet(this);
    // near 0.06: with the eye 5 cm ahead of the head's middle and the head 27 cm round, the near plane's corners stay
    // clear of a wall the digger stands against (tests/collisions.mjs: see-through)
    this.camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.06, 1200);
    this.camera.position.set(8, 6, 18);
    this.camera.lookAt(0, 0, 3);
    this.sky = createSky(fogColor);
    this.scene.add(this.sky);
    this.scene.add(this.camera);
    // What you hold in first person (the shovel, the hammer, the charms, a note you are reading) lives in a scene of its
    // own, drawn over the world with the depth cleared (post.render's overlay): it never sinks into a wall or a gate in
    // front of you. vmCam follows the camera every frame.
    this.vmScene = new THREE.Scene();
    this.vmScene.fog = this.scene.fog; // the same fog object, so the same shader programs
    this.vmCam = new THREE.Group();
    this.vmScene.add(this.vmCam);
    this.viewmodel = createViewmodel(this.vmCam);
    this.vmNote = null; this.vmNoteId = 0; this.vmNoteHidden = null;
    this.vmLook = -1;
    this.lastEye = new THREE.Vector3();
    this.world = buildWorld(this.scene);
    this.groundMat = this.world.groundMat;
    this.graves = createGraves(this.scene, this.groundMat);
    this.ghosts = createGhosts(this.scene); // a grave's ghost leaving when it is filled in
    this.stars = createStars(this.scene);   // stars circling over anything stunned
    this.stunned = new Set();
    // anything flagged userData.billboard faces the camera every frame
    this.billboards = [];
    this.scene.traverse((o) => { if (o.userData.billboard) this.billboards.push(o); });
    // blob shadows pool
    // soft blob shadows: dark core plus a wide penumbra; scale.y (unused by the flat quad) carries the fade,
    // and fog thins the shadow instead of tinting it, so far shadows do not turn into violet discs
    this.shadowGeo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    this.shadowMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uColor: { value: new THREE.Color('#07040d') }, uOpacity: { value: 0.62 } }]),
      vertexShader: /* glsl */ `
        varying vec2 vUv; varying float vFade;
        #include <common>
        #include <fog_pars_vertex>
        void main() {
          vUv = uv * 2.0 - 1.0;
          vFade = length(modelMatrix[1].xyz);
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uOpacity;
        varying vec2 vUv; varying float vFade;
        #include <common>
        #include <fog_pars_fragment>
        void main() {
          float r = length(vUv);
          float a = (pow(1.0 - smoothstep(0.0, 1.0, r), 1.7) * 0.65 + (1.0 - smoothstep(0.1, 0.55, r)) * 0.35) * uOpacity * vFade;
          #ifdef USE_FOG
            #ifdef FOG_EXP2
              a *= exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
            #else
              a *= 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
            #endif
          #endif
          gl_FragColor = vec4(uColor, a);
          #include <colorspace_fragment>
        }`,
      transparent: true, depthWrite: false, fog: true,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    // puffs: lumpy little clouds that swell and fade where a zombie crumbles (0), a shovel lands (1) or the ground breaks (2)
    this.puffs = Array.from({ length: 10 }, () => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
        uniforms: { uColor: { value: new THREE.Color() }, uT: { value: 0 } },
        vertexShader: 'varying vec2 vUv; void main(){ vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: /* glsl */ `uniform vec3 uColor; uniform float uT; varying vec2 vUv;
          void main(){ float r = length(vUv), a = atan(vUv.y, vUv.x), edge = 0.8 + 0.13 * sin(a * 7.0 + uT * 4.0) + 0.05 * sin(a * 13.0);
            float al = smoothstep(edge, edge - 0.22, r) * smoothstep(uT * 1.25 - 0.45, uT * 1.25, r + 0.45 * (1.0 - uT)) * (1.0 - uT * uT) * 0.85;
            if (al < 0.01) discard; gl_FragColor = vec4(uColor, al);
            #include <colorspace_fragment>
          }`,
        transparent: true, depthWrite: false,
      }));
      m.visible = false; m.renderOrder = 3; m.userData.billboard = true;
      this.scene.add(m);
      this.billboards.push(m);
      return m;
    });
    // Debug: set view.debugCam = { p: [x, y, z], t: [x, y, z] } to override the camera (screenshots, tuning).
    this.debugCam = null;
    this.ents = new Map();
    this.order = [];
    this.version = -1;
    this.state = null;
    this.myId = 0;
    // first-person camera for the local digger (toggled from main.js); falls back to third person while ragdolled
    this.firstPerson = true;
    this.eye = new THREE.Vector3();
    this.eyeFresh = true;
    this.camTarget = new THREE.Vector3(0, 1.5, 6);
    this.time = 0;
    this.labels = document.getElementById('labels');
    addEventListener('resize', () => {
      this.camera.aspect = innerWidth / innerHeight;
      this.camera.updateProjectionMatrix();
      r.setSize(innerWidth, innerHeight);
    });
    // ?day=0..1 previews the day/night look (0 = night, the default)
    const dq = new URLSearchParams(location.search).get('day');
    if (dq !== null) this.setDay(Number(dq));
    // ?light=key|fill|practical shows one part of the lighting rig alone, on grey (docs/lighting-guide.md)
    SUN.uLightDbg.value = { key: 1, fill: 2, practical: 3 }[new URLSearchParams(location.search).get('light')] || 0;
  }

  // ---------- day/night (visual only) ----------
  // k: 0 deep night (the default look) .. 0.5 dusk/dawn .. 1 full day. Sets the shared uDay uniform (toon.js) and
  // everything that is not a plain uniform read: fog + sky horizon (kept equal), glows, backdrop, post, blob shadows.
  setDay(k) {
    k = Math.min(1, Math.max(0, Number(k) || 0));
    DAY.value = k;
    const fog = this.scene.fog;
    dayColor(FOG_DAY, k, fog.color);
    fog.density = day3(...FOG_DENSITY_DAY, k) * day3(this.nightFog, 1, 1, k);
    const hz = fog.color.getRGB(_rgb, THREE.SRGBColorSpace);
    this.sky.material.uniforms.uHorizon.value.set(hz.r, hz.g, hz.b);
    this.world.setDay(k);
    this.post.setDay(k);
    dayColor(SHADOW_DAY, k, this.shadowMat.uniforms.uColor.value);
    this.shadowMat.uniforms.uOpacity.value = day3(0.62, 0.56, 0.5, k);
  }

  // ---------- entities ----------
  setEntities(list, version) {
    const keep = new Set(list.map((d) => d.id));
    for (const [id, e] of this.ents) if (!keep.has(id)) {
      this.scene.remove(e.root);
      this.ents.delete(id);
      this.billboards = this.billboards.filter((b) => !e.billboards.includes(b));
    }
    this.order = list.map((d) => {
      let e = this.ents.get(d.id);
      // a body got a name tag or new clothes, a coffin got its lid: build the model again where the old one is
      const lookKey = `${d.outfit}|${d.tag}|${d.lid}|${d.tagText || ''}`;
      let keep = null;
      if (e && e.lookKey !== lookKey) {
        keep = e.groups.map((g) => [g.position.clone(), g.quaternion.clone()]);
        this.scene.remove(e.root);
        this.billboards = this.billboards.filter((b) => !e.billboards.includes(b));
        e = null;
      }
      if (!e) {
        // every character is six frames plus one low-poly mesh sculpted from its formulas; coffins and the truck are hand-built meshes
        const crew = d.kind === 'digger' ? buildCrew(crewRig(d.look), { shovel: true }) : d.kind === 'zombie' ? buildCrew(zombieRig(d.look))
          : d.kind === 'corpse' ? buildCrew(corpseRig(d.seed, d.outfit, d.tag), { q: 0.64 }) : null;
        const groups = crew ? crew.groups : d.kind === 'coffin' ? buildCoffin(d.seed, d.lid) : d.kind === 'note' ? buildNote(d) : d.kind === 'item' ? buildOddity(d.look) : buildTruck();
        const root = new THREE.Group();
        for (const g of groups) root.add(g);
        const tag = d.kind === 'corpse' && d.tagText ? toeTag(d.tagText, crew.rig) : null;
        if (tag) root.add(tag.card, tag.string);
        if (crew) root.add(crew.mesh);
        let shadow = null;
        if (d.kind !== 'truck' && d.kind !== 'note') {
          shadow = new THREE.Mesh(this.shadowGeo, this.shadowMat);
          shadow.renderOrder = 1;
          root.add(shadow);
        }
        this.scene.add(root);
        const billboards = [];
        root.traverse((o) => { if (o.userData.billboard) billboards.push(o); });
        this.billboards.push(...billboards);
        e = { ...d, root, groups, crew, shadow, billboards, lookKey, tag, fresh: !keep, tpos: groups.map(() => new THREE.Vector3()), tq: groups.map(() => new THREE.Quaternion()) };
        if (keep) keep.forEach(([p, q], i) => { if (groups[i]) { groups[i].position.copy(p); groups[i].quaternion.copy(q); e.tpos[i].copy(p); e.tq[i].copy(q); } });
        this.ents.set(d.id, e);
      }
      return e;
    });
    this.version = version;
  }

  setTransforms(buf, version, instant) {
    if (version !== this.version) return;
    let o = 0;
    for (const e of this.order) {
      for (let i = 0; i < e.groups.length; i++, o += 7) {
        e.tpos[i].set(buf[o], buf[o + 1], buf[o + 2]);
        e.tq[i].set(buf[o + 3], buf[o + 4], buf[o + 5], buf[o + 6]);
        if (instant || e.fresh) { e.groups[i].position.copy(e.tpos[i]); e.groups[i].quaternion.copy(e.tq[i]); }
      }
      e.fresh = false;
    }
  }

  setState(st) {
    this.state = st;
    for (const ev of st.ev || []) {
      if (ev.type === 'sfx') sfx(ev.name, ev.pos, this.camera.position);
      else if (ev.type === 'toast') this.toast(ev.text, ev.pos, ev.big);
      else if (ev.type === 'puff') this.puff(ev.pos, ev.kind);
      else if (ev.type === 'ghost') this.ghosts.spawn(ev.pos, ev.happy);
    }
    this.world.setYard(st);
    this.stunned = new Set(st.stun || []);
    // a grave with a mistake in it glows green from the minute before sunset on (and while its tenant digs out)
    const restlessShows = st.phase && (st.phase[0] || st.phase[5]);
    st.plots.forEach(([d, f, b, seed, name, , cc = -1, cn = 0, act = 1, mood = 0], i) => {
      this.graves.setPlot(i, d, f, b, seed, name, this.time);
      this.graves.setCandles(i, cc, cn);
      this.groundMat.uniforms.uPlotState.value[i] = !act ? -1 : mood === 2 ? 3 : mood === 1 && restlessShows ? 2 : b;
    });
    const pl = new Map(st.players.map((p) => [p.id, p])), risen = new Set(st.risen || []), bed = new Set(st.bed || []);
    for (const e of this.order) {
      if (e.kind === 'corpse') {
        const up = risen.has(e.id); if (up !== e.up) { e.up = up; e.crew.setRisen(up); }
        e.root.visible = !bed.has(e.id); // inside the closed hearse: nobody sees them until they come through the hatch
      }
      if (e.kind === 'item') {
        e.root.visible = !bed.has(e.id); // odd deliveries ride hidden too
        const face = e.groups[0].userData.setFace;
        if (face) face(this.stunned.has(e.id) ? 'cold' : 'awake'); // a live crocodile out cold: spiral eyes, tongue out
      }
      if (e.kind === 'digger') {
        const p = pl.get(e.id);
        const sh = e.groups[CP.armR].userData.shovel;
        const own = e.id === this.myId && this.fpNow, hm = e.groups[CP.armR].userData.hammer;
        if (sh && p) sh.visible = !p.busy && !p.hm && !own; // always in hand, except when both mittens are full (your own is the one at the camera)
        if (hm && p) hm.visible = !!p.hm && !own; // the hammer while nailing or repairing
        if (p) e.crew.setMood(MOOD_FORCED ?? p.mood ?? 0); // the face they pull
        const ch = e.groups[CP.armR].userData.charm;
        if (ch && p) { ch.visible = p.ch >= 0 && !(e.id === this.myId && this.fpNow); if (p.ch >= 0) ch.userData.setCharm(RITES[p.ch].id); }
      } else if (e.kind === 'truck') {
        const u = e.groups[0].userData;
        for (const w of u.wheels) w.rotation.z = st.truck[0];
        u.gate.userData.open = 0; // the rear doors stay shut: the load comes out through the hatch, never in view
        u.side.userData.open = st.truck[1] ? 1 : 0; // the side door at the hatch opens while the hearse waits there
      }
    }
  }

  // ---------- per-frame ----------
  frame(dt, look) {
    this.time += dt;
    this.renderer.info.reset();
    this.sky.material.uniforms.uTime.value = this.time;
    this.ghosts.update(dt, this.camera);
    FACE_T.value = this.time; // the faces' mood animations (tongue, sweat, trembling pupils)
    { // stars over stunned heads: a character's head part, or the middle of a crocodile
      const heads = [];
      for (const id of this.stunned) { const e = this.ents.get(id); if (e && e.root.visible) heads.push(e.groups[e.crew ? CP.head : 0].position); }
      this.stars.update(this.time, heads, this.camera);
    }
    this.world.morgue.updateWindows(dt, this.time); // the hand-in windows: shutters, portals
    const a = 1 - Math.exp(-dt * 16);
    const me = this.ents.get(this.myId);
    const meState = me && this.state ? this.state.players.find((p) => p.id === this.myId) : null;
    // first person while on your feet; a ragdolled digger falls back to the third-person view so you see the flop
    const fp = !!(me && this.firstPerson && !meState?.rag);
    const fov = this.debugCam?.fov || (fp ? 74 : 62);
    if (this.camera.fov !== fov) { this.camera.fov = fov; this.camera.updateProjectionMatrix(); }
    // a third-person camera indoors needs the morgue's roof out of the way
    if (me) { const q = me.groups[0].position; this.world.morgue.roof.visible = (fp && !this.debugCam) || !insideMorgue(q.x, q.z); }
    for (const e of this.order) {
      for (let i = 0; i < e.groups.length; i++) {
        e.groups[i].position.lerp(e.tpos[i], a);
        e.groups[i].quaternion.slerp(e.tq[i], a);
      }
      // your own head and hat would fill the screen in first person, so that body is drawn without them
      if (e.crew) {
        // in first person your own body is not drawn at all: it leans and rocks into view, and the shovel at the camera
        // stands in for your hands (see viewmodel.js)
        const own = e === me && fp && !this.debugCam;
        e.crew.mesh.visible = !own;
        e.crew.update(false);
        if (e.tag) updateToeTag(e.tag, e.groups[CP.legR], e.groups[CP.body], this.camera);
        // the chapel's charm stack stands upright in the mitten whatever the arm does, discs facing where the digger faces
        // (the arm's frame turns with every pose, the body's does not)
        const ch = e.kind === 'digger' && e.groups[CP.armR].userData.charm;
        if (ch && ch.visible) { ch.quaternion.copy(e.groups[CP.armR].quaternion).invert().multiply(e.groups[0].quaternion); ch.userData.update(dt); }
      }
      if (e.shadow) {
        const c = e.groups[0].position; // coffin, pelvis or belly
        const gy = this.groundHeight(c.x, c.z);
        const hgt = Math.max(0, c.y - gy);
        e.shadow.position.set(c.x, gy + 0.015, c.z);
        const s = (e.kind === 'coffin' ? 0.95 : e.crew ? e.crew.rig.belly * 2.1 : 0.6) * (1 + hgt * 0.25);
        e.shadow.scale.set(s, Math.max(0.001, 1 / (1 + hgt * 0.8)), e.kind === 'coffin' ? s * 1.55 : s);
        e.shadow.visible = hgt < 4;
      }
      if (e.kind === 'truck') {
        const gate = e.groups[0].userData.gate;
        gate.rotation.z += ((gate.userData.open ? -1.45 : 0) - gate.rotation.z) * a * 0.4;
        const side = e.groups[0].userData.side; // slides back along the coach, clear of the hatch
        side.position.x += ((side.userData.open ? 1.1 : 0) - side.position.x) * a * 0.4;
      }
    }
    this.graves.update(this.time);
    for (const m of this.puffs) {
      if (!m.visible) continue;
      const t = (m.material.uniforms.uT.value += dt / 0.6);
      m.scale.setScalar(m.userData.size * (0.35 + 0.65 * (1 - (1 - t) * (1 - t))));
      if (t >= 1) m.visible = false;
    }

    if (fp) {
      // eye in the head, nudged forward so the near plane clears the face; smoothed so ragdoll jitter and the
      // walk cycle give a gentle bob instead of a shake
      // The walk hops and rocks from side to side, and a camera in the head would swing with every step. So the
      // eye stands over the middle of the two legs (which hardly rocks) and takes its height from the head slowly:
      // what is left is a gentle bob.
      const head = me.groups[CP.head].position, la = me.groups[CP.legL].position, lb = me.groups[CP.legR].position;
      const fx = Math.sin(look.yaw), fz = Math.cos(look.yaw);
      this.eye.set((la.x + lb.x) / 2 + fx * EYE_FWD, head.y + 0.06, (la.z + lb.z) / 2 + fz * EYE_FWD);
      if (this.eyeFresh) { this.camTarget.copy(this.eye); this.eyeFresh = false; }
      const kh = 1 - Math.exp(-dt * 22), kv = 1 - Math.exp(-dt * 7);
      this.camTarget.x += (this.eye.x - this.camTarget.x) * kh;
      this.camTarget.z += (this.eye.z - this.camTarget.z) * kh;
      this.camTarget.y += (this.eye.y - this.camTarget.y) * kv;
      const cp = Math.cos(look.pitch), dir = new THREE.Vector3(fx * cp, -Math.sin(look.pitch), fz * cp);
      this.camera.position.copy(this.camTarget);
      this.camera.lookAt(this.camTarget.x + dir.x, this.camTarget.y + dir.y, this.camTarget.z + dir.z);
    } else if (me) {
      // third-person camera around my digger
      if (!this.eyeFresh) { this.eyeFresh = true; this.camTarget.copy(me.groups[CP.body].position); }
      const chest = me.groups[CP.body].position;
      this.camTarget.lerp(new THREE.Vector3(chest.x, chest.y + 0.55, chest.z), 1 - Math.exp(-dt * 12));
      const cp = Math.cos(look.pitch), dir = new THREE.Vector3(Math.sin(look.yaw) * cp, -Math.sin(look.pitch), Math.cos(look.yaw) * cp);
      // pull the camera in if the truck is between it and the player, or a wall of the morgue: from inside it stays
      // within the walls unless it is up over their tops (the roof hides then), from outside it never goes into them.
      // (A digger knocked down in first person falls back to this camera: indoors it flew out through the wall.)
      const truck = this.order.find((e) => e.kind === 'truck');
      const indoors = insideMorgue(this.camTarget.x, this.camTarget.z);
      let dist = 4.6;
      const pos = new THREE.Vector3();
      for (let d = 0.8; d <= 4.6; d += 0.2) {
        pos.copy(this.camTarget).addScaledVector(dir, -d);
        if (pos.y < MORGUE.h + 0.3 && (indoors ? !insideMorgue(pos.x, pos.z, 0.3) : insideMorgue(pos.x, pos.z, -0.35))) {
          dist = Math.max(0.5, d - 0.3); break;
        }
        if (truck) {
          const t = truck.groups[0].position;
          if (Math.abs(pos.x - t.x) < 3.3 && Math.abs(pos.z - t.z) < 1.35 && pos.y < 2.7) { dist = Math.max(0.8, d - 0.3); break; }
        }
      }
      pos.copy(this.camTarget).addScaledVector(dir, -dist);
      pos.y = Math.max(pos.y, this.groundHeight(pos.x, pos.z) + 0.35);
      this.camera.position.copy(pos);
      this.camera.lookAt(this.camTarget);
    } else {
      const t = this.time * 0.05;
      this.camera.position.set(Math.sin(t) * 16, 6.5, 6 + Math.cos(t) * 16);
      this.camera.lookAt(0, 0.5, 4);
    }
    if (this.debugCam) {
      this.camera.position.set(...this.debugCam.p);
      this.camera.lookAt(...this.debugCam.t);
    }
    this.world.update(this.time, dt, this.camera);
    // billboards may sit inside rotated parents (the truck), so set their world orientation
    for (const b of this.billboards) {
      b.quaternion.copy(this.camera.quaternion);
      if (b.parent) b.quaternion.premultiply(b.parent.getWorldQuaternion(_q).invert());
    }
    this.sky.position.copy(this.camera.position);
    // the shovel at the camera: only in first person, on your feet, with a free hand
    if (me && me.look !== this.vmLook) { this.vmLook = me.look; this.viewmodel.setColor(crewRig(me.look).def.look.colors.mitten); }
    const moved = Math.hypot(this.camTarget.x - this.lastEye.x, this.camTarget.z - this.lastEye.z) / Math.max(dt, 1e-3);
    this.lastEye.copy(this.camTarget);
    this.fpNow = fp && !this.debugCam;
    this.viewmodel.update(dt, { show: this.fpNow && !!meState && !meState.busy, speed: Math.min(moved, 8), dig: !!meState?.dig, swing: !!meState?.sw, hammer: !!meState?.hm });
    this.viewmodel.updateCharm(dt, { fp: this.fpNow && !!meState, ch: meState ? meState.ch ?? -1 : -1, chant: !!meState?.chant });
    if (this.debugCam) this._sunFocus.set(...this.debugCam.t); else this._sunFocus.copy(this.camTarget);
    this.sun.update(this.renderer, this.scene, this._sunFocus, this.post.quality === 'high' ? 1 : 2, [this.world.morgue.roof], this.time);
    // a note you hold, in first person: pinned in front of the eye (the physics one hangs on a spring and judders against
    // the smoothed camera, so it smeared when you walked); the one in the world is hidden meanwhile
    {
      const hold = this.fpNow && meState && meState.hold ? this.ents.get(meState.hold) : null, note = hold && hold.kind === 'note' ? hold : null;
      if (this.vmNoteHidden && this.vmNoteHidden !== note) { this.vmNoteHidden.root.visible = true; this.vmNoteHidden = null; }
      if (note) {
        if (this.vmNoteId !== note.id) {
          if (this.vmNote) this.vmCam.remove(this.vmNote);
          this.vmNote = buildNote(note)[0];
          this.vmNote.quaternion.setFromEuler(new THREE.Euler(0, Math.PI, 0)).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(-1.15, 0, 0)));
          this.vmCam.add(this.vmNote);
          this.vmNoteId = note.id;
        }
        this.vmNote.visible = true;
        this.vmNote.position.set(0, -0.19 + Math.sin(this.time * 1.6) * 0.004, -0.5); // low in the view, clear of the middle
        note.root.visible = false;
        this.vmNoteHidden = note;
      } else if (this.vmNote) this.vmNote.visible = false;
    }
    this.vmCam.position.copy(this.camera.position);
    this.vmCam.quaternion.copy(this.camera.quaternion);
    this.post.render(this.scene, this.camera, this.time, this.vmScene);
    this.updateLabels();
  }

  groundHeight(x, z) {
    for (let i = 0; i < PLOTS.length; i++) {
      const p = PLOTS[i];
      if (Math.abs(x - p.x) < PLOT_HALF.x && Math.abs(z - p.z) < PLOT_HALF.z) return this.graves.floorTop(i);
    }
    return 0;
  }

  updateLabels() {
    if (!this.state || !this.labels) return;
    const seen = new Set();
    for (const p of this.state.players) {
      if (p.id === this.myId) continue;
      const e = this.ents.get(p.id);
      if (!e) continue;
      seen.add(p.id);
      let el = this.labels.querySelector(`[data-id="${p.id}"]`);
      if (!el) {
        el = document.createElement('div');
        el.className = 'nametag';
        el.dataset.id = p.id;
        this.labels.appendChild(el);
      }
      el.textContent = p.name;
      el.style.borderColor = p.color;
      const v = e.groups[CP.head].position.clone().add(new THREE.Vector3(0, e.crew.rig.hatTop + 0.3, 0)).project(this.camera);
      el.style.display = v.z < 1 ? '' : 'none';
      el.style.transform = `translate(-50%, -50%) translate(${(v.x * 0.5 + 0.5) * innerWidth}px, ${(-v.y * 0.5 + 0.5) * innerHeight}px)`;
    }
    // a special shows the name tag it was buried with (or ??? without one)
    for (const id of this.state.risen || []) {
      const e = this.ents.get(id);
      if (!e || !e.crew) continue;
      const key = 'r' + id;
      seen.add(key);
      const el = this.label(key, 'nametag special');
      el.textContent = e.tagText || '???';
      this.place(el, e.groups[CP.head].position.clone().add(new THREE.Vector3(0, e.crew.rig.hatTop + 0.35, 0)));
    }
    // bars: a gate's HP (always at night, by day only when it is damaged; a repair shows its progress), and one bar
    // over a grave being dug or filled together, or with a tenant digging out
    const st = this.state, night = st.phase && st.phase[0];
    (st.gates || []).forEach(([hp, , , work], i) => {
      if (!(night || hp < this.world.gates.maxHp || work > 0)) return;
      const key = 'g' + i;
      seen.add(key);
      const el = this.bar(key, hp <= 33 ? 'low' : hp <= 66 ? 'mid' : '', `Gate ${hp}`, hp / this.world.gates.maxHp, work);
      this.place(el, new THREE.Vector3(...this.world.gates.barPos(i)));
    });
    (st.plots || []).forEach((pl, i) => {
      const k = pl[10] ?? -1;
      if (k < 0) return;
      const key = 'p' + i, rising = pl[9] === 2;
      seen.add(key);
      const el = this.bar(key, rising ? 'rising' : 'work', rising ? 'Digging out!' : pl[1] > 0 ? 'Filling' : 'Digging', Math.min(1, k), 0);
      this.place(el, new THREE.Vector3(PLOTS[i].x, 1.9, PLOTS[i].z));
    });
    for (const el of [...this.labels.querySelectorAll('[data-id]')]) if (!seen.has(isNaN(+el.dataset.id) ? el.dataset.id : +el.dataset.id)) el.remove();
  }
  label(key, cls) {
    let el = this.labels.querySelector(`[data-id="${key}"]`);
    if (!el) { el = document.createElement('div'); el.className = cls; el.dataset.id = key; this.labels.appendChild(el); }
    return el;
  }
  bar(key, cls, text, k, work) {
    const el = this.label(key, 'wbar');
    if (!el.firstChild) el.innerHTML = '<b></b><i><s></s><u></u></i>';
    el.className = `wbar ${cls}`;
    el.firstChild.textContent = text;
    el.querySelector('s').style.width = `${Math.round(k * 100)}%`;
    el.querySelector('u').style.width = `${Math.round(work * 100)}%`;
    return el;
  }
  place(el, w) {
    const v = w.project(this.camera);
    el.style.display = v.z < 1 && Math.abs(v.x) < 1.2 && Math.abs(v.y) < 1.2 ? '' : 'none';
    el.style.transform = `translate(-50%, -50%) translate(${(v.x * 0.5 + 0.5) * innerWidth}px, ${(-v.y * 0.5 + 0.5) * innerHeight}px)`;
  }

  puff(pos, kind) {
    const m = this.puffs.find((p) => !p.visible) || this.puffs[0];
    m.material.uniforms.uColor.value.set(['#b9d68a', '#fff3c8', '#7a5f4a'][kind] || '#ffffff');
    m.material.uniforms.uT.value = 0;
    m.userData.size = [2.2, 1.5, 1.6][kind] || 1.5;
    m.position.set(pos[0], pos[1], pos[2]);
    m.visible = true;
  }

  toast(text, pos, big) {
    const el = document.createElement('div');
    el.className = 'toast' + (big ? ' big' : '');
    el.textContent = text;
    this.labels.appendChild(el);
    const p = new THREE.Vector3(...pos), born = performance.now();
    const tick = () => {
      const k = (performance.now() - born) / 1800;
      if (k >= 1) { el.remove(); return; }
      const v = p.clone().add(new THREE.Vector3(0, k * 0.8, 0)).project(this.camera);
      el.style.opacity = String(Math.min(1, (1 - k) * 2.5));
      el.style.display = v.z < 1 ? '' : 'none';
      el.style.transform = `translate(-50%, -50%) translate(${(v.x * 0.5 + 0.5) * innerWidth}px, ${(-v.y * 0.5 + 0.5) * innerHeight}px)`;
      requestAnimationFrame(tick);
    };
    tick();
  }
}
