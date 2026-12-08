import { View } from './view/view.js';
import { Sim } from './sim/game.js';
import { hostRoom, joinRoom, routeOf, joinLobby } from './net.js';
import { unlockAudio, setVolume, sfx } from './audio.js';
import { createUI } from './ui.js';
import { touch, initTouch, isTouchDevice, canTouch, setTouchMode, goLandscape } from './touch.js';
import { OUTFITS, RITES, CANDLES, MAX_CANDLES, MORGUE } from './shared/layout.js';
import { drawCharm } from './view/models/charms.js';
import { createBots } from './sim/bots.js';
import { warmUp } from './view/warmup.js';
import { setSkyArc } from './shaders/toon.js';
import { TUNING } from './shared/tuning.js';

const $ = (id) => document.getElementById(id);
// which build is this? Shown at the bottom edge, on the menu and in the game (see build-info.js); the middle of the
// bottom edge is free on phones too, between the stick and the buttons
const BUILD = typeof __BUILD__ === 'string' ? __BUILD__ : 'dev build';
const BUILD_N = typeof __BUILD_N__ === 'number' ? __BUILD_N__ : 0;
{
  const el = document.createElement('div');
  el.id = 'build';
  el.textContent = BUILD;
  el.style.cssText = 'position:fixed;z-index:3;left:50%;transform:translateX(-50%);bottom:calc(4px + env(safe-area-inset-bottom, 0px));font:11px/1.2 system-ui,sans-serif;color:#efe6d6;opacity:.62;text-shadow:1px 1px 0 #000;pointer-events:none;letter-spacing:.02em;white-space:nowrap';
  document.body.appendChild(el);
  // A newer build out? build.json sits next to index.html on the web host (written by build-info.js). Then the label
  // turns into a button: a tap fetches the page past the browser cache and reloads (what Ctrl+Shift+R does).
  // Not on the dev server or from a single file on disk: there is no build.json, so the check stays quiet.
  const hardReload = () => {
    const go = () => { try { location.reload(); } catch { /* nothing to do */ } };
    try { fetch(location.href.split('#')[0], { cache: 'reload' }).then(go, go); setTimeout(go, 2500); } catch { go(); }
  };
  const checkBuild = () => {
    if (!BUILD_N || el.dataset.upd || !/^https?:$/.test(location.protocol)) return;
    fetch(`./build.json?t=${Date.now()}`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!j || !(+j.n > BUILD_N)) return;
      el.dataset.upd = '1';
      el.textContent = `build ${BUILD_N} → ${j.n} is out · tap to update`;
      el.title = 'Reloads the page with the new build (a game in progress ends)';
      Object.assign(el.style, { pointerEvents: 'auto', cursor: 'pointer', opacity: '1', color: '#fff', background: '#b0401a',
        padding: '3px 10px', borderRadius: '7px', font: '700 12px/1.2 system-ui,sans-serif', textShadow: 'none' });
    }).catch(() => { /* offline or no build.json */ });
  };
  // keep the tap to itself: the canvas would grab the mouse, the touch zones would start a stick
  for (const ev of ['pointerdown', 'mousedown', 'touchstart']) el.addEventListener(ev, (e) => e.stopPropagation());
  el.addEventListener('click', (e) => { e.stopPropagation(); if (el.dataset.upd) { el.textContent = 'updating…'; hardReload(); } });
  checkBuild();
  setInterval(checkBuild, 90000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkBuild(); });
}
const view = new View(document.body);
const canvas = view.renderer.domElement;

// ---------- input ----------
const keys = new Set();
// pitch > 0 looks down; min/max change with the camera mode (see setFirstPerson)
const look = { yaw: Math.PI, pitch: 0.32, min: -0.35, max: 1.2 };
const clampPitch = (v) => Math.max(look.min, Math.min(look.max, v));
// First person is the default view; V switches to the third-person camera and back (?view=third starts there).
function setFirstPerson(on) {
  view.firstPerson = on;
  Object.assign(look, on ? { min: -1.3, max: 1.35 } : { min: -0.35, max: 1.2 });
  look.pitch = clampPitch(on ? Math.min(look.pitch, 0.15) : Math.max(look.pitch, 0.32));
}
setFirstPerson(new URLSearchParams(location.search).get('view') !== 'third');
// g/th/fl/pk count presses (one-shot actions survive a dropped packet); pv is the outfit picked with the last pk
// lmb: the left button is held (at a plot to dig or fill it digs, like F; see digZone in the sim)
const input = { mx: 0, mz: 0, yaw: look.yaw, run: false, jump: false, dig: false, lmb: false, g: 0, th: 0, fl: 0, pk: 0, pv: 0, cw: 0, cc: 0, cn: 1, us: 0, wk: 0, tc: 0 };
let lmbHeld = false;
let choosing = false; // the host says my outfit choice is open (dressing table)
const pickOutfit = (i) => { input.pv = i; input.pk++; };
// cw: the chapel charm I want in hand (index into RITES), sent with every input; the host applies it while I hold the charms
let myCharm = -1; // the charm the host says I hold (-1 none)
const pickCharm = (i) => { input.cw = ((i % RITES.length) + RITES.length) % RITES.length; };
// cc/cn: the candles I want at a headstone (color index into CANDLES, how many), applied while the candle choice is open
let myCandles = null; // [color, count, name] from the host while my candle choice is open
const setCandles = (c, n) => { input.cc = Math.max(0, Math.min(CANDLES.length - 1, c)); input.cn = Math.max(1, Math.min(MAX_CANDLES, n)); };
// The candles are chosen one step after the other: first the color, then how many. The wheel moves the highlight in
// the step at hand, E / Enter / a click confirms it (the second confirm lights them), Q goes back a step (from the
// first it cancels). Keys 1-3 take a color and move on; keys 1-4 then take a count.
let candleStep = 0;
const wrap = (v, n) => ((v % n) + n) % n;
function candleConfirm() {
  if (!myCandles) return;
  if (candleStep === 0) { candleStep = 1; renderCandles({ cnd: myCandles }); }
  else input.g++; // light them
}
addEventListener('wheel', (e) => {
  if (!playing || !e.deltaY) return;
  if (choosing && choiceN) moveChoice(Math.sign(e.deltaY)); // the outfit or name choice: the wheel moves the highlight
  else if (myCharm >= 0) pickCharm(myCharm + Math.sign(e.deltaY));
  else if (myCandles) { // the step at hand: the color, then how many (wheel up: one more)
    const d = Math.sign(e.deltaY);
    if (candleStep === 0) setCandles(wrap(myCandles[0] + d, CANDLES.length), myCandles[1]);
    else setCandles(myCandles[0], 1 + wrap(myCandles[1] - 1 - d, MAX_CANDLES));
  }
}, { passive: true });
let playing = false;
const SENS = 0.0024;
let sensK = 1, invertY = false; // from the settings (ui.js)

