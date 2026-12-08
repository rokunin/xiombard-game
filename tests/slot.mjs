// The slot machine at intake (where the hatch was): quick checks of the rules in the host simulation, no browser.
// node tests/slot.mjs — exits 1 on the first failed check.
import { Sim } from '../src/sim/game.js';
import { MORGUE, SLOT, ODDITIES } from '../src/shared/layout.js';
import { TUNING } from '../src/shared/tuning.js';

let failed = 0, passed = 0;
const check = (ok, what) => { if (ok) passed++; else { failed++; console.log('FAIL', what); } };
const run = (sim, s) => { for (let i = 0; i < Math.round(s * 60); i++) sim.step(1 / 60); };
const tb = MORGUE.table;

// a sim with one digger standing at the machine and the hearse waiting behind the wall with its load
function atMachine(load = 3) {
  const sim = new Sim({ dayLen: 9999, nightLen: 9999 });
  const p = sim.addPlayer('T');
  sim.truck.pending = load;
  run(sim, 0.1);
  for (let i = 0; i < 60 * 60 && sim.truck.state !== 'wait'; i++) sim.step(1 / 60);
  p.body.position.set(tb.x, 0.05, tb.z - 1.1);
  run(sim, 0.2);
  return { sim, p };
}
const onTable = (sim) => sim.ents.filter((e) => (e.kind === 'corpse' || e.kind === 'item') && !sim.holders(e)
  && Math.abs(sim.bodiesOf(e)[0].position.x - tb.x) < tb.hx + 0.3 && Math.abs(sim.bodiesOf(e)[0].position.z - tb.z) < tb.hz + 0.4 && sim.bodiesOf(e)[0].position.y > tb.top - 0.2);
const clearTable = (sim) => { for (const e of onTable(sim)) { for (const n of sim.ents.filter((o) => o.kind === 'note' && o.of === e.id)) sim.removeEnt(n); sim.removeEnt(e); } };

// 1. the odds follow TUNING.slotWeights over the symbols the game can deliver; the others never come up
{
  const sim = new Sim({ dayLen: 9999, nightLen: 9999 }), N = 40000, got = SLOT.map(() => 0);
  for (let i = 0; i < N; i++) got[sim.rollSlot()]++;
  const ready = SLOT.map((s) => sim.slotReady(s)), W = SLOT.map((s, i) => (ready[i] ? TUNING.slotWeights[s.id] : 0)), sum = W.reduce((a, b) => a + b, 0);
  SLOT.forEach((s, i) => {
    const want = W[i] / sum, have = got[i] / N;
    if (!ready[i]) check(got[i] === 0, `${s.id} is not in the game yet but came up ${got[i]} times`);
    else check(Math.abs(have - want) < 0.012, `${s.id}: ${(have * 100).toFixed(1)}% instead of ${(want * 100).toFixed(1)}%`);
  });
  console.log('odds:', SLOT.map((s, i) => `${s.id} ${((got[i] / N) * 100).toFixed(1)}%`).join(', '));
}

// 2. E at the machine: one spin, nothing more while the reels turn, the delivery on the table after TUNING.slotSpin
{
  const { sim, p } = atMachine(3);
  check(sim.truck.state === 'wait', 'the hearse waits behind the wall');
  const aboard = sim.cargoInBed().length, total = sim.dayTotal();
  check(aboard === 3, `3 aboard (got ${aboard})`);
  check(sim.morgueKey(p) && sim.slot.spinning && sim.slot.n === 1, 'E pulls the lever');
  check(sim.morgueKey(p) && sim.slot.n === 1, 'E while it spins does nothing (and keeps E from grabbing)');
  run(sim, TUNING.slotSpin - 0.2);
  check(onTable(sim).length === 0 && sim.cargoInBed().length === aboard, 'nothing on the table before the reels stop');
  run(sim, 0.4);
  check(!sim.slot.spinning, 'the spin is over');
  check(onTable(sim).length === 1, `one delivery on the table (got ${onTable(sim).length})`);
  check(sim.cargoInBed().length === aboard - 1, 'one fewer in the hearse');
  check(sim.dayTotal() === total, `the day's total stays (${total} -> ${sim.dayTotal()})`);
  // the table is taken: E picks it up, no new spin
  const n = sim.slot.n;
  sim.morgueKey(p);
  check(sim.slot.n === n, 'no spin onto a full table');
}

