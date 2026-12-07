// Small seeded RNG so host and clients generate identical procedural content.
export function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (lo, hi) => lo + next() * (hi - lo);
  next.pick = (arr) => arr[Math.floor(next() * arr.length)];
  return next;
}

const FIRST = ['Uncle', 'Aunt', 'Old', 'Lady', 'Sir', 'Granny', 'Little', 'Cousin', 'Mister', 'Madame', 'Professor', 'Count'];
const LAST = ['Mortimer', 'Grimsby', 'Bones', 'Wobble', 'Crumb', 'Fennick', 'Mildew', 'Pockets', 'Noodle', 'Gloom',
  'Bartleby', 'Snitch', 'Cobweb', 'Pickles', 'Dreary', 'Lumpkin', 'Moth', 'Tumble', 'Vex', 'Ashby'];

export function corpseName(seed) {
  const r = rng(seed * 7 + 3);
  return `${r.pick(FIRST)} ${r.pick(LAST)}`;
}

// The registry desk offers four names to write on the toe tag: the right one and three that look like it (a slip of
// the pen in the surname, a doubled or dropped letter, another title). Same seed, same four, on every peer.
export function similarNames(name, seed) {
  const r = rng(seed * 31 + 11);
  const sp = name.indexOf(' '), first = name.slice(0, sp), last = name.slice(sp + 1);
  const V = 'aeiou';
  const slips = [
    (s) => s.replace(/([bcdfgklmnprstvz])\1/, '$1'),                                   // a double letter dropped
    (s) => s.replace(/([aeiou])([bcdfgklmnprstvz])([aeiouy])/, '$1$2$2$3'),            // a letter doubled
    (s) => s.replace(/ck$/, 'k').replace(/by$/, 'bie').replace(/er$/, 'ar').replace(/le$/, 'el').replace(/mb$/, 'm').replace(/ow$/, 'ough'),
    (s) => { const i = 1 + Math.floor(r() * (s.length - 2)); return V.includes(s[i]) ? s.slice(0, i) + V[(V.indexOf(s[i]) + 1 + Math.floor(r() * 4)) % 5] + s.slice(i + 1) : s; },
    (s) => { const i = 1 + Math.floor(r() * (s.length - 3)); return s.slice(0, i) + s[i + 1] + s[i] + s.slice(i + 2); }, // two letters swapped
    (s) => s + (s.endsWith('s') ? '' : 's'),
  ];
  const out = new Set([name]);
  for (let tries = 0; out.size < 4 && tries < 60; tries++) {
    const k = r();
    const cand = k < 0.2 ? `${r.pick(FIRST)} ${last}` : `${first} ${slips[Math.floor(r() * slips.length)](last)}`;
    if (cand !== name && cand.split(' ')[1].length > 2) out.add(cand);
  }
  for (const l of LAST) if (out.size < 4 && l[0] === last[0] && l !== last) out.add(`${first} ${l}`);
  const list = [...out];
  for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
  return list;
}