addEventListener('keydown', (e) => {
  if (!playing || e.target.tagName === 'INPUT') return;
  if (e.repeat) return;
  // Esc: the menu. With the mouse locked the browser takes that Esc to free the pointer, and the menu opens from
  // pointerlockchange below; otherwise it toggles here. Closing it with Esc locks the mouse again.
  if (e.code === 'Escape') { if (ui.open) { ui.close(); lockPointer(); } else ui.show(); return; }
  if (qte && qteKey(e.code)) return; // the workbench's timing game has the keys while it runs
  if (e.code === 'KeyN') { notePinned = !notePinned; lastCard = ''; }
  keys.add(e.code);
  if (choosing && choiceN && (e.code === 'KeyE' || e.code === 'Enter')) { pickOutfit(choiceSel); return; } // take the highlighted one
  if (myCandles && (e.code === 'KeyE' || e.code === 'Enter')) { candleConfirm(); return; } // confirm this step of the candles
  if (myCandles && candleStep === 1 && e.code === 'KeyQ') { candleStep = 0; renderCandles({ cnd: myCandles }); return; } // back to the color
  if (e.code === 'KeyE') input.g++;
  if (e.code === 'KeyQ') input.th++;
  if (e.code === 'KeyR') input.fl++;
  if (e.code === 'KeyU') input.us++; // unstick: wriggle out of whatever you got wedged in
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
  if (digit && choosing && +digit[1] <= choiceN) pickOutfit(+digit[1] - 1); // an outfit or a name: the host knows which choice is open
  else if (digit && myCharm >= 0 && +digit[1] <= RITES.length) pickCharm(+digit[1] - 1);
  else if (digit && myCandles && candleStep === 0 && +digit[1] <= CANDLES.length) { setCandles(+digit[1] - 1, myCandles[1]); candleStep = 1; }
  else if (digit && myCandles && candleStep === 1 && +digit[1] <= MAX_CANDLES) setCandles(myCandles[0], +digit[1]);
  if (e.code === 'KeyH') ui.toggleHelp();
  if (e.code === 'KeyV') setFirstPerson(!view.firstPerson);
  if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
// Pointer lock needs a user gesture and is missing on phones — never let a refusal break the game.
function lockPointer() {
  if (touch.active) return;
  try { canvas.requestPointerLock?.()?.catch?.(() => {}); } catch { /* not available */ }
}
canvas.addEventListener('pointerdown', (e) => {
  if (!playing || e.pointerType !== 'mouse') return;
  unlockAudio();
  if (ui.open) { ui.close(); lockPointer(); return; } // a click on the game resumes
  if (document.pointerLockElement !== canvas) { lockPointer(); return; }
  if (e.button === 0 && choosing && choiceN) { pickOutfit(choiceSel); return; } // a click takes the highlighted one
  if (e.button === 0 && myCandles) { candleConfirm(); return; } // a click confirms this step of the candles
  if (e.button === 0) { input.wk++; lmbHeld = true; } // left click: swing the shovel (E picks things up), or dig at a plot
  if (e.button === 2) input.th++;
});
addEventListener('pointerup', (e) => { if (e.button === 0) lmbHeld = false; });
addEventListener('blur', () => { lmbHeld = false; });
// The mouse freed while playing (Esc, or the window lost focus): open the menu, unless we freed it ourselves.
document.addEventListener('pointerlockchange', () => {
  if (playing && !touch.active && document.pointerLockElement !== canvas && !ui.open && !$('over').classList.contains('open')) ui.show(); // not over the defeat screen
});
addEventListener('mousemove', (e) => {
  if (!playing || document.pointerLockElement !== canvas) return;
  look.yaw -= e.movementX * SENS * sensK;
  look.pitch = clampPitch(look.pitch + e.movementY * SENS * sensK * (invertY ? -1 : 1));
});

function readInput(dt) {
  const k = (c) => keys.has(c);
  if (k('ArrowLeft')) look.yaw += dt * 2.2;
  if (k('ArrowRight')) look.yaw -= dt * 2.2;
  if (k('ArrowUp')) look.pitch = clampPitch(look.pitch - dt * 1.2);
  if (k('ArrowDown')) look.pitch = clampPitch(look.pitch + dt * 1.2);
  input.mz = (k('KeyW') ? 1 : 0) - (k('KeyS') ? 1 : 0) + touch.mz;
  input.tc = touch.active ? 1 : 0; // on a touch screen the GRAB button also swings the shovel (there is no mouse button)
  input.mx = (k('KeyD') ? 1 : 0) - (k('KeyA') ? 1 : 0) + touch.mx;
  input.run = k('ShiftLeft') || k('ShiftRight') || touch.run;
  input.jump = k('Space') || touch.jump;
  input.dig = k('KeyF') || touch.dig;
  input.lmb = lmbHeld && document.pointerLockElement === canvas;
  input.yaw = look.yaw;
  if (qte) { input.mx = 0; input.mz = 0; input.run = false; input.jump = false; input.dig = false; } // at the workbench: hands on the hammer
  return input;
}

// ---------- session ----------
let sim = null;      // host only
let bots = null;     // host only: AI teammates
let myId = 0;
let hostConn = null; // guest only
const guests = new Map(); // conn -> { id, ver }
let netAcc = 0, inAcc = 0;
let ready = false;   // warmUp is done: the scene may be drawn and a game may start
let queued = null;   // a Host / Join pressed before that, run when it is

function startPlaying() {
  playing = true;
  document.body.classList.add('playing');
  $('menu').classList.add('hidden');
  $('hud').classList.add('visible');
  unlockAudio();
  lockPointer();
}

function playerName() {
  const n = $('name').value.trim() || 'Digger';
  try { localStorage.setItem('xiombard-name', n); } catch {}
  return n;
}

function makeBots(n) {
  const q = new URLSearchParams(location.search);
  bots = createBots(sim, { work: q.has('botwork'), ...(q.has('botlog') ? { log: (m) => (window.__botlog || (window.__botlog = [])).push(m) } : {}) });
  for (let i = 0; i < n; i++) bots.add(); // each takes the next free crew member and its name
}
// "Zombies in town": the host starts the run over with the same crew (guests are welcomed into the new game; ids
// carry on counting so nothing from the old one is mixed in).
function restart() {
  if (!sim) return;
  const q = new URLSearchParams(location.search), old = sim, nBots = bots ? bots.ids.length : 0;
  sim = new Sim({ dayLen: +q.get('daylen') || 0, nightLen: +q.get('nightlen') || 0, startId: old.nextId, version: old.version + 1 });
  myId = sim.addPlayer(playerName()).id;
  view.myId = myId;
  makeBots(nBots);
  for (const [conn, g] of guests) { g.id = sim.addPlayer(g.name).id; g.ver = -1; if (conn.open) conn.send({ t: 'welcome', id: g.id }); }
  window.__xiom = { sim, view, look, bots };
  $('over').classList.remove('open');
  lockPointer();
}

async function host() {
  unlockAudio();
  setStatus('Opening the graveyard gates...');
  // ?daylen=<s>&nightlen=<s> shorten or stretch the two halves of the shift (testing, tuning)
  const q = new URLSearchParams(location.search);
  sim = new Sim({ dayLen: +q.get('daylen') || 0, nightLen: +q.get('nightlen') || 0 });
  myId = sim.addPlayer(playerName()).id;
  // AI teammates so nobody digs alone: ?bots=N (0..5), 3 by default; they step aside for joining humans
  // ?botlog: what the bots are up to; ?botwork: bots run the whole chain (by default they just stand outside)
  makeBots(Math.max(0, Math.min(5, +(q.get('bots') ?? 3))));
  window.__xiom = { sim, view, look, bots };
  view.myId = myId;
  startPlaying();
  try {
    const { code } = await hostRoom(onGuest);
    showRoom(code);
    hosting = code;
    advertise();
  } catch (err) {
    showRoom(null, `Playing solo — couldn't open a co-op room (${err.type || err.message}).`);
  }
}

// A guest's link is up (net.js): they join the game once they say hello.
function onGuest(conn) {
  conn.on('data', (msg) => {
    if (msg.t === 'hello') {
      if ([...guests.values()].length >= 5) { conn.send({ t: 'full' }); setTimeout(() => conn.close(), 500); return; }
      // a bot steps aside so the yard never holds more than six diggers
      if (bots.ids.length && 1 + guests.size + bots.ids.length >= 6) bots.remove(bots.ids[bots.ids.length - 1]);
      const p = sim.addPlayer(msg.name);
      guests.set(conn, { id: p.id, ver: -1, name: msg.name });
      conn.send({ t: 'welcome', id: p.id });
      view.toast(`${p.name} joined the night shift`, [0, 3, 8], true);
      advertise();
      routeOf(conn).then((r) => { console.info(`[net] ${p.name} linked ${r}`); (window.__net ||= { routes: [] }).routes.push(r); });
    } else if (msg.t === 'in') {
      const g = guests.get(conn);
      if (g) sim.setInput(g.id, msg);
    }
  });
  const bye = () => {
    const g = guests.get(conn);
    if (!g) return;
    guests.delete(conn);
    sim.removePlayer(g.id);
    advertise();
  };
  conn.on('close', bye);
  conn.on('error', bye);
}

async function join(code) {
  if (!/^[A-Za-z]{4}$/.test(code)) { setStatus('Room codes are 4 letters.'); return; }
  unlockAudio();
  setStatus('Knocking on the crypt door...');
  try {
    const { conn } = await joinRoom(code, setStatus);
    hostConn = conn;
    routeOf(conn).then((r) => { console.info(`[net] linked to the host ${r}`); (window.__net ||= { routes: [] }).routes.push(r); });
    conn.send({ t: 'hello', name: playerName() });
    conn.on('data', (msg) => {
      if (msg.t === 'welcome') { myId = msg.id; view.myId = myId; setStatus(''); startPlaying(); showRoom(code.toUpperCase()); lobby.leave(); }
      else if (msg.t === 'ents') view.setEntities(msg.list, msg.v);
      else if (msg.t === 'snap') { view.setTransforms(new Float32Array(msg.buf), msg.v, false); applyState(msg.st); }
      else if (msg.t === 'full') setStatus('That graveyard is full (6 diggers max).');
    });
    conn.on('close', () => { playing = false; document.body.classList.remove('playing'); document.exitPointerLock?.(); $('lost').classList.add('open'); });
  } catch (err) {
    setStatus(err.message || String(err));
  }
}

function setStatus(t) { $('status').textContent = t; }
function showRoom(code, note) {
  const box = $('room');
  if (!code) { box.innerHTML = `<span>${note}</span>`; return; }
  const link = `${location.origin}${location.pathname}?join=${code}`;
  box.innerHTML = `Room <b>${code}</b> <button id="copy">Copy invite link</button>`;
  $('copy').onclick = () => { navigator.clipboard?.writeText(link); $('copy').textContent = 'Copied!'; };
}

// The delivery note card: who this is, what they should wear, and the laying-to-rest checklist.
let lastCard = '', notePinned = false; // N pins the last note you saw open (me.memo), wherever you are
function renderCard(me) {
  const live = me && me.card, c = live || (notePinned && me ? me.memo : null), key = JSON.stringify([c, !live && notePinned]);
  if (key === lastCard) return;
  lastCard = key;
  const el = $('card');
  el.classList.toggle('show', !!c);
  if (!c) return;
  const li = (ok, text, bad) => `<li class="${ok ? 'ok' : bad ? 'bad' : ''}">${text}</li>`;
  const closed = c.stage === 'closed' || c.stage === 'nailed', dressed = c.outfit !== 'Plain shroud';
  el.innerHTML = `<h3>DELIVERY NOTE</h3><div class="who">${escapeHtml(c.name)}</div><div>wants: ${escapeHtml(c.suit.toLowerCase())}</div>`
    + `<div>blessing: ${escapeHtml(c.rite)} · candles: ${escapeHtml(c.cand)}</div><ul>`
    + li(c.tagOk, c.tag ? `toe tag: ${escapeHtml(c.tag)}` : 'registry desk: the toe tag', c.tag && !c.tagOk)
    + li(c.suitOk, dressed ? `wearing: ${escapeHtml(c.outfit.toLowerCase())}` : 'dress at the dressing table', dressed && !c.suitOk)
    + li(c.riteOk, c.blessed ? `blessed with the ${escapeHtml(c.blessed)}` : 'bless them at the chapel', c.blessed && !c.riteOk)
    + li(c.stage === 'coffin' || closed, 'in a coffin') + li(closed, 'lid closed') + li(c.stage === 'nailed', 'nailed shut (a bad grave digs out slower)')
    + li(false, 'buried, then candles at the headstone') + '</ul>'
    + (live ? '' : `<span class="pinned">the last note you saw · ${touch.active ? 'NOTE' : 'N'} to put it away</span>`);
}

// The outfit choice at the dressing table: a list of the outfits, picked with keys 1-5 or a tap.
// The outfit choice (dressing table) and the name choice (registry desk) share one panel. One row is highlighted:
// the wheel (or the mouse over a row) moves the highlight and E, Enter or a click takes it; keys 1-5 or a tap take a
// row at once.
let choiceKey = '', choiceN = 0, choiceSel = 0;
function showChoice() { $('wardrobe').querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i === choiceSel)); }
function moveChoice(d) { choiceSel = (choiceSel + d + choiceN) % choiceN; showChoice(); }
function renderWardrobe(me) {
  const names = me && me.nm, open = !!(me && (me.choose || names));
  const key = names ? 'n:' + names.join('|') : open ? 'outfits' : '';
  const el = $('wardrobe');
  choosing = open;
  if (key === choiceKey) return;
  choiceKey = key;
  el.classList.toggle('show', open);
  el.innerHTML = '';
  if (!open) return;
  const items = names || OUTFITS.map((o) => o.label);
  choiceN = items.length;
  el.innerHTML = `<h3>${names ? 'WRITE ON THE TOE TAG' : 'DRESS THEM IN'}</h3>` + items.map((t, i) => `<button data-i="${i}"><kbd>${i + 1}</kbd>${escapeHtml(t)}</button>`).join('')
    + `<small>${names ? 'check the name on the note<br>' : ''}${touch.active ? 'tap one · THROW to cancel' : 'wheel to choose · E or click to take · 1-' + items.length + ' · Q to cancel'}</small>`;
  choiceSel = 0;
  showChoice();
  el.querySelectorAll('button').forEach((b, i) => b.addEventListener('pointerenter', () => { choiceSel = i; showChoice(); }));
  for (const b of el.querySelectorAll('button')) b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); pickOutfit(+b.dataset.i); });
}

