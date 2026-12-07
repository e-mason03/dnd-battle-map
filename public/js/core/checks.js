// ============================================================
// Ability checks, saving throws and skills: the bonus a character
// adds to a d20, from the sheet (D&D Beyond imports carry skill
// proficiencies; older characters fall back to the ability modifier).
// ============================================================

import { abilityMod, ABILITIES } from './util.js';

export const ABILITY_NAMES = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };

// key → [label, ability]
export const SKILLS = {
  acrobatics: ['Acrobatics', 'dex'], 'animal-handling': ['Animal Handling', 'wis'], arcana: ['Arcana', 'int'],
  athletics: ['Athletics', 'str'], deception: ['Deception', 'cha'], history: ['History', 'int'],
  insight: ['Insight', 'wis'], intimidation: ['Intimidation', 'cha'], investigation: ['Investigation', 'int'],
  medicine: ['Medicine', 'wis'], nature: ['Nature', 'int'], perception: ['Perception', 'wis'],
  performance: ['Performance', 'cha'], persuasion: ['Persuasion', 'cha'], religion: ['Religion', 'int'],
  'sleight-of-hand': ['Sleight of Hand', 'dex'], stealth: ['Stealth', 'dex'], survival: ['Survival', 'wis'],
};

const prof = ch => ch.profBonus || 2 + Math.floor(((ch.level || 1) - 1) / 4);
const mod = (ch, ab) => abilityMod(ch.abilities?.[ab] ?? 10);

// Jack of All Trades: half proficiency (rounded down) on checks without proficiency
const half = ch => (ch.jack ? Math.floor(prof(ch) / 2) : 0);

export function abilityCheckBonus(ch, ab) {
  return mod(ch, ab) + half(ch) + (ch.checkBonus || 0);
}

export function saveBonus(ch, ab) {
  return ch.saves?.[ab] ?? mod(ch, ab);
}

// skillProfs: { stealth: 1 (proficient) | 2 (expertise) }; skillBonus: flat bonuses from the sheet
export function skillBonus(ch, key) {
  const [, ab] = SKILLS[key];
  const level = ch.skillProfs?.[key] || 0;
  const p = level ? Math.floor(prof(ch) * level) : half(ch);
  return mod(ch, ab) + p + (ch.skillBonus?.[key] || 0) + (ch.checkBonus || 0);
}

// "Perception, Stealth (expertise), athletics*" ⇄ { perception: 1, stealth: 2, athletics: 2 }
export function parseSkillProfs(text) {
  const out = {};
  for (const part of String(text || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)) {
    const expert = /\*|expert/.test(part);
    const name = part.replace(/\(.*?\)|\*|expertise/g, '').trim().replace(/\s+/g, '-');
    if (SKILLS[name]) out[name] = expert ? 2 : 1;
  }
  return out;
}

export const skillProfsToText = profs => Object.entries(profs || {})
  .filter(([k]) => SKILLS[k]).map(([k, v]) => SKILLS[k][0] + (v >= 2 ? ' (expertise)' : '')).join(', ');

export { ABILITIES };
