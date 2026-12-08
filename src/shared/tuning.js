// The loop's numbers in one place (Coffin Crew, iteration 1). Every value here is a starting point for playtests:
// change it here, not where it is used. The sim reads them on the host; the view only reads what it draws (gate HP).
export const TUNING = {
  // --- the gates where the road crosses the fence (see GATES in layout.js) ---
  gateHp: 100,            // per gate; does not come back overnight or in the morning
  gateRepair: 25,         // HP one repair gives back
  gateRepairTime: 2,      // seconds of holding F for one repair
  gateRepairCost: { boards: 1, nails: 2 },
  hammerEvery: 0.4,       // seconds between hammer blows while repairing or nailing
  defeatDelay: 2.5,       // seconds from a gate breaking to the "Zombies in town" screen

  // --- supplies ---
  startBoards: 6,
  startNails: 18,
  morningBoards: 3,       // the morning hearse brings these
  morningNails: 6,

  // --- day and night ---
  dayLen: (day) => Math.min(480, 150 + 90 * (day - 1)), // 2:30, 4:00, 5:30, 7:00, then 8:00
  nightLen: (day) => 80 + 0 * (day - 1),                // 1:20; raise the 0 to 10..15 if nights prove too short
  sunsetWarn: 60,         // seconds before sunset: red sky, faster music, blinking timer, warnings
  minBodies: 6,           // the hearse never brings fewer than this in a day (decided 2026-12-08: a full coach)
  bodies: (day, players) => Math.max(TUNING.minBodies, day + players - 1), // the day's load (plus defeated specials lying about)

  // --- normal zombies (from the old headstones inside the fence) ---
  // iteration 2 (after the first playtest): many more normals from the first night, one hit each
  normals: (day, players) => 14 + 4 * (day - 1) + 4 * (players - 1),
  waves: 4,               // the night's normals come in this many equal waves
  waveGap: 20,            // seconds between waves
  normalHp: 1,            // shovel hits (the spec's start value was 2)
  normalSpeed: 2.1,       // every normal walks at this pace (+-10%), whatever it looks like
  // Gate damage: back to the spec's values after the first playtest (the crew is busy whacking them, so the gates take
  // less than an idle count suggests)
  normalGateDmg: 2,
  specialHp: 3,           // shovel hits (the spec's start value was 5)
  specialSpeed: 1.3,      // times a normal's pace
  specialGateDmg: 5,
  gateHitEvery: 1.5,      // seconds between blows on a gate
  aggro: 4,               // a player closer than this (m) gets attacked
  giveUp: 8,              // past this the zombie goes back to the gate
  knockBack: 1,           // meters a shovel hit sends a zombie back (a digger hit by a shovel flies about as far)
  knockDown: 1.5,         // seconds it lies there, harmless
  crumble: 1,             // seconds a beaten normal lies before it turns to dust
  noSpawnNear: 3,         // normals never come up this close to a player
  digOut: 20,             // seconds a special takes to dig itself out of a bad grave
  nailedDigOut: 2,        // ... times this when its coffin was nailed shut (what nails buy now)
  digHelp: 0.25,          // each normal zombie helping it speeds that up by this much
  helperShare: 0.35,      // share of normals that go and help a grave before heading for a gate
  playerGetUp: 2.5,       // seconds a digger knocked down by a zombie (or a friend's shovel) lies before getting up
  outsideWarnEvery: 15,   // seconds between "Body outside the fence!" warnings in the last minute

  // --- co-op ---
  pairCoffinSpeed: 6.2 * 0.9, // two carrying a coffin: running speed x 0.9, no stamina
  crewWork: (n) => (n >= 3 ? 2.5 : n === 2 ? 2 : 1), // digging, filling, repairing together: total speed

  // --- coffins: built at the workbench by the shed (a timing game), kept in the stockroom ---
  coffinStock: 2,         // coffins in the stockroom at the start of the run (one more lies on the stock table)
  craftNotes: 8,          // beats in one go at the workbench
  craftHits: 6,           // ... hit in time to finish a coffin
  craftBeat: 0.6,         // seconds between beats

  // --- plots ---
  plotsStart: 10,         // marked at the start (2 rows of 5); more rows are marked when the morning needs them

  // --- the slot machine at intake (the "coffin slot machine" in place of the old hatch) ---
  // The hearse brings the day's deliveries (bodies() above) as spins: each E at the machine pulls the lever, the three
  // reels stop on three of a kind and that delivery drops out of the chute onto the intake table.
  slotSpin: 2.4,          // seconds from the lever to the delivery on the table (the reels stop at 55%, 75% and 95%)
  // relative odds of each symbol (SLOT in layout.js); a symbol whose delivery is not in the game yet never comes up
  slotWeights: { body: 50, water: 10, fire: 10, crocLive: 8, crocDead: 8, powder: 6, chest: 5, gold: 3 },
  // cash the right window pays for an odd delivery (burying one quietly pays its ODDITIES `cash` instead)
  handInPay: { gold: 10, powder: 15, crocDead: 10, crocLive: 15 },
};