// The chapel's charms while I hold them: four buttons along the bottom, the one in hand lit; wheel, keys 1-4 or a tap.
function renderCharms(me) {
  const ch = me ? me.ch ?? -1 : -1, el = $('charms');
  myCharm = ch;
  el.classList.toggle('show', ch >= 0);
  if (ch < 0) return;
  if (!el.childElementCount) {
    el.innerHTML = '<h3>BLESS WITH</h3>' + RITES.map((r, i) => `<button data-i="${i}"><canvas width="64" height="64"></canvas><span><kbd>${i + 1}</kbd>${escapeHtml(r.label)}</span></button>`).join('')
      + `<small>${touch.active ? 'GRAB: bless · THROW: put back' : 'wheel or 1-4 to pick · E: bless · Q: put back'}<br>wrong one? hold F at the bier to bless again</small>`;
    el.querySelectorAll('button').forEach((b, i) => {
      drawCharm(b.querySelector('canvas').getContext('2d'), RITES[i].id, 32, 33, 52, '#efe6d0');
      b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); pickCharm(i); });
    });
  }
  el.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', i === ch));
  el.classList.toggle('chant', !!me.chant);
}

// The candle choice at a headstone: three colors and one to four candles; keys/wheel on a computer, taps on a phone.
function renderCandles(me) {
  const c = me ? me.cnd : null, el = $('candles');
  if (c && !myCandles) { candleStep = 0; setCandles(0, 1); } // a fresh choice starts with the color, from the first one
  myCandles = c;
  el.classList.toggle('show', !!c);
  if (!c) return;
  if (!el.childElementCount) {
    el.innerHTML = '<h3>CANDLES FOR <b></b></h3><div class="step s0"><em>1 · Color</em><div class="row colors">'
      + CANDLES.map((k, i) => `<button data-c="${i}"><i style="background:${k.color}"></i><span><kbd>${i + 1}</kbd>${escapeHtml(k.label)}</span></button>`).join('')
      + '</div></div><div class="step s1"><em>2 · How many</em><div class="row count">' + Array.from({ length: MAX_CANDLES }, (_, i) => `<button data-n="${i + 1}">${i + 1}</button>`).join('')
      + '</div></div><button class="light"></button><small></small>';
    const tap = (b, fn) => b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
    el.querySelectorAll('[data-c]').forEach((b) => tap(b, () => { setCandles(+b.dataset.c, myCandles ? myCandles[1] : 1); candleStep = 1; renderCandles({ cnd: myCandles }); }));
    el.querySelectorAll('[data-n]').forEach((b) => tap(b, () => { setCandles(myCandles ? myCandles[0] : 0, +b.dataset.n); candleStep = 1; renderCandles({ cnd: myCandles }); }));
    tap(el.querySelector('.light'), candleConfirm);
  }
  // after a local change (wheel, key) the host's echo comes a moment later: show what was asked for
  const col = Number.isFinite(input.cc) ? input.cc : c[0], n = Number.isFinite(input.cn) ? input.cn : c[1];
  el.querySelector('h3 b').textContent = c[2];
  el.classList.toggle('step1', candleStep === 1);
  el.querySelectorAll('[data-c]').forEach((b) => b.classList.toggle('on', +b.dataset.c === col));
  el.querySelectorAll('[data-n]').forEach((b) => b.classList.toggle('on', +b.dataset.n <= n));
  el.querySelector('.light').textContent = candleStep === 0 ? 'Next: how many' : `Light ${n} ${CANDLES[col].label.toLowerCase()}`;
  el.querySelector('small').textContent = touch.active ? 'tap a color, then how many · THROW to cancel'
    : candleStep === 0 ? 'wheel: color · E or click: next · Q: cancel' : 'wheel: how many · E or click: light them · Q: back to the color';
}

