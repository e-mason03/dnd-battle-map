// ============================================================
// Class features derived from a character's class levels:
// Extra Attack, hit dice and the Paladin's Lay on Hands pool.
// Characters imported before these existed get them derived on
// the fly, so nobody needs to re-import.
// ============================================================

import { abilityMod } from './util.js';

const HIT_DIE = { barbarian: 12, fighter: 10, paladin: 10, ranger: 10, sorcerer: 6, wizard: 6 };   // everyone else d8
const EXTRA_ATTACK_5 = ['barbarian', 'fighter', 'monk', 'paladin', 'ranger'];
const EXTRA_ATTACK_SUB_6 = ['college of valor', 'college of swords', 'bladesinging', 'bladesinger', 'valor', 'swords'];

const lc = s => String(s || '').toLowerCase();
const classLevel = (classes, name) => (classes || []).filter(c => lc(c.name) === name).reduce((s, c) => s + (c.level || 0), 0);

export const hitDieOf = name => HIT_DIE[lc(name)] || 8;

// Weapon attacks per Attack action (Extra Attack doesn't stack across classes)
export function attacksFor(classes) {
  let n = 1;
  for (const c of classes || []) {
    const name = lc(c.name), lvl = c.level || 0;
    if (name === 'fighter') n = Math.max(n, lvl >= 20 ? 4 : lvl >= 11 ? 3 : lvl >= 5 ? 2 : 1);
    else if (EXTRA_ATTACK_5.includes(name) && lvl >= 5) n = Math.max(n, 2);
    else if (lvl >= 6 && EXTRA_ATTACK_SUB_6.includes(lc(c.subclass))) n = Math.max(n, 2);
  }
  return n;
}

export const attacksPerAction = ch => ch.attacksPerAction || attacksFor(ch.classes);

// [{ die: 10, max: 5, used: 0 }], one entry per die size; keeps `prev` usage
export function hitDiceFor(classes, prev = []) {
  const byDie = new Map();
  for (const c of classes || []) {
    const die = hitDieOf(c.name);
    byDie.set(die, (byDie.get(die) || 0) + (c.level || 1));
  }
  if (!byDie.size) byDie.set(8, 1);
  return [...byDie].sort((a, b) => b[0] - a[0]).map(([die, max]) => ({
    die, max, used: Math.min(max, prev.find(p => p.die === die)?.used || 0),
  }));
}

export const hitDiceOf = ch => ch.hitDice?.length ? ch.hitDice : hitDiceFor(ch.classes);

// HP regained from one spent hit die (at least 1)
export const hitDieHeal = (ch, value) => Math.max(1, value + abilityMod(ch.abilities?.con ?? 10));

// Lay on Hands: 5 × paladin level; null when the character has none
export function layOnHandsOf(ch) {
  const max = 5 * classLevel(ch.classes, 'paladin');
  if (!max) return null;
  return { max, used: Math.min(max, ch.layOnHands?.used || 0) };
}

export const LAY_ON_HANDS = {
  id: 'lay-on-hands', name: 'Lay on Hands', kind: 'heal', damage: '', dmgType: 'healing',
  range: 5, radius: 0, cost: 'action', targets: 1, slot: 0, loh: true,
};