// 3. every symbol the game can deliver lands as itself: a body with its note, or the odd thing in a body's place
for (const [i, s] of SLOT.entries()) {
  const { sim, p } = atMachine(2);
  if (!sim.slotReady(s)) continue;
  sim.rollSlot = () => i;
  const total = sim.dayTotal(), notes = sim.ents.filter((e) => e.kind === 'note').length;
  sim.morgueKey(p);
  run(sim, TUNING.slotSpin + 0.3);
  const got = onTable(sim);
  check(got.length === 1, `${s.id}: one thing on the table (got ${got.length})`);
  const e = got[0];
  if (!s.odd) {
    check(e && e.kind === 'corpse', `${s.id}: a body`);
    check(e && sim.ents.some((n) => n.kind === 'note' && n.of === e.id), `${s.id}: with its note`);
  } else {
    check(e && e.kind === 'item' && ODDITIES[e.look].id === s.odd, `${s.id}: the ${s.odd} on the table`);
    check(sim.ents.filter((n) => n.kind === 'note').length <= notes, `${s.id}: no stray note`);
  }
  check(sim.dayTotal() === total, `${s.id}: the day's total stays (${total} -> ${sim.dayTotal()})`);
}

// 4. odd deliveries count toward the day: handed in at the right window (and paid), or buried quietly
{
  const { sim, p } = atMachine(1);
  const iGold = SLOT.findIndex((s) => s.id === 'gold');
  sim.rollSlot = () => iGold;
  sim.morgueKey(p);
  run(sim, TUNING.slotSpin + 0.3);
  const bag = onTable(sim)[0], total = sim.dayTotal(), cash = sim.cash;
  check(bag && bag.kind === 'item', 'a bag of gold came out');
  check(sim.outstanding() >= 1, 'the bag is still to be dealt with');
  sim.windows.lost.state = 'open'; sim.windows.lost.t = sim.time;
  check(sim.handIn(bag, 'lost'), 'Lost & Found takes it');
  check(sim.today === 1 && sim.dayTotal() === total, `counted: ${sim.today} of ${sim.dayTotal()}`);
  check(sim.cash === cash + TUNING.handInPay.gold + (sim.allDone ? 15 : 0), `paid $${TUNING.handInPay.gold} (cash ${cash} -> ${sim.cash})`);
  check(sim.allDone, 'the last delivery of the day pays the quota');
}
{
  const { sim, p } = atMachine(1);
  const iPowder = SLOT.findIndex((s) => s.id === 'powder');
  sim.rollSlot = () => iPowder;
  sim.morgueKey(p);
  run(sim, TUNING.slotSpin + 0.3);
  const bag = onTable(sim)[0], plot = sim.plots[0];
  plot.depth = 1; // a dug grave
  sim.buryItem(plot, bag);
  check(sim.today === 1, 'buried quietly: counted');
}

// 5. no spin without a waiting hearse, with an empty hearse, or onto a table with something on it
{
  const { sim, p } = atMachine(1);
  sim.morgueKey(p); run(sim, TUNING.slotSpin + 0.3);
  clearTable(sim);
  check(sim.cargoInBed().length === 0 && !sim.canSpin(), 'an empty hearse: no spin');
  const { sim: s2, p: p2 } = atMachine(2);
  s2.spawnItem(0, tb.x, tb.top + 0.3, tb.z, 0); run(s2, 0.5);
  check(!s2.tableClear() && !s2.canSpin(), 'an item on the table: no spin');
  const { sim: s3 } = atMachine(2);
  s3.truck.state = 'leave';
  check(!s3.canSpin(), 'the hearse driving off: no spin');
}

// 6. nightfall: what is still aboard is dumped by the wall as bodies (and gets up with the rest)
{
  const { sim } = atMachine(3);
  const aboard = sim.cargoInBed().length;
  sim.startNight();
  run(sim, 0.5);
  check(sim.cargoInBed().length === 0, 'the hearse is emptied at nightfall');
  check(sim.ents.filter((e) => e.kind === 'corpse').length >= aboard, 'the load lies on the verge');
}

// 7. the hearse stays at the hatch all day once it has unloaded; it drives off empty only to fetch the rest of the
// day's load (the coach holds 6), and leaves at nightfall
{
  const { sim, p } = atMachine(1);
  sim.morgueKey(p); run(sim, TUNING.slotSpin + 0.3);
  run(sim, 12);
  check(sim.cargoInBed().length === 0 && sim.truck.state === 'wait', `empty, nothing more to fetch: it stays (${sim.truck.state})`);
  sim.startNight(); run(sim, 0.2);
  check(sim.truck.state === 'leave' || sim.truck.state === 'away', `it leaves at nightfall (${sim.truck.state})`);
  const { sim: s2 } = atMachine(8);
  check(s2.truck.pending === 2, `6 aboard, 2 still to fetch (pending ${s2.truck.pending})`);
  for (const e of s2.cargoInBed()) { for (const n of s2.notesOf(e)) s2.removeEnt(n); s2.removeEnt(e); }
  run(s2, 4);
  check(s2.truck.state === 'leave' || s2.truck.state === 'away', `emptied with 2 still to fetch: it goes for them (${s2.truck.state})`);
}

console.log(`${passed} checks passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