function applyState(st) {
  view.setState(st);
  if (!sim) pausedBy = st.pause || []; // a guest learns from the host who has the game paused
  showPausedBy();
  for (const ev of st.ev || []) if (ev.type === 'reward') ui.showReward(ev);
  ui.renderTasks(st, myId);
  renderCard(st.players.find((p) => p.id === myId));
  renderWardrobe(st.players.find((p) => p.id === myId));
  renderCharms(st.players.find((p) => p.id === myId));
  renderCandles(st.players.find((p) => p.id === myId));
  { const me = st.players.find((p) => p.id === myId); if (me && me.qte && !qte) startQte(); else if (me && !me.qte && qte && !qte.sent) stopQte(); }
  { const me = st.players.find((p) => p.id === myId), inf = !!(me && me.inf); document.body.classList.toggle('infected', inf); } // only my own bite shows (the task list says it too)
  document.body.classList.toggle('choosing', choosing || myCharm >= 0 || !!myCandles); // a choice is open: the hint line steps aside
  if (st.phase) {
    const [night, left, day, light, zombies, warn, arc = 0.5] = st.phase;
    setSkyArc(arc, !!night); // the sun and the moon cross the sky through their half
    // the last minute before sunset: the sky reddens toward dusk (the sim's own twilight takes over at the end)
    view.setDay?.(warn ? Math.min(light, 0.5 + 0.5 * Math.max(0, (left - 10) / 50)) : light);
    sunsetLeft = warn ? left : -1;
    document.body.classList.toggle('night', !!night);
    $('phase').classList.toggle('warn', !!warn);
    const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    $('phase').innerHTML = night ? `<b>Night ${day}</b> ${clock} to dawn<small>${zombies ? `${zombies} on their feet: guard the gates!` : 'quiet... for now'}</small>`
      : warn ? `<b>Day ${day}</b> ${clock} to sunset!<small>One minute to sunset!</small>` : `<b>Day ${day}</b> ${clock} to dusk<small>bury them before dark</small>`;
  }
  showOver(st.over);
  const me = st.players.find((p) => p.id === myId);
  $('hint').textContent = me ? hintText(me.hint) : '';
  view.world?.morgue?.aimBandit(me && /^E: pull the lever/.test(me.hint || '') && aimsAt(view.camera, MORGUE.bandit.x, 1.8, MORGUE.z1 - MORGUE.t - MORGUE.bandit.d));
  const grip = me ? me.grip : -1;
  $('grip').classList.toggle('show', grip >= 0);
  $('gripfill').style.width = `${Math.max(0, grip) * 100}%`;
  $('gripfill').style.background = grip < 0.3 ? '#e2584a' : '#cfe8a0';
}
// the camera looks toward a point (within about 50 degrees): the slot machine glows while you aim at it
const aimDir = { x: 0, y: 0, z: 0 }; // the camera looks down its -z
function aimsAt(cam, x, y, z) {
  if (!cam) return false;
  const e = cam.matrixWorld.elements; aimDir.x = -e[8]; aimDir.y = -e[9]; aimDir.z = -e[10];
  const dx = x - cam.position.x, dy = y - cam.position.y, dz = z - cam.position.z, d = Math.hypot(dx, dy, dz) || 1;
  return (aimDir.x * dx + aimDir.y * dy + aimDir.z * dz) / d > 0.64;
}
// "Paused by ..." at the top of every screen while anyone has the menu open
let pausedShown = '';
function showPausedBy() {
  const key = hostConn || guests.size ? pausedBy.join(', ') : ''; // alone, the menu itself says it
  if (key === pausedShown) return;
  pausedShown = key;
  const el = $('pausedby');
  el.classList.toggle('show', !!key);
  el.innerHTML = key ? `<b>Paused</b> by ${escapeHtml(key)}<small>${pausedBy.length > 1 ? 'they close their menus' : 'it closes its menu'} to play on</small>` : '';
}
// The run is lost (a gate broke, or a body walked off to town): the screen, with Restart for the host.
let overShown = '';
function showOver(over) {
  const key = over ? over.join('|') : '';
  if (key === overShown) return;
  overShown = key;
  const el = $('over');
  el.classList.toggle('open', !!over);
  if (!over) return;
  const [days, buried, why] = over;
  el.innerHTML = `<div class="gq-title">Zombies in town</div>`
    + `<p>${why === 'walked' ? 'A body left outside the fence walked off to town.' : 'A gate gave way and they are out on the road.'}</p>`
    + `<div class="line"><span>Days survived</span><b>${days}</b></div><div class="line"><span>Bodies buried</span><b>${buried}</b></div>`
    + (sim ? '<button class="gq-item" id="restart">Restart</button>' : '<small>Waiting for the host to start again...</small>');
  document.exitPointerLock?.();
  const b = $('restart');
  if (b) b.addEventListener('click', restart);
}
// The last seconds before sunset: a heartbeat, lub-dub, from BEAT_FROM seconds left, quickening from a calm 70
// beats a minute to a racing 150 at sunset. The minute before that is quiet: the red sky, the blinking timer and the
// warning say it.
const BEAT_FROM = 15;
let sunsetLeft = -1, drumAcc = 0;
function sunsetDrum(dt) {
  if (sunsetLeft < 0 || sunsetLeft > BEAT_FROM) { drumAcc = 1; return; } // the first beat comes at once
  drumAcc += dt;
  const bpm = 70 + 80 * (1 - sunsetLeft / BEAT_FROM);
  if (drumAcc >= 60 / bpm) { drumAcc = 0; sfx('heartbeat'); }
}
// Hints are written by the host in keyboard terms; on a touch screen show the button names instead.
const TOUCH_WORDS = [[/Hold F/g, 'Hold WORK'], [/\bE:/g, 'GRAB:'], [/(?:wheel and E, or )?[kK]eys 1-[45] · Q to cancel/g, 'tap one · THROW to cancel'], [/Right-click to throw/g, 'THROW to throw'], [/E to pick up/g, 'Tap GRAB'], [/E to drop/g, 'GRAB to drop'], [/Click to whack/g, 'Tap GRAB to whack'],
  [/Click to drop/g, 'GRAB to drop'], [/Press R/g, 'Tap LIMP']];
const hintText = (h) => (touch.active ? TOUCH_WORDS.reduce((t, [re, w]) => t.replace(re, w), h) : h);
const escapeHtml = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

// ---------- loop ----------
let last = performance.now();
// The pause is for everyone (decided 2026-12-07): the Esc menu open on any screen, the host's or a guest's, halts the
// game for the whole crew (unless that player turned "Pause the game" off in the settings). A guest says so in its
// input (ps); the host eases the simulation to a halt and sends who paused it with every snapshot (st.pause), and
// every screen shows "Paused by ...". The network keeps running all the while: dt is real time, simDt the game's.
let timeScale = 1; // eases toward 0 while anyone has the menu open (see frame)
let pausedBy = []; // who has the game paused right now (names)
function tick(dt, simDt = dt) {
  sunsetDrum(simDt);
  if (sim) {
    if (playing) sim.setInput(myId, { ...readInput(dt) });
    bots.update(simDt);
    sim.update(simDt);
    if (sim.version !== view.version) view.setEntities(sim.describe(), sim.version);
    view.setTransforms(sim.transforms(), sim.version, true);
    netAcc += dt;
    if (netAcc >= 0.05) {
      netAcc = 0;
      const st = sim.state();
      st.pause = pausedBy;
      applyState(st);
      if (guests.size) {
        const buf = sim.transforms().buffer;
        const desc = sim.describe();
        for (const [conn, g] of guests) {
          if (!conn.open) continue;
          if (g.ver !== sim.version) { conn.send({ t: 'ents', list: desc, v: sim.version }); g.ver = sim.version; }
          conn.send({ t: 'snap', buf, v: sim.version, st });
        }
      }
    }
  } else if (hostConn && playing) {
    readInput(dt);
    input.ps = ui.open && ui.settings.pause ? 1 : 0; // my menu is open: the host pauses everyone
    inAcc += dt;
    if (inAcc >= 1 / 30) { inAcc = 0; hostConn.send({ t: 'in', ...input }); }
  }
}
// Performance meter: F3 toggles it, or open the page with ?fps or #fps. Shows real frame rate, worst frame,
// draw calls and triangles, so testers on real hardware can report numbers.
const perf = { el: null, n: 0, t0: 0, worst: 0 };
function togglePerf(on = !perf.el) {
  if (on && !perf.el) {
    perf.el = Object.assign(document.createElement('div'), { id: 'perf' });
    perf.el.style.cssText = 'position:fixed;right:max(8px,env(safe-area-inset-right,0px));bottom:max(8px,env(safe-area-inset-bottom,0px));z-index:5;'
      + 'font:12px/1.35 ui-monospace,Consolas,monospace;color:#efe6d6;background:rgba(20,15,28,.82);padding:6px 9px;border-radius:8px;pointer-events:none;white-space:pre';
    perf.el.textContent = 'measuring...';
    document.body.appendChild(perf.el);
  } else if (!on && perf.el) { perf.el.remove(); perf.el = null; }
}
if (/fps/.test(location.search + location.hash)) togglePerf(true);
// the game's own interface: the task list, the controls list, rewards and the Esc menu with its settings (ui.js)
const ui = createUI({
  setFirstPerson, isFirstPerson: () => view.firstPerson,
  setQuality: (q) => view.post?.setQuality?.(q), quality: () => view.post?.quality || 'high',
  setVolume, setSens: (k) => { sensK = k; }, setInvertY: (b) => { invertY = b; },
  togglePerf: (on) => togglePerf(!!on || /fps/.test(location.search + location.hash)),
  solo: () => !hostConn && !guests.size,
  leave: () => location.reload(),
  onClose: () => {},
});
for (const [id, fn] of [['t-menu', () => ui.toggle()], ['t-note', () => { notePinned = !notePinned; lastCard = ''; }]]) {
  const b = $(id);
  if (!b) continue;
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); fn(); });
}
addEventListener('keydown', (e) => { if (e.code === 'F3') { e.preventDefault(); togglePerf(); } });
function measure(now, dt) {
  if (!perf.el) return;
  perf.n++;
  perf.worst = Math.max(perf.worst, dt);
  if (now - perf.t0 < 1000) return;
  const fps = (perf.n * 1000) / (now - perf.t0), r = view.renderer.info.render;
  perf.el.textContent = `${fps.toFixed(0)} fps  worst ${(perf.worst * 1000).toFixed(0)} ms\n`
    + `${r.calls} draws  ${(r.triangles / 1000).toFixed(0)}k tris\n${innerWidth}x${innerHeight} @${view.renderer.getPixelRatio()}x  post ${view.post?.quality ?? '-'}`;
  perf.n = 0; perf.t0 = now; perf.worst = 0;
}

// ---------- the workbench: a timing game (QTE) ----------
// The host says my workbench is open (me.qte); the game itself runs here, where the keys are, so its timing is exact.
// Nails fall down four lanes (1/Q, 2/W, 3/E, 4/R), one on every beat; hit the lane's key as a nail crosses the line.
// Enough in time (TUNING.craftHits of craftNotes) and the coffin is built: the count goes to the host (input qk/qv).
const LANE_KEYS = [['Digit1', 'Numpad1', 'KeyQ'], ['Digit2', 'Numpad2', 'KeyW'], ['Digit3', 'Numpad3', 'KeyE'], ['Digit4', 'Numpad4', 'KeyR']];
const QTE_TRAVEL = 1.4, QTE_WINDOW = 0.2, QTE_GOOD = 0.09; // seconds: a nail's fall, the window to hit it, a perfect hit
let qte = null;
window.__qte = () => qte; // scripted tests
function startQte() {
  const t0 = performance.now() / 1000 + 1.2, notes = [];
  let last = -1;
  for (let i = 0; i < TUNING.craftNotes; i++) { let lane = Math.floor(Math.random() * 4); if (lane === last) lane = (lane + 1 + Math.floor(Math.random() * 3)) % 4; last = lane; notes.push({ lane, t: t0 + i * TUNING.craftBeat, state: 0, el: null }); }
  qte = { notes, hits: 0, sent: false, end: notes[notes.length - 1].t + QTE_WINDOW + 0.2 };
  const el = $('qte');
  el.innerHTML = '<h3>BUILD A COFFIN <small>hit the key as each nail reaches the line</small></h3><div class="lanes">'
    + LANE_KEYS.map((k, i) => `<div class="lane" data-l="${i}"><div class="hit"><kbd>${i + 1}</kbd><kbd>${'QWER'[i]}</kbd></div></div>`).join('')
    + `</div><div class="score"><b>0</b> / ${TUNING.craftNotes} · need ${TUNING.craftHits}</div><small>${touch.active ? 'tap a lane in time · THROW to stop' : 'X to stop'}</small>`;
  for (const n of notes) { n.el = document.createElement('i'); n.el.className = 'nail'; el.querySelector(`.lane[data-l="${n.lane}"]`).appendChild(n.el); }
  el.querySelectorAll('.lane').forEach((l) => l.addEventListener('pointerdown', (ev) => { ev.preventDefault(); ev.stopPropagation(); qteHit(+l.dataset.l); }));
  el.classList.add('show');
}
function stopQte() { qte = null; $('qte').classList.remove('show'); $('qte').innerHTML = ''; }
function qteKey(code) {
  if (code === 'KeyX' || code === 'Backspace') { input.th++; stopQte(); return true; } // stop (the host closes the bench)
  const lane = LANE_KEYS.findIndex((ks) => ks.includes(code));
  if (lane < 0) return false;
  qteHit(lane);
  return true;
}
function qteHit(lane) {
  if (!qte || qte.sent) return;
  const now = performance.now() / 1000;
  let best = null;
  for (const n of qte.notes) if (n.state === 0 && Math.abs(n.t - now) < QTE_WINDOW && (!best || Math.abs(n.t - now) < Math.abs(best.t - now))) best = n;
  const laneEl = $('qte').querySelector(`.lane[data-l="${lane}"]`);
  if (best && best.lane === lane) {
    best.state = 1; qte.hits++;
    best.el.className = 'nail ' + (Math.abs(best.t - now) < QTE_GOOD ? 'great' : 'good');
    sfx('bonk');
    laneEl.classList.remove('flash'); void laneEl.offsetWidth; laneEl.classList.add('flash');
  } else {
    if (best) { best.state = 2; best.el.className = 'nail miss'; }
    sfx('thud');
    laneEl.classList.remove('wrong'); void laneEl.offsetWidth; laneEl.classList.add('wrong');
  }
  $('qte').querySelector('.score b').textContent = qte.hits;
}
function qteFrame() {
  if (!qte) return;
  const now = performance.now() / 1000, el = $('qte');
  for (const n of qte.notes) {
    const k = 1 - (n.t - now) / QTE_TRAVEL; // 0 at the top of the lane .. 1 on the line
    n.el.style.top = `${(Math.min(1.15, k) * 82).toFixed(1)}%`;
    n.el.style.opacity = k < 0 ? 0 : n.state === 1 ? Math.max(0, 1 - (now - n.t) * 4) : 1;
    if (n.state === 0 && now - n.t > QTE_WINDOW) { n.state = 2; n.el.className = 'nail miss'; }
  }
  if (!qte.sent && now > qte.end) {
    qte.sent = true;
    input.qv = qte.hits; input.qk = (input.qk || 0) + 1; // tell the host
    el.querySelector('.score').innerHTML = qte.hits >= TUNING.craftHits ? '<b>Coffin built!</b>' : `<b>${qte.hits}</b> / ${TUNING.craftNotes}: botched`;
    setTimeout(stopQte, 1100);
  }
}

function frame(now) {
  qteFrame();
  const raw = (now - last) / 1000;
  const dt = Math.min(0.05, raw);
  last = now;
  if (sim) { // the host decides: its own menu, or any guest's
    pausedBy = [];
    if (playing && ui.open && ui.settings.pause) pausedBy.push(playerName());
    for (const g of guests.values()) { const p = sim.byId(g.id); if (p && p.input && p.input.ps) pausedBy.push(p.name); }
  }
  const halt = pausedBy.length > 0;
  timeScale += ((halt ? 0 : 1) - timeScale) * Math.min(1, dt * 6);
  if (timeScale < 0.02 && halt) timeScale = 0;
  tick(dt, dt * timeScale);
  if (ready) view.frame(dt * Math.max(timeScale, 0.15), look); // nothing is drawn until warmUp has compiled the shaders: a draw would compile them on the spot
  measure(now, raw);
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Browsers pause requestAnimationFrame in background tabs. If the host switches tabs the whole
// game would freeze for everyone, so a worker timer keeps the simulation ticking while hidden.
try {
  const ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 33)'], { type: 'text/javascript' })));
  ticker.onmessage = () => {
    if (!document.hidden || !sim) return;
    const now = performance.now();
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    keys.clear();
    for (let t = dt; t > 0; t -= 0.05) tick(Math.min(0.05, t));
  };
} catch { /* no worker support: the game just pauses in the background */ }

// ---------- menu ----------
try { $('name').value = localStorage.getItem('xiombard-name') || ''; } catch {}
// on a phone the game goes fullscreen and sideways on the tap that starts it (the tap is the gesture both need)
const sideways = () => { if (touch.active) goLandscape(); };
$('host').onclick = () => { sideways(); whenReady(host); };
$('join').onclick = () => { sideways(); const c = $('code').value.trim(); whenReady(() => join(c)); };
$('code').addEventListener('keydown', (e) => { if (e.key === 'Enter') { sideways(); const c = $('code').value.trim(); whenReady(() => join(c)); } });

// ---------- the lobby: open games in the menu, one click to join (net.js joinLobby) ----------
let hosting = null; // our room code while we host
const lobby = joinLobby(renderGames);
setTimeout(() => { if (!$('games').querySelector('button')) renderGames([]); }, 4000); // nobody announced: say so
// tell the lobby about our game: who hosts it and how many diggers are in (bots do not count)
function advertise() { if (hosting) lobby.announce({ code: hosting, name: playerName(), n: 1 + guests.size, max: 6 }); }
function renderGames(list) {
  const el = $('games');
  el.innerHTML = '';
  if (!list.length) { el.innerHTML = '<small>No open games yet. Host one, and friends will see it here.</small>'; return; }
  for (const g of list) {
    const b = document.createElement('button');
    b.innerHTML = `<b>${escapeHtml(g.name)}'s graveyard</b><span>${g.n}/${g.max} ${g.old ? '· other version' : '· Join'}</span>`;
    b.disabled = g.old || g.n >= g.max;
    if (g.old) b.title = 'They run another build of the game: everyone reload the page';
    b.onclick = () => { sideways(); whenReady(() => join(g.code)); };
    el.appendChild(b);
  }
}

// ---------- warm-up: shaders and meshes made behind a progress bar (view/warmup.js) ----------
// The menu works meanwhile: you can type your name, and Host / Join pressed early start the moment it is done.
function whenReady(fn) {
  if (ready) { fn(); return; }
  queued = fn;
  setStatus('Starting as soon as the graveyard is ready...');
}
{
  const bar = $('loadbar'), note = $('loadnote');
  warmUp(view, ({ done, total, stage }) => {
    bar.style.width = `${((100 * done) / Math.max(1, total)).toFixed(1)}%`;
    note.textContent = `${stage}... ${Math.floor((100 * done) / Math.max(1, total))}%`;
  }).catch((err) => console.error('warm-up failed, compiling on the fly instead', err)).finally(() => {
    ready = true;
    document.body.classList.add('ready');
    if (queued) { const fn = queued; queued = null; setStatus(''); fn(); }
  });
}
$('lost').onclick = () => location.reload();
// Touch controls are built wherever a screen can be touched, but shown only on phones and tablets to begin with. On a
// laptop with a touch screen the controls follow what is used: a mouse click hides them and grabs the pointer (the
// invisible touch layer would otherwise eat every click, and the mouse never locks), a touch brings them back.
if (canTouch()) {
  initTouch($('touch'), look, { grab: () => input.g++, throw: () => input.th++, flop: () => input.fl++ });
  setTouchMode(isTouchDevice());
  if (isTouchDevice()) view.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && touch.active) {
      setTouchMode(false);
      if (e.target.closest && e.target.closest('#touch')) e.stopPropagation(); // it was meant for the game, not the stick
      if (playing) lockPointer();
    } else if (e.pointerType === 'touch' && !touch.active) {
      setTouchMode(true);
      document.exitPointerLock?.();
    }
  }, { capture: true });
}
try { if (innerHeight < 520 && !localStorage.getItem('gq-settings') && ui.settings.help) ui.toggleHelp(); } catch { /* storage blocked */ } // short screens start uncluttered
const autoJoin = new URLSearchParams(location.search).get('join');
if (autoJoin) { $('code').value = autoJoin.toUpperCase(); $('join').textContent = 'Join friends'; $('join').focus(); }
