// ============================================================
// Shared game-state reducer.
//
// Imported by BOTH the Cloudflare Worker (authoritative copy) and the
// browser (optimistic copy), so every change to the campaign goes through
// applyOp() and stays deterministic: anything random (dice) is rolled by
// the client *before* the op is created and travels inside the op.
// ============================================================

import { hexKey, parseHexKey, hexNeighbors } from './hexmath.js';
import { travelRoute } from './hexPaths.js';
import { HEX_TERRAINS } from '../constants.js';
import { attacksPerAction, hitDiceFor, hitDiceOf, hitDieHeal, layOnHandsOf } from './classes.js';
import {
  emptyDungeon, makeLocation, clampExitPos, exitCell, openWall, closeWall, exitCount, placeBeside, validPath,
  placeParty, partyPos, arrivalCell, revealCurrent, dungeonVision, isTorchItem, torchesCarried,
  OPPOSITE, DIR_NAME, DIRS, TORCH_MINUTES, TURN_MINUTES, DUNGEON_AMBIENT, LOCATION_KINDS, fmtDungeonTime, travelNeedsVote, armedTrapAt, trapDamage, TRAP_DAMAGE_TYPES,
} from './dungeon.js';
import { roll } from './dice.js';
import { seenLevel } from './vision.js';
import { saveBonus, ABILITY_NAMES } from './checks.js';

// ------------------------------------------------------------
// Initial state
// ------------------------------------------------------------

export function makeCells(w, h, old) {
  const cells = [];
  for (let r = 0; r < h; r++) {
    cells[r] = [];
    for (let c = 0; c < w; c++) {
      const o = old?.[r]?.[c];
      cells[r][c] = o
        ? { terrain: o.terrain || 'grass', elevation: o.elevation || 0, feature: o.feature || null }
        : { terrain: 'grass', elevation: 0, feature: null };
    }
  }
  return cells;
}

export function initialState() {
  return {
    meta: { name: 'New Campaign', settings: { playersCanEdit: false } },
    map: { width: 24, height: 16, cells: makeCells(24, 16), bg: null },
    battle: { tokens: {}, combat: emptyCombat() },
    maps: {},
    hex: {
      cols: 18, rows: 12, orientation: 'flat', size: 46, offsetX: 0, offsetY: 0,
      bg: null, fog: true, terrainAlpha: 1, milesPerHex: 6,
      hexes: {}, party: null, caravan: null, day: 1,
    },
    party: { chars: {}, items: [] },
    dungeon: emptyDungeon(),
    dungeons: {},     // the DM's saved dungeons, by name
    npcs: {},
    monsters: {},     // the DM's custom monsters, by id: stat blocks to place on either map
    log: [],
    encounters: [],
    adventure: [],
    stats: { actors: {}, dice: {}, party: { encounters: 0, rounds: 0, hexes: 0, days: 0, kills: 0, downs: 0 } },
  };
}

export const SECTIONS = Object.keys(initialState());

function emptyCombat() {
  return { active: false, round: 0, turn: 0, order: [], encId: null, turnState: {} };
}

const LOG_CAP = 600;
const COVER_NOTE = { half: 'half cover', three: '¾ cover' };
const ADVENTURE_CAP = 1500;

// ------------------------------------------------------------
// Creature helpers — PC tokens read their numbers from the party sheet
// ------------------------------------------------------------

export function tokenView(state, tok) {
  const ch = tok.charId ? state.party.chars[tok.charId] : null;
  if (!ch) return { ...tok, conditions: tok.conditions || [], isPC: false, attacksPerAction: tok.attacksPerAction || 1 };
  return {
    ...tok,
    name: ch.name, hp: ch.hp, maxHp: ch.maxHp, tempHp: ch.tempHp || 0, ac: ch.ac,
    speed: ch.speed, initBonus: ch.initBonus, saves: ch.saves || {}, actions: ch.actions || [],
    avatar: ch.avatar, color: ch.color || tok.color, conditions: ch.conditions || [],
    owner: ch.player, isPC: true, darkvision: tok.darkvision ?? ch.darkvision ?? 0,
    concentration: ch.concentration, concChecks: ch.concChecks, attacksPerAction: attacksPerAction(ch),
  };
}

// Weapon (and unarmed) attacks are part of the Attack action, which Extra Attack repeats
export const isWeaponAttack = a => (a.kind === 'melee' || a.kind === 'ranged') && !a.isSpell && !a.slot && a.cost !== 'bonus';

// Writable record that owns a creature's hp/conditions
function creatureRecord(state, tok) {
  return (tok.charId && state.party.chars[tok.charId]) || tok;
}

export function ownsToken(state, user, tok) {
  if (!tok) return false;
  if (user.role === 'dm') return true;
  if (tok.charId) return state.party.chars[tok.charId]?.player === user.name;
  return !!tok.owner && tok.owner === user.name;
}

// Heroes keep one set of numbers. Other creatures get one per encounter, since
// "Goblin 2" is a different goblin in every fight.
function statKeyFor(state, tok) {
  return tok.charId ? 'pc:' + tok.charId : npcStatKey(state, tok.name);
}
function npcStatKey(state, name) {
  const c = state.battle.combat;
  return `npc:${c.active && c.encId ? c.encId + ':' : ''}${(name || 'Unknown').toLowerCase()}`;
}

function actorStats(state, key, name, isPC) {
  const a = state.stats.actors[key] ||= {
    name, isPC: !!isPC, attacks: 0, hits: 0, crits: 0, fumbles: 0, dmgDealt: 0, dmgTaken: 0,
    healing: 0, kills: 0, downs: 0, spells: 0, maxHit: 0, maxHitDesc: '',
  };
  a.name = name;
  const enc = !isPC && !a.enc && currentEncounter(state);
  if (enc && key.startsWith(`npc:${enc.id}:`)) a.enc = { id: enc.id, name: enc.name, start: enc.start };
  return a;
}

function diceStats(state, user) {
  return state.stats.dice[user || '?'] ||= { d20s: 0, d20Sum: 0, nat20: 0, nat1: 0, dice: 0 };
}

function recordD20(state, user, values) {
  const d = diceStats(state, user);
  for (const v of values) {
    d.d20s++; d.d20Sum += v; d.dice++;
    if (v === 20) d.nat20++;
    if (v === 1) d.nat1++;
  }
}

function addCondition(rec, name) {
  rec.conditions ||= [];
  if (!rec.conditions.includes(name)) rec.conditions.push(name);
}
function removeCondition(rec, name) {
  if (rec.conditions) rec.conditions = rec.conditions.filter(c => c !== name);
}

// Applies damage; returns what actually happened
function damageCreature(state, tok, amount, crit) {
  const rec = creatureRecord(state, tok);
  const isPC = !!tok.charId;
  const before = rec.hp ?? 0;
  let left = Math.max(0, amount | 0);
  const temp = rec.tempHp || 0;
  const fromTemp = Math.min(temp, left);
  rec.tempHp = temp - fromTemp;
  left -= fromTemp;
  const fromHp = Math.min(before, left);
  rec.hp = before - fromHp;
  const res = { dealt: fromTemp + fromHp, downed: false, killed: false, deathFail: 0 };

  if (isPC) {
    if (before > 0 && rec.hp === 0) {
      // Massive damage: leftover ≥ max HP is instant death
      if (left - fromHp >= (rec.maxHp || 1)) { addCondition(rec, 'dead'); res.killed = true; }
      else { addCondition(rec, 'unconscious'); res.downed = true; }
    } else if (before === 0 && amount > 0) {
      rec.deathSaves ||= { success: 0, fail: 0 };
      res.deathFail = crit ? 2 : 1;
      rec.deathSaves.fail = Math.min(3, rec.deathSaves.fail + res.deathFail);
      if (rec.deathSaves.fail >= 3) { addCondition(rec, 'dead'); res.killed = true; }
    }
  } else if (before > 0 && rec.hp === 0) {
    addCondition(rec, 'dead');
    res.killed = true;
  }
  // Concentration: dropping to 0 HP ends it; otherwise a CON save is owed
  if (res.dealt > 0 && (rec.conditions || []).includes('concentrating')) {
    if (rec.hp === 0) res.concLost = endConcentration(rec);
    else {
      res.concDc = Math.max(10, Math.floor(res.dealt / 2));
      (rec.concChecks ||= []).push(res.concDc);
      res.concSpell = rec.concentration || null;
    }
  }
  return res;
}

// Ends concentration; returns what it was on
function endConcentration(rec) {
  const was = rec.concentration || 'their spell';
  removeCondition(rec, 'concentrating');
  rec.concentration = null;
  rec.concChecks = [];
  return was;
}

function concentrationLog(s, op, name, res, hidden) {
  const extra = hidden ? { secret: true } : {};
  if (res.concLost) pushLog(s, op, { kind: 'conc', text: `${name} loses concentration on ${res.concLost}.`, ...extra });
  if (res.concDc) {
    pushLog(s, op, { kind: 'conc', text: `${name} must make a DC ${res.concDc} Constitution save to keep concentrating${res.concSpell ? ` on ${res.concSpell}` : ''}.`, ...extra });
  }
}

function healCreature(state, tok, amount) {
  const rec = creatureRecord(state, tok);
  if ((rec.conditions || []).includes('dead')) return 0;
  const before = rec.hp ?? 0;
  rec.hp = Math.min(rec.maxHp || before + amount, before + Math.max(0, amount | 0));
  if (before === 0 && rec.hp > 0) {
    removeCondition(rec, 'unconscious');
    if (rec.deathSaves) rec.deathSaves = { success: 0, fail: 0 };
  }
  return rec.hp - before;
}

// ------------------------------------------------------------
// Logs
// ------------------------------------------------------------

// Decides hit / save / damage from the raw dice in a result, using the
// target's real AC and save bonuses. Runs wherever the full numbers live
// (the room, or the DM's browser) and writes the outcome back into `r`.
const COVER_AC = { half: 2, three: 5 };

// The one place the attack rule lives: nat 20 always hits, nat 1 always misses
const attackHits = (attack, ac) => attack.value === 20 || (attack.value !== 1 && attack.total >= ac);

// Hit / miss for a player's attack roll, without revealing the AC. Used by the
// room to answer a player's roll window before damage is rolled.
export function checkAttack(state, r) {
  const t = state.battle.tokens[r.targetId];
  const tv = t ? tokenView(state, t) : null;
  return { hit: attackHits(r.attack, (tv?.ac ?? 10) + (COVER_AC[r.cover] || 0)), crit: r.attack.value === 20 };
}

function resolveOutcome(r, a, tv) {
  const cover = COVER_AC[r.cover] || 0;
  if (r.attack) {
    r.ac = (tv?.ac ?? 10) + cover;
    r.crit = r.attack.value === 20;
    r.hit = attackHits(r.attack, r.ac);
    r.damage = r.hit ? (r.dmgRoll ?? r.damage ?? 0) : 0;
  } else if (r.save) {
    const bonus = (tv?.saves?.[r.save.ability] ?? 0) + (r.save.ability === 'dex' ? cover : 0);
    r.save.bonus = bonus;
    r.save.total = r.save.d20 + bonus;
    r.save.success = r.save.total >= r.save.dc;
    const full = r.dmgRoll ?? r.damage ?? 0;
    r.damage = r.save.success ? (a.half !== false ? Math.floor(full / 2) : 0) : full;
    r.hit = !r.save.success;
  } else if (a.kind === 'auto') {
    r.hit = true;
    r.damage = r.dmgRoll ?? r.damage ?? 0;
  }
}

// "9 fire", or "12 (8 piercing + 4 fire)" for damage of several types. A save
// for half halves the whole; the parts are split so they still add up to it.
function damageNote(r, a) {
  const parts = Array.isArray(r.dmgParts) ? r.dmgParts : [];
  const full = parts.reduce((n, p) => n + p.amount, 0);
  if (parts.length < 2 || full !== r.dmgRoll) return `${r.damage} ${a.dmgType || ''}`.trimEnd();
  let sum = 0;
  const shares = parts.map(p => {
    const before = Math.floor(sum * r.damage / full);
    sum += p.amount;
    return { type: p.type, n: Math.floor(sum * r.damage / full) - before };
  });
  return `${r.damage} (${shares.filter(x => x.n > 0).map(x => `${x.n} ${x.type}`.trimEnd()).join(' + ')})`;
}

function pushLog(state, op, entry) {
  const n = (op._logN = (op._logN || 0) + 1);
  state.log.push({
    id: `${op.id}:${n}`, ts: op.ts, by: op.by,
    enc: state.battle.combat.active ? state.battle.combat.encId : null,
    ...entry,
  });
  if (state.log.length > LOG_CAP) state.log.splice(0, state.log.length - LOG_CAP);
}

function pushAdventure(state, op, entry) {
  const n = (op._advN = (op._advN || 0) + 1);
  state.adventure.push({ id: `${op.id}:a${n}`, ts: op.ts, by: op.by, kind: 'event', ...entry });
  if (state.adventure.length > ADVENTURE_CAP) state.adventure.splice(0, state.adventure.length - ADVENTURE_CAP);
}

function currentEncounter(state) {
  const c = state.battle.combat;
  return c.active ? state.encounters.find(e => e.id === c.encId) : null;
}

// Item categories. Characters default to the first four, the party stash
// to the last three, but an item keeps its category wherever it's carried.
export const ITEM_CATS = ['armor', 'weapon', 'consumable', 'gear', 'quest', 'treasure', 'misc'];

function bagOf(s, owner) {
  if (owner === 'party') return (s.party.items ||= []);
  const ch = s.party.chars[owner];
  return ch ? (ch.inventory ||= []) : null;
}

// ------------------------------------------------------------
// Which sections each op touches (used by the server to persist)
// ------------------------------------------------------------

const TOUCHES = {
  'battle.paint': ['map'], 'battle.setMap': ['map', 'battle'], 'battle.setBg': ['map'],
  'battle.addToken': ['battle'], 'battle.updateToken': ['battle', 'party'], 'battle.removeToken': ['battle'],
  'battle.moveToken': ['battle'], 'battle.setTokens': ['battle'],
  'battle.action': ['battle', 'party', 'log', 'stats', 'encounters'],
  'battle.combatStart': ['battle', 'log', 'encounters', 'stats'],
  'battle.combatNext': ['battle', 'log', 'stats', 'encounters'], 'battle.combatPrev': ['battle'],
  'battle.combatEnd': ['battle', 'log', 'encounters', 'adventure'],
  'battle.setInit': ['battle'], 'battle.turnState': ['battle'],
  'battle.saveMap': ['maps'], 'battle.loadMap': ['map', 'battle'], 'battle.deleteMap': ['maps'],
  'hex.paint': ['hex'], 'hex.setMany': ['hex'], 'hex.setHex': ['hex'], 'hex.config': ['hex'],
  'hex.moveParty': ['hex', 'stats', 'adventure', 'log'], 'hex.moveCaravan': ['hex'], 'hex.vote': ['hex', 'stats', 'adventure'], 'hex.advanceDay': ['hex', 'stats', 'adventure'],
  'party.upsertChar': ['party', 'adventure'], 'party.updateChar': ['party'], 'party.hp': ['party', 'log'],
  'party.slot': ['party'], 'party.rest': ['party', 'battle', 'log'], 'party.removeChar': ['party', 'battle', 'dungeon'],
  'battle.concentration': ['battle', 'party', 'log', 'stats'], 'battle.setVision': ['map'],
  'party.claim': ['party'], 'party.gold': ['party', 'log'], 'party.item': ['party'], 'party.itemRemove': ['party'], 'party.itemMove': ['party'],
  'npc.upsert': ['npcs', 'adventure'], 'npc.remove': ['npcs'],
  'monster.upsert': ['monsters'], 'monster.remove': ['monsters'],
  'log.remove': ['log', 'stats', 'encounters'],
  'stats.clear': ['stats', 'log'],
  'log.add': ['log'], 'dice.roll': ['log', 'stats'],
  'adventure.add': ['adventure', 'stats'], 'adventure.update': ['adventure'], 'adventure.remove': ['adventure', 'stats'],
  'encounter.update': ['encounters'], 'encounter.remove': ['encounters'],
  'room.settings': ['meta'],
  'dungeon.addLocation': ['dungeon', 'log'], 'dungeon.updateLocation': ['dungeon'], 'dungeon.removeLocation': ['dungeon'],
  'dungeon.setExit': ['dungeon'], 'dungeon.paint': ['dungeon'], 'dungeon.reveal': ['dungeon'],
  'dungeon.setCurrent': ['dungeon', 'log', 'adventure'], 'dungeon.travel': ['dungeon', 'log', 'adventure'], 'dungeon.vote': ['dungeon', 'log', 'adventure'],
  'dungeon.move': ['dungeon'], 'dungeon.torch': ['dungeon', 'party', 'log'], 'dungeon.advance': ['dungeon', 'log'],
  'dungeon.addToken': ['dungeon'], 'dungeon.updateToken': ['dungeon'], 'dungeon.removeToken': ['dungeon'],
  'dungeon.sync': ['dungeon'], 'dungeon.load': ['dungeon', 'log'],
  'dungeon.addTrap': ['dungeon'], 'dungeon.updateTrap': ['dungeon'], 'dungeon.removeTrap': ['dungeon'],
  'dungeon.trapSave': ['dungeon', 'party', 'log', 'stats'],
  'dungeon.save': ['dungeons'], 'dungeon.deleteSave': ['dungeons'], 'dungeon.loadSave': ['dungeon', 'log'],
};

export const touchedSections = op => TOUCHES[op.type] || [];

// ------------------------------------------------------------
// Permissions
// ------------------------------------------------------------

const DM_ONLY = new Set([
  'battle.setTokens', 'battle.setVision', 'battle.combatStart', 'battle.combatEnd', 'battle.combatPrev', 'battle.saveMap', 'battle.loadMap',
  'battle.deleteMap', 'hex.config', 'hex.advanceDay', 'hex.moveParty', 'hex.moveCaravan', 'hex.setMany', 'npc.upsert', 'npc.remove', 'monster.upsert', 'monster.remove', 'log.remove', 'stats.clear',
  'room.settings', 'encounter.update', 'encounter.remove', 'party.removeChar',
  'dungeon.addLocation', 'dungeon.updateLocation', 'dungeon.removeLocation', 'dungeon.setExit', 'dungeon.paint',
  'dungeon.reveal', 'dungeon.setCurrent', 'dungeon.advance', 'dungeon.addToken', 'dungeon.updateToken',
  'dungeon.removeToken', 'dungeon.sync', 'dungeon.load', 'dungeon.addTrap', 'dungeon.updateTrap', 'dungeon.removeTrap',
  'dungeon.save', 'dungeon.deleteSave', 'dungeon.loadSave',
]);
const EDITOR_OPS = new Set(['battle.paint', 'battle.setMap', 'battle.setBg', 'hex.paint', 'hex.setHex']);
const OPEN_OPS = new Set(['log.add', 'dice.roll', 'adventure.add']);

export function canApply(op, user, state) {
  if (!op || typeof op.type !== 'string' || !TOUCHES[op.type]) return 'Unknown operation';
  if (user.role === 'dm') return true;
  if (DM_ONLY.has(op.type)) return 'Only the DM can do that';
  if (OPEN_OPS.has(op.type)) return true;
  if (EDITOR_OPS.has(op.type)) return state.meta.settings.playersCanEdit || 'The DM has locked map editing';

  const tokens = state.battle.tokens;
  const chars = state.party.chars;
  const ownsChar = id => chars[id]?.player === user.name;
  const editAll = state.meta.settings.playersCanEdit;

  switch (op.type) {
    case 'battle.addToken':
      if (op.token?.hidden) return 'Only the DM can add hidden tokens';
      return (op.token?.charId ? ownsChar(op.token.charId) : editAll) || 'You can only place your own character';
    case 'battle.updateToken':
      if (op.patch && 'hidden' in op.patch) return 'Only the DM can hide tokens';
      return ownsToken(state, user, tokens[op.id]) || editAll || 'Not your token';
    case 'battle.removeToken':
    case 'battle.moveToken':
    case 'battle.setInit':
    case 'battle.turnState':
      return ownsToken(state, user, tokens[op.id]) || editAll || 'Not your token';
    case 'battle.action':
      return ownsToken(state, user, tokens[op.actorId]) || 'Not your token';
    case 'battle.concentration':
      return (op.charId ? ownsChar(op.charId) : ownsToken(state, user, tokens[op.tokenId])) || 'Not your creature';
    case 'hex.vote': {
      if (op.cancel) return state.hex.vote?.by === user.name || 'Only the DM or whoever proposed it can call off the vote';
      if (!travelVoters(state).includes(user.name)) return 'Only players with a character in the party can vote';
      return true;
    }
    case 'battle.combatNext': {
      const c = state.battle.combat;
      return ownsToken(state, user, tokens[c.order[c.turn]?.id]) || 'It is not your turn';
    }
    case 'party.upsertChar': {
      const existing = chars[op.char?.id];
      if (existing && existing.player !== user.name) return 'Not your character';
      op.char.player = user.name;
      return true;
    }
    case 'party.claim':
      return (!chars[op.id]?.player || ownsChar(op.id)) || 'Already claimed';
    case 'party.updateChar':
      if (op.patch && 'player' in op.patch) return 'Only the DM can reassign characters';
      return ownsChar(op.id) || 'Not your character';
    case 'party.hp':
    case 'party.slot':
    case 'party.rest':
      return ownsChar(op.id) || 'Not your character';
    // The shared party stash is open to everyone; a character's bag only to its player
    case 'party.item':
    case 'party.itemRemove':
      return op.owner === 'party' || ownsChar(op.owner) || 'Not your character';
    case 'party.itemMove':
      return op.from === 'party' || ownsChar(op.from) || 'Not your character';
    // Gold: anyone can use the party purse; a character's purse is its player's
    case 'party.gold':
      return op.owner === 'party' || ownsChar(op.owner) || 'Not your character';
    // Dungeon: players move their own characters, carry their own torches,
    // and anyone with a living character can lead the party through an exit
    case 'dungeon.move':
      if (!op.charId) return 'Only the DM can move monsters';
      if (state.dungeon.pending) return FROZEN;
      return ownsChar(op.charId) || 'Not your character';
    // The character on the trap rolls their own save; only the DM decides it outright
    case 'dungeon.trapSave': {
      const p = state.dungeon.pending;
      if (!p) return 'There is no trap to save against';
      if (op.result) return 'Only the DM can decide the save';
      return ownsChar(p.charId) || 'Only that character\'s player can roll the save';
    }
    case 'dungeon.torch':
      if (op.free) return 'Only the DM can hand out torches';
      return ownsChar(op.charId) || 'Not your character';
    case 'dungeon.travel': {
      if (!travelVoters(state).includes(user.name)) return 'Only players with a living character can lead the party';
      if (state.dungeon.pending) return FROZEN;
      if (travelNeedsVote(state.dungeon, op.dir)) return 'The party has to agree on that: put it to a vote';
      return exitFound(state.dungeon, op.dir);
    }
    case 'dungeon.vote': {
      if (op.cancel) return state.dungeon.vote?.by === user.name || 'Only the DM or whoever proposed it can call off the vote';
      if (!travelVoters(state).includes(user.name)) return 'Only players with a living character can vote';
      if (state.dungeon.pending && op.dir) return FROZEN;
      return op.dir ? exitFound(state.dungeon, op.dir) : true;
    }
    case 'adventure.update':
    case 'adventure.remove': {
      const e = state.adventure.find(x => x.id === op.id);
      return (e && e.by === user.name) || 'You can only edit your own entries';
    }
  }
  return 'Not allowed';
}

// ------------------------------------------------------------
// Reducer
// ------------------------------------------------------------

export function applyOp(state, op) {
  const fn = REDUCERS[op.type];
  if (!fn) throw new Error('Unknown op ' + op.type);
  fn(state, op);
  delete op._logN;
  delete op._advN;
  return touchedSections(op);
}

// What a 'battle.action' added to the stats, kept on its log entry as `undo`
// (DM only) so that 'log.remove' can take exactly that back out.
const numbersAdded = (before = {}, after) => {
  const out = {};
  for (const [k, v] of Object.entries(after)) {
    if (typeof v === 'number' && k !== 'maxHit' && v !== (before[k] || 0)) out[k] = v - (before[k] || 0);
  }
  return out;
};
const eachAdded = (before, after) => Object.fromEntries(Object.entries(after)
  .map(([k, v]) => [k, numbersAdded(before[k], v)]).filter(([, d]) => Object.keys(d).length));

function recordUndo(s, op, act) {
  const before = JSON.parse(JSON.stringify(s.stats));
  const enc = currentEncounter(s);
  const damage = { ...enc?.damage }, kills = enc?.kills.length || 0;
  act();
  const entry = s.log.findLast(e => e.id.startsWith(op.id + ':') && REMOVABLE.has(e.kind));
  if (!entry) return;
  const undo = entry.undo = { actors: eachAdded(before.actors, s.stats.actors), dice: eachAdded(before.dice, s.stats.dice), party: numbersAdded(before.party, s.stats.party) };
  if (enc) undo.enc = { id: enc.id, damage: numbersAdded(damage, enc.damage), kills: enc.kills.slice(kills) };
  // Biggest hit: this action's own, and the record it broke (if it did)
  const actor = s.battle.tokens[op.actorId];
  const key = actor ? statKeyFor(s, actor) : npcStatKey(s, op.actorName || 'Someone');
  const best = (op.results || []).reduce((m, r) => ((r.damage || 0) > (m?.damage || 0) ? r : m), null);
  const now = s.stats.actors[key], was = before.actors[key];
  if (best && now) {
    undo.hit = { key, n: best.damage, desc: `${op.action.name} → ${best.targetName || 'target'}` };
    if (now.maxHit > (was?.maxHit || 0)) {
      undo.hit.desc = now.maxHitDesc;
      undo.record = { n: was?.maxHit || 0, desc: was?.maxHitDesc || '', op: was?.maxHitOp || null };
      now.maxHitOp = op.id;
    }
  }
}

function takeBack(from, added) {
  for (const [k, n] of Object.entries(added || {})) if (k in from) from[k] = Math.max(0, from[k] - n);
}
const isBlank = o => Object.values(o).every(v => typeof v !== 'number' || v === 0);

function undoStats(s, opId, undo) {
  const { actors, dice, party } = s.stats;
  for (const [k, d] of Object.entries(undo.actors)) if (actors[k]) takeBack(actors[k], d);
  for (const [k, d] of Object.entries(undo.dice)) if (dice[k]) { takeBack(dice[k], d); if (isBlank(dice[k])) delete dice[k]; }
  takeBack(party, undo.party);
  if (undo.record) {
    // Later records that broke this one now stand on what came before it
    for (const e of s.log) if (e.undo?.record?.op === opId) e.undo.record = undo.record;
    const a = actors[undo.hit.key];
    if (a?.maxHitOp === opId) {
      const next = s.log.reduce((m, e) => (e.undo?.hit?.key === undo.hit.key && e.undo.hit.n > m.n
        ? { ...e.undo.hit, op: e.id.slice(0, e.id.lastIndexOf(':')), from: e } : m), undo.record);
      if (next.from) next.from.undo.record = undo.record;
      Object.assign(a, { maxHit: next.n, maxHitDesc: next.desc, maxHitOp: next.op });
    }
  }
  for (const k of Object.keys(undo.actors)) if (actors[k] && isBlank(actors[k])) delete actors[k];
  const enc = undo.enc && s.encounters.find(e => e.id === undo.enc.id);
  if (enc) {
    takeBack(enc.damage, undo.enc.damage);
    for (const k of Object.keys(undo.enc.damage)) if (!enc.damage[k]) delete enc.damage[k];
    for (const k of undo.enc.kills) {
      const i = enc.kills.findIndex(x => x.by === k.by && x.target === k.target);
      if (i >= 0) enc.kills.splice(i, 1);
    }
  }
}

// Log entries the DM can remove: attacks, spells and heals
const REMOVABLE = new Set(['attack', 'heal']);
export const canRemoveEntry = e => REMOVABLE.has(e.kind);

const REDUCERS = {
  // ---------------- Battle map ----------------
  'battle.paint'(s, op) {
    for (const p of op.cells || []) {
      const cell = s.map.cells[p.r]?.[p.c];
      if (!cell) continue;
      if ('terrain' in p) cell.terrain = p.terrain;
      if ('elevation' in p) cell.elevation = p.elevation;
      if ('feature' in p) cell.feature = p.feature;
    }
  },

  'battle.setMap'(s, op) {
    const m = op.map;
    s.map = {
      width: m.width, height: m.height,
      cells: makeCells(m.width, m.height, m.cells),
      bg: m.bg === undefined ? s.map.bg : m.bg,
      vision: m.vision === undefined ? s.map.vision : m.vision,
    };
    if (op.tokens) s.battle.tokens = op.tokens;
    for (const t of Object.values(s.battle.tokens)) {
      if (t.col >= m.width || t.row >= m.height) delete s.battle.tokens[t.id];
    }
  },

  'battle.setBg'(s, op) { s.map.bg = op.bg; },

  'battle.addToken'(s, op) { s.battle.tokens[op.token.id] = op.token; },

  'battle.updateToken'(s, op) {
    const t = s.battle.tokens[op.id];
    if (!t) return;
    const patch = { ...op.patch };
    // HP / conditions on PC tokens belong to the character sheet
    const ch = t.charId && s.party.chars[t.charId];
    if (ch) {
      for (const k of ['hp', 'maxHp', 'tempHp', 'ac', 'conditions']) {
        if (k in patch) { ch[k] = patch[k]; delete patch[k]; }
      }
    }
    Object.assign(t, patch);
  },

  // Full-replace of specific tokens (server → players after redaction)
  'battle.setTokens'(s, op) {
    for (const [id, t] of Object.entries(op.tokens || {})) {
      if (t) s.battle.tokens[id] = t; else delete s.battle.tokens[id];
    }
  },

  'battle.removeToken'(s, op) {
    delete s.battle.tokens[op.id];
    const c = s.battle.combat;
    const idx = c.order.findIndex(o => o.id === op.id);
    if (idx >= 0) {
      c.order.splice(idx, 1);
      if (idx < c.turn) c.turn--;
      if (c.turn >= c.order.length) c.turn = 0;
    }
  },

  'battle.moveToken'(s, op) {
    const t = s.battle.tokens[op.id];
    if (!t || !op.path?.length) return;
    const [col, row] = op.path[op.path.length - 1];
    t.col = col; t.row = row;
    const c = s.battle.combat;
    if (c.active && op.cost) {
      const ts = c.turnState[op.id] ||= {};
      ts.moved = (ts.moved || 0) + op.cost;
    }
  },

  'battle.turnState'(s, op) {
    const c = s.battle.combat;
    c.turnState[op.id] = { ...(c.turnState[op.id] || {}), ...op.patch };
  },

  'battle.action'(s, op) {
    // Players receive an already-resolved copy just to play the animation;
    // the real state changes reach them in a redacted 'patch' message.
    if (op.fx) return;
    recordUndo(s, op, () => resolveBattleAction(s, op));
  },

  'battle.setInit'(s, op) {
    const c = s.battle.combat;
    const t = s.battle.tokens[op.id];
    if (t) t.initiative = op.initiative;
    const cur = c.order[c.turn]?.id;
    const o = c.order.find(x => x.id === op.id);
    if (o) o.init = op.initiative;
    else if (c.active && t) c.order.push({ id: op.id, init: op.initiative });
    c.order.sort((a, b) => b.init - a.init);
    const idx = c.order.findIndex(x => x.id === cur);
    if (idx >= 0) c.turn = idx;
  },

  'battle.combatStart'(s, op) {
    const order = [...(op.order || [])].sort((a, b) => b.init - a.init);
    for (const o of order) if (s.battle.tokens[o.id]) s.battle.tokens[o.id].initiative = o.init;
    s.battle.combat = { active: true, round: 1, turn: 0, order, encId: op.encId, turnState: {} };
    const participants = order.map(o => {
      const t = s.battle.tokens[o.id];
      return t ? { name: tokenView(s, t).name, pc: !!t.charId } : null;
    }).filter(Boolean);
    s.encounters.push({
      id: op.encId, name: op.name || `Encounter ${s.encounters.length + 1}`,
      start: op.ts, end: null, rounds: 1, participants, damage: {}, kills: [], notes: '',
    });
    s.stats.party.encounters++;
    s.stats.party.rounds++;
    pushLog(s, op, { kind: 'combat', text: `⚔ Combat begins: ${op.name || 'Encounter'} — Round 1` });
  },

  'battle.combatNext'(s, op) {
    const c = s.battle.combat;
    if (!c.active || !c.order.length) return;
    const prev = c.order[c.turn]?.id;
    if (prev) delete c.turnState[prev];
    // Advance, skipping the dead (and tokens removed from the map)
    for (let guard = 0; guard < c.order.length; guard++) {
      c.turn++;
      if (c.turn >= c.order.length) {
        c.turn = 0;
        c.round++;
        s.stats.party.rounds++;
        const enc = currentEncounter(s);
        if (enc) enc.rounds = c.round;
        pushLog(s, op, { kind: 'combat', text: `Round ${c.round}` });
      }
      const t = s.battle.tokens[c.order[c.turn]?.id];
      if (t && !tokenView(s, t).conditions.includes('dead')) break;
    }
    const t = s.battle.tokens[c.order[c.turn]?.id];
    if (t) delete c.turnState[t.id];
  },

  'battle.combatPrev'(s) {
    const c = s.battle.combat;
    if (!c.active || !c.order.length) return;
    if (c.turn === 0) {
      if (c.round > 1) { c.round--; c.turn = c.order.length - 1; }
    } else c.turn--;
  },

  'battle.combatEnd'(s, op) {
    const c = s.battle.combat;
    if (!c.active) return;
    const enc = currentEncounter(s);
    if (enc) {
      enc.end = op.ts;
      enc.rounds = c.round;
      const foes = enc.kills.filter(k => !enc.participants.find(p => p.name === k.target && p.pc));
      pushAdventure(s, op, {
        icon: 'swords', title: `${enc.name} ended`,
        text: `${c.round} round${c.round === 1 ? '' : 's'}` + (foes.length ? `, ${foes.length} foe${foes.length === 1 ? '' : 's'} defeated` : '') + '.',
      });
    }
    pushLog(s, op, { kind: 'combat', text: `Combat ends after ${c.round} round${c.round === 1 ? '' : 's'}.` });
    s.battle.combat = emptyCombat();
  },

  'battle.saveMap'(s, op) {
    s.maps[op.name] = {
      width: s.map.width, height: s.map.height, cells: s.map.cells, bg: s.map.bg, vision: s.map.vision,
      tokens: op.withTokens ? s.battle.tokens : null, saved: op.ts,
    };
  },

  'battle.setVision'(s, op) {
    s.map.vision = { mode: op.vision?.mode || 'off', ambient: op.vision?.ambient || 'bright' };
  },

  // Resolve a pending concentration check (op.d20 + op.bonus vs the oldest DC),
  // or drop concentration (op.drop). The roller sends its CON save bonus,
  // since players' copies of monsters don't carry save bonuses.
  'battle.concentration'(s, op) {
    const tok = op.tokenId ? s.battle.tokens[op.tokenId] : null;
    const rec = op.charId ? s.party.chars[op.charId] : tok && creatureRecord(s, tok);
    if (!rec) return;
    const name = op.charId ? rec.name : tokenView(s, tok).name;
    const extra = tok?.hidden ? { secret: true } : {};
    if (op.drop) {
      if (!(rec.conditions || []).includes('concentrating')) return;
      pushLog(s, op, { kind: 'conc', text: `${name} stops concentrating on ${endConcentration(rec)}.`, ...extra });
      return;
    }
    const dc = rec.concChecks?.[0];
    if (!dc || op.d20 == null) return;
    const total = (op.d20 | 0) + (op.bonus | 0);
    recordD20(s, op.by, [op.d20 | 0]);
    if (total >= dc) {
      rec.concChecks.shift();
      pushLog(s, op, { kind: 'conc', text: `${name} keeps concentrating${rec.concentration ? ` on ${rec.concentration}` : ''} (CON save ${total} vs DC ${dc}).`, ...extra });
    } else {
      pushLog(s, op, { kind: 'conc', text: `${name} fails a DC ${dc} Constitution save (${total}) and loses concentration on ${endConcentration(rec)}.`, ...extra });
    }
  },

  'battle.loadMap'(s, op) {
    const m = s.maps[op.name];
    if (!m) return;
    REDUCERS['battle.setMap'](s, { map: m, tokens: m.tokens ? JSON.parse(JSON.stringify(m.tokens)) : undefined });
  },

  'battle.deleteMap'(s, op) { delete s.maps[op.name]; },

  // ---------------- Hexcrawl ----------------
  'hex.paint'(s, op) {
    for (const p of op.hexes || []) {
      const h = { ...(s.hex.hexes[p.k] || {}) };
      for (const [k, v] of Object.entries(p.patch || {})) {
        if (v === null || v === '') delete h[k]; else h[k] = v;
      }
      if (Object.keys(h).length) s.hex.hexes[p.k] = h; else delete s.hex.hexes[p.k];
    }
  },

  // Full-replace of specific hexes (server → players after redaction)
  'hex.setMany'(s, op) {
    for (const [k, v] of Object.entries(op.hexes || {})) {
      if (v) s.hex.hexes[k] = v; else delete s.hex.hexes[k];
    }
    if ('party' in op) s.hex.party = op.party;
    if ('caravan' in op) s.hex.caravan = op.caravan;
  },

  'hex.setHex'(s, op) {
    if (op.data && Object.keys(op.data).length) s.hex.hexes[op.k] = op.data;
    else delete s.hex.hexes[op.k];
  },

  'hex.config'(s, op) { Object.assign(s.hex, op.patch); },

  // The DM's caravan marker: op.to places or moves it, null removes it
  'hex.moveCaravan'(s, op) {
    const to = op.to;
    s.hex.caravan = Array.isArray(to) && to.length === 2 ? [+to[0], +to[1]] : null;
  },

  'hex.moveParty'(s, op) {
    const from = s.hex.party;
    s.hex.vote = null;
    const [c, r] = op.to;
    s.hex.party = [c, r];
    for (const [nc, nr] of [[c, r], ...hexNeighbors(c, r, s.hex.orientation)]) {
      if (nc < 0 || nr < 0 || nc >= s.hex.cols || nr >= s.hex.rows) continue;
      const k = hexKey(nc, nr);
      s.hex.hexes[k] = { ...(s.hex.hexes[k] || {}), revealed: true };
    }
    if (from && op.dist) {
      s.stats.party.hexes += op.dist;
      const dest = s.hex.hexes[hexKey(c, r)] || {};
      const where = dest.label || op.terrainLabel || 'the wilds';
      const byRoad = op.road ? `, ${op.road === op.dist ? 'all' : op.road} of them along the road` : '';
      const text = `The party travels ${op.dist} hex${op.dist === 1 ? '' : 'es'} (${op.dist * (s.hex.milesPerHex || 6)} mi) to ${where}${byRoad}.`;
      pushAdventure(s, op, { icon: 'boot', title: `Day ${s.hex.day}: Travel`, text });
    }
  },

  // Party travel by vote: op.to proposes a destination (the proposer agrees),
  // op.agree casts a vote on op.voteId, op.cancel calls it off. Once every
  // player with a living character agrees, the party sets off. The route is
  // worked out here, where the whole map is known (players' copies are fogged).
  'hex.vote'(s, op) {
    const hx = s.hex;
    if (op.cancel) {
      if (hx.vote && (!op.voteId || hx.vote.id === op.voteId)) hx.vote = null;
      return;
    }
    if (op.to) {
      const [c, r] = op.to.map(n => n | 0);
      if (!hx.party || c < 0 || r < 0 || c >= hx.cols || r >= hx.rows || (c === hx.party[0] && r === hx.party[1])) return;
      hx.vote = { id: op.id, to: [c, r], by: op.by, ts: op.ts, votes: {} };
      if (travelVoters(s).includes(op.by)) hx.vote.votes[op.by] = true;
    } else {
      if (!hx.vote || hx.vote.id !== op.voteId) return;
      hx.vote.votes[op.by] = !!op.agree;
    }
    const v = hx.vote;
    const voters = travelVoters(s);
    if (!voters.length || !voters.every(n => v.votes[n] === true)) return;
    const route = travelRoute(hx, hx.party, v.to);
    const terrain = hx.hexes[hexKey(...v.to)]?.terrain;
    REDUCERS['hex.moveParty'](s, {
      id: op.id, ts: op.ts, by: op.by, to: v.to, dist: route?.steps || 0, road: route?.roadSteps || 0,
      terrainLabel: HEX_TERRAINS[terrain]?.label?.toLowerCase(),
    });
  },

  'hex.advanceDay'(s, op) {
    const n = Math.max(1, op.n | 0);
    s.hex.day += n;
    s.stats.party.days += n;
    pushAdventure(s, op, { icon: 'sun', title: `Day ${s.hex.day} dawns`, text: op.note || '' });
  },

  // ---------------- Party ----------------
  'party.upsertChar'(s, op) {
    const prev = s.party.chars[op.char.id];
    const ch = { ...op.char };
    if (prev && op.keepLive) {
      // Re-imports keep the table's live tracking (HP, slots used, conditions)
      ch.hp = Math.min(prev.hp, ch.maxHp);
      ch.tempHp = prev.tempHp;
      ch.conditions = prev.conditions;
      ch.deathSaves = prev.deathSaves;
      ch.hitDice = hitDiceFor(ch.classes, hitDiceOf(prev));
      // Once gold changes at the table, the table's count wins over the sheet's
      if (prev.goldTracked) { ch.gold = prev.gold; ch.goldTracked = true; }
      ch.layOnHands = prev.layOnHands;
      ch.player = prev.player ?? ch.player;
      ch.color = prev.color || ch.color;
      // Imported gear is replaced; items added at the table stay
      ch.inventory = [...(ch.inventory || []), ...(prev.inventory || []).filter(it => !it.ddb)];
    }
    if (prev && !('inventory' in op.char)) ch.inventory = prev.inventory;
    s.party.chars[ch.id] = ch;
    if (!prev) {
      pushAdventure(s, op, { icon: 'user', title: `${ch.name} joins the party`, text: describeChar(ch) });
    } else if ((ch.level || 0) > (prev.level || 0)) {
      pushAdventure(s, op, { icon: 'star', title: `${ch.name} reached level ${ch.level}!`, text: describeChar(ch) });
    }
  },

  'party.updateChar'(s, op) {
    const ch = s.party.chars[op.id];
    if (ch) Object.assign(ch, op.patch);
  },

  'party.claim'(s, op) {
    const ch = s.party.chars[op.id];
    if (ch) ch.player = op.release ? null : op.by;
  },

  'party.hp'(s, op) {
    const ch = s.party.chars[op.id];
    if (!ch) return;
    const fake = { charId: op.id };
    let text;
    if (op.mode === 'damage') {
      const r = damageCreature(s, fake, op.amount, false);
      actorStats(s, 'pc:' + op.id, ch.name, true).dmgTaken += r.dealt;
      text = `${ch.name} takes ${op.amount} damage` + (r.downed ? ' and falls unconscious!' : '.');
      if (r.downed) { actorStats(s, 'pc:' + op.id, ch.name, true).downs++; s.stats.party.downs++; }
      if (r.concLost || r.concDc) { pushLog(s, op, { kind: 'attack', text }); text = null; concentrationLog(s, op, ch.name, r, false); }
    } else if (op.mode === 'heal') {
      const healed = healCreature(s, fake, op.amount);
      text = `${ch.name} regains ${healed} HP.`;
    } else if (op.mode === 'temp') {
      ch.tempHp = Math.max(ch.tempHp || 0, op.amount | 0);
      text = `${ch.name} gains ${op.amount} temporary HP.`;
    } else if (op.mode === 'set') {
      ch.hp = Math.max(0, Math.min(ch.maxHp, op.amount | 0));
      return;
    }
    if (text) pushLog(s, op, { kind: op.mode === 'damage' ? 'attack' : 'heal', text });
  },

  'party.slot'(s, op) {
    const ch = s.party.chars[op.id];
    if (!ch) return;
    const slot = op.level === 'pact' ? ch.pact : ch.slots?.find(x => x.level === op.level);
    if (slot) slot.used = Math.max(0, Math.min(slot.max, op.used | 0));
  },

  // Short rest: spend hit dice (op.hitDice[id] = [{ die, value }], rolled by the
  // client) and/or a flat op.heal[id]. Long rest: full HP, half the hit dice
  // back, slots, Lay on Hands, and every concentration spell ends.
  'party.rest'(s, op) {
    const ids = op.id === 'all' ? Object.keys(s.party.chars) : [op.id];
    const gains = [];
    for (const id of ids) {
      const ch = s.party.chars[id];
      if (!ch || (ch.conditions || []).includes('dead')) continue;
      const before = ch.hp || 0;
      const hd = hitDiceFor(ch.classes, hitDiceOf(ch));
      let diceNote = '';
      if (ch.pact) ch.pact.used = 0;
      if (op.kind === 'long') {
        ch.hp = ch.maxHp;
        ch.tempHp = 0;
        for (const sl of ch.slots || []) sl.used = 0;
        ch.deathSaves = { success: 0, fail: 0 };
        removeCondition(ch, 'unconscious');
        endConcentration(ch);
        let back = Math.max(1, Math.floor(hd.reduce((n, d) => n + d.max, 0) / 2));
        let regained = 0;
        for (const d of hd) {
          const k = Math.min(d.used, back);
          d.used -= k; back -= k; regained += k;
        }
        if (regained) diceNote = `${regained} hit ${regained === 1 ? 'die' : 'dice'} back`;
        if (ch.layOnHands) ch.layOnHands.used = 0;
      } else {
        let heal = Math.max(0, op.heal?.[id] | 0);
        const spent = [];
        for (const { die, value } of op.hitDice?.[id] || []) {
          const d = hd.find(x => x.die === die);
          if (!d || d.used >= d.max) continue;
          d.used++;
          const v = Math.max(1, Math.min(die, value | 0));
          heal += hitDieHeal(ch, v);
          spent.push(`d${die}: ${v}`);
        }
        if (spent.length) diceNote = `${spent.length} hit ${spent.length === 1 ? 'die' : 'dice'} — ${spent.join(', ')}`;
        if (heal) healCreature(s, { charId: id }, heal);
      }
      ch.hitDice = hd;
      const gained = (ch.hp || 0) - before;
      if (gained || diceNote) gains.push(`${ch.name} +${gained} HP${diceNote ? ` (${diceNote})` : ''}`);
    }
    // Monsters and summons stop concentrating too: hours have passed
    if (op.kind === 'long' && op.id === 'all') {
      for (const t of Object.values(s.battle.tokens)) {
        if (!t.charId && (t.conditions || []).includes('concentrating')) endConcentration(t);
      }
    }
    const who = op.id === 'all' ? 'The party' : s.party.chars[op.id]?.name || 'Someone';
    const detail = op.id === 'all' ? gains.join('; ') : gains[0]?.replace(/^.*? \+/, '+');
    pushLog(s, op, { kind: 'heal', text: `${who} takes a ${op.kind} rest${detail ? ': ' + detail : ''}.` });
  },

  // Gold in whole gp. amount > 0 adds, < 0 spends (never below 0); with
  // op.to, moves that much from op.owner's purse to another (or the party's)
  'party.gold'(s, op) {
    const amount = Math.trunc(+op.amount || 0);
    const purse = o => (o === 'party' ? s.party : s.party.chars[o]);
    const from = purse(op.owner);
    if (!from || !amount) return;
    const name = o => (o === 'party' ? 'the party purse' : s.party.chars[o].name);
    const gp = n => `${n.toLocaleString('en-US')} gp`;
    if (op.to) {
      const to = purse(op.to);
      const n = Math.min(Math.abs(amount), from.gold || 0);
      if (!to || to === from || !n) return;
      from.gold = (from.gold || 0) - n;
      to.gold = (to.gold || 0) + n;
      from.goldTracked = to.goldTracked = true;
      const who = op.owner === 'party' ? 'The party purse' : name(op.owner);
      pushLog(s, op, { kind: 'note', text: `${who} ${op.owner === 'party' ? 'pays out' : 'gives'} ${gp(n)} to ${name(op.to)}.` });
      return;
    }
    const before = from.gold || 0;
    from.gold = Math.max(0, before + amount);
    from.goldTracked = true;
    const n = Math.abs(from.gold - before);
    if (!n) return;
    const who = op.owner === 'party' ? 'The party purse' : name(op.owner);
    pushLog(s, op, { kind: 'note', text: `${who} ${amount > 0 ? 'gains' : 'spends'} ${gp(n)}${op.note ? ` (${String(op.note).slice(0, 80)})` : ''}. Now ${gp(from.gold)}.` });
  },

  'party.item'(s, op) {
    const list = bagOf(s, op.owner);
    if (!list || !op.item?.id) return;
    const item = { ...op.item, qty: Math.max(1, op.item.qty | 0) };
    const i = list.findIndex(x => x.id === item.id);
    if (i >= 0) list[i] = item; else list.push(item);
  },

  'party.itemRemove'(s, op) {
    const list = bagOf(s, op.owner);
    const i = list ? list.findIndex(x => x.id === op.itemId) : -1;
    if (i >= 0) list.splice(i, 1);
  },

  // Give / stash: moves op.qty of a stack (all of it by default), merging
  // into a matching unequipped stack at the destination
  'party.itemMove'(s, op) {
    const from = bagOf(s, op.from), to = bagOf(s, op.to);
    const item = from?.find(x => x.id === op.itemId);
    if (!item || !to || from === to) return;
    const n = Math.max(1, Math.min(item.qty, op.qty || item.qty));
    const moved = { ...item, qty: n, equipped: false, ddb: false };
    if (n < item.qty) { item.qty -= n; moved.id = item.id + '-' + op.id; } else from.splice(from.indexOf(item), 1);
    const same = to.find(x => !x.equipped && x.name === moved.name && x.cat === moved.cat);
    if (same) same.qty += n; else to.push(moved);
  },

  'party.removeChar'(s, op) {
    delete s.party.chars[op.id];
    delete s.dungeon.pos[op.id];
    delete s.dungeon.torches[op.id];
    for (const t of Object.values(s.battle.tokens)) {
      if (t.charId === op.id) REDUCERS['battle.removeToken'](s, { id: t.id });
    }
  },

  // ---------------- Dungeon ----------------
  // A new room or hallway. op.loc: { id, name, kind, width, height, gx?, gy? }.
  // With op.from { loc, dir, pos } it opens off that exit (both sides get a
  // doorway and it's laid out next to it); otherwise it starts with an exit
  // out of the dungeon on its op.outside wall (south by default). The first
  // location becomes where the party is.
  'dungeon.addLocation'(s, op) {
    const d = s.dungeon;
    const L = op.loc || {};
    if (!L.id || d.locations[L.id]) return;
    const loc = makeLocation(L);
    if (op.from) {
      const A = d.locations[op.from.loc];
      const dir = op.from.dir;
      if (!A || !OPPOSITE[dir] || A.exits[dir]) return;
      const pa = clampExitPos(A, dir, op.from.pos);
      const pb = clampExitPos(loc, OPPOSITE[dir], op.toPos);
      A.exits[dir] = { pos: pa, to: loc.id };
      loc.exits[OPPOSITE[dir]] = { pos: pb, to: A.id };
      openWall(A, dir, pa);
      openWall(loc, OPPOSITE[dir], pb);
      placeBeside(A, dir, pa, loc, pb);
    } else {
      const dir = OPPOSITE[op.outside] ? op.outside : 's';
      const pos = clampExitPos(loc, dir);
      loc.exits[dir] = { pos, to: null };
      openWall(loc, dir, pos);
      if (L.gx === undefined) {
        // Beside everything already laid out
        const all = Object.values(d.locations);
        loc.gx = all.length ? Math.max(...all.map(x => x.gx + x.width)) + 2 : 0;
        loc.gy = 0;
      }
    }
    d.locations[loc.id] = loc;
    if (!d.current && !d.lastLoc) {
      enterLocation(s, loc, arrivalCell(loc));
      pushLog(s, op, { kind: 'travel', text: `The party stands in ${loc.name}.` });
    }
  },

  'dungeon.updateLocation'(s, op) {
    const loc = s.dungeon.locations[op.loc];
    if (!loc) return;
    const p = op.patch || {};
    if (typeof p.name === 'string') loc.name = p.name.trim().slice(0, 60) || loc.name;
    if (LOCATION_KINDS[p.kind]) loc.kind = p.kind;
    if (DUNGEON_AMBIENT[p.ambient]) loc.ambient = p.ambient;
    if (typeof p.notes === 'string') loc.notes = p.notes.slice(0, 4000);
    if (Number.isFinite(p.gx)) loc.gx = p.gx | 0;
    if (Number.isFinite(p.gy)) loc.gy = p.gy | 0;
    if (s.dungeon.current === loc.id) revealCurrent(s);
  },

  // Refused while the party is there, or if a neighbour would be left
  // without any exit; otherwise its neighbours' doorways are walled up
  'dungeon.removeLocation'(s, op) {
    const d = s.dungeon;
    const loc = d.locations[op.loc];
    if (!loc || d.current === loc.id) return;
    const back = [];
    for (const [dir, ex] of Object.entries(loc.exits)) {
      const B = ex.to && d.locations[ex.to];
      const bex = B?.exits[OPPOSITE[dir]];
      if (!bex || bex.to !== loc.id) continue;
      if (exitCount(B) <= 1) return;
      back.push([B, OPPOSITE[dir], bex.pos]);
    }
    for (const [B, dir, pos] of back) { delete B.exits[dir]; closeWall(B, dir, pos); }
    for (const t of Object.values(d.tokens)) if (t.loc === loc.id) delete d.tokens[t.id];
    for (const t of Object.values(d.traps || {})) if (t.loc === loc.id) delete d.traps[t.id];
    if (d.lastLoc === loc.id) d.lastLoc = null;
    delete d.locations[loc.id];
  },

  // op: { loc, dir } plus one of
  //   remove: true          — close the exit (and its other side); never the last one
  //   pos                   — move an existing doorway along its wall
  //   to: id | null, pos?   — add an exit to another location (null: out of the dungeon)
  'dungeon.setExit'(s, op) {
    const d = s.dungeon;
    const A = d.locations[op.loc];
    const dir = op.dir;
    if (!A || !OPPOSITE[dir]) return;
    const opp = OPPOSITE[dir];
    const ex = A.exits[dir];
    if (op.remove) {
      if (!ex || exitCount(A) <= 1) return;
      const B = ex.to && d.locations[ex.to];
      const bex = B?.exits[opp];
      if (bex && bex.to === A.id) {
        if (exitCount(B) <= 1) return;
        delete B.exits[opp];
        closeWall(B, opp, bex.pos);
      }
      delete A.exits[dir];
      closeWall(A, dir, ex.pos);
      return;
    }
    if (ex) {
      if (op.pos === undefined) return;
      const pos = clampExitPos(A, dir, op.pos);
      closeWall(A, dir, ex.pos);
      ex.pos = pos;
      openWall(A, dir, pos);
      return;
    }
    if (op.to === undefined) return;
    const pos = clampExitPos(A, dir, op.pos);
    if (op.to !== null) {
      const B = d.locations[op.to];
      if (!B || B.id === A.id || B.exits[opp]) return;
      const pb = clampExitPos(B, opp, op.toPos);
      B.exits[opp] = { pos: pb, to: A.id };
      openWall(B, opp, pb);
    }
    A.exits[dir] = { pos, to: op.to };
    openWall(A, dir, pos);
  },

  'dungeon.paint'(s, op) {
    const loc = s.dungeon.locations[op.loc];
    if (!loc) return;
    for (const p of op.cells || []) {
      const cell = loc.cells[p.r]?.[p.c];
      if (!cell) continue;
      if ('terrain' in p) cell.terrain = p.terrain;
      if ('elevation' in p) cell.elevation = p.elevation;
      if ('feature' in p) cell.feature = p.feature;
    }
    if (s.dungeon.current === loc.id) revealCurrent(s);
  },

  // DM: reveal (op.all) or forget (!op.all) a whole location on the party's map
  // With no op.loc, every location. Forgetting makes a location unexplored
  // again: dark on the map, off the players' dungeon map, and heading back
  // into it needs a vote. What the party can see right now stays seen.
  'dungeon.reveal'(s, op) {
    const d = s.dungeon;
    const locs = op.loc ? [d.locations[op.loc]].filter(Boolean) : Object.values(d.locations);
    for (const loc of locs) {
      loc.seen = (op.all ? '1' : '0').repeat(loc.width * loc.height);
      loc.visited = !!op.all;
    }
    if (locs.some(l => l.id === d.current)) revealCurrent(s);
  },

  // DM: put the party in a location (op.dir: arrive through that exit),
  // or take it out of the dungeon (op.loc null)
  'dungeon.setCurrent'(s, op) {
    const d = s.dungeon;
    if (op.loc === null) { leaveDungeon(s, op); return; }
    const loc = d.locations[op.loc];
    if (!loc) return;
    const wasOut = !d.current;
    enterLocation(s, loc, arrivalCell(loc, op.dir));
    pushLog(s, op, { kind: 'travel', text: `The party ${wasOut ? 'enters the dungeon at' : 'is now in'} ${loc.name}.` });
    if (wasOut) pushAdventure(s, op, { icon: 'boot', title: 'Into the dungeon', text: `The party enters ${loc.name}.` });
  },

  // The party goes through an exit of where it is: one exploration turn passes.
  // From outside the dungeon, it goes back in where it last came out.
  'dungeon.travel'(s, op) {
    const d = s.dungeon;
    const A = d.locations[d.current];
    if (!A) {
      const back = d.locations[d.lastLoc];
      const loc = back && DIRS.some(k => back.exits[k]?.to === null) ? back
        : Object.values(d.locations).find(l => DIRS.some(k => l.exits[k]?.to === null));
      if (!loc) return;
      const dir = DIRS.find(k => loc.exits[k]?.to === null);
      advanceDungeon(s, op, 1);
      enterLocation(s, loc, arrivalCell(loc, dir));
      pushLog(s, op, { kind: 'travel', text: `The party enters the dungeon at ${loc.name}.` });
      pushAdventure(s, op, { icon: 'boot', title: 'Into the dungeon', text: `The party enters ${loc.name}.` });
      return;
    }
    const ex = A.exits[op.dir];
    if (!ex) return;
    if (ex.to === null) { leaveDungeon(s, op); return; }
    const B = d.locations[ex.to];
    if (!B) return;
    advanceDungeon(s, op, 1);
    enterLocation(s, B, arrivalCell(B, OPPOSITE[op.dir]));
    pushLog(s, op, { kind: 'travel', text: `The party heads ${DIR_NAME[op.dir]} into ${B.name}. (${fmtDungeonTime(d.turn)} in the dungeon)` });
  },

  // A vote on going through an exit (see travelNeedsVote): op.dir proposes
  // it (the proposer agrees), op.agree casts a vote on op.voteId, op.cancel
  // calls it off. Once every player with a living character agrees, the party
  // goes. The DM skips it with a plain dungeon.travel.
  'dungeon.vote'(s, op) {
    const d = s.dungeon;
    if (op.cancel) {
      if (d.vote && (!op.voteId || d.vote.id === op.voteId)) d.vote = null;
      return;
    }
    if (op.dir) {
      const kind = travelNeedsVote(d, op.dir);
      if (!kind) return;
      d.vote = { id: op.id, loc: d.current, dir: op.dir, kind, by: op.by, ts: op.ts, votes: {} };
      if (travelVoters(s).includes(op.by)) d.vote.votes[op.by] = true;
    } else {
      if (!d.vote || d.vote.id !== op.voteId) return;
      d.vote.votes[op.by] = !!op.agree;
    }
    const v = d.vote;
    if (v.loc !== d.current) { d.vote = null; return; }
    const voters = travelVoters(s);
    if (!voters.length || !voters.every(n => v.votes[n] === true)) return;
    REDUCERS['dungeon.travel'](s, { id: op.id, ts: op.ts, by: op.by, dir: v.dir });
  },

  // Move a character (op.charId) or, for the DM, a monster (op.tokenId) in the
  // current location. The path is cut short where it meets a wall, which a
  // player walking into unexplored darkness can't know about.
  'dungeon.move'(s, op) {
    const d = s.dungeon;
    const loc = d.locations[d.current];
    if (!loc) return;
    if (op.charId) {
      if (!s.party.chars[op.charId] || d.pending) return;
      const start = partyPos(s, op.charId);
      if (!start) return;
      let path = validPath(loc, start, op.path);
      // A hidden trap stops the walk where it is, and freezes the party
      // until the character's save against it is settled
      const hit = path.findIndex((p, i) => i > 0 && armedTrapAt(d, loc.id, p[0], p[1]));
      if (hit > 0) {
        const [c, r] = path[hit];
        path = path.slice(0, hit + 1);
        const trap = armedTrapAt(d, loc.id, c, r);
        d.pending = { id: op.id, trap: trap.id, charId: op.charId, from: [...path[hit - 1]], at: [c, r], save: trap.save };
      }
      op.path = path;
      d.pos[op.charId] = [...path[path.length - 1]];
      revealCurrent(s);
    } else {
      const t = d.tokens[op.tokenId];
      if (!t || t.loc !== loc.id) return;
      const path = validPath(loc, [t.col, t.row], op.path);
      op.path = path;
      [t.col, t.row] = path[path.length - 1];
    }
  },

  // Light (op.lit) or put out a character's torch. A burnt-out torch is
  // replaced from the character's pack; the DM may hand one out (op.free).
  'dungeon.torch'(s, op) {
    const d = s.dungeon;
    const ch = s.party.chars[op.charId];
    if (!ch) return;
    const t = d.torches[op.charId] ||= { lit: false, left: 0 };
    if (!op.lit) {
      if (!t.lit) return;
      t.lit = false;
      pushLog(s, op, { kind: 'torch', text: `${ch.name} puts out their torch (${t.left} min left).` });
    } else {
      if (t.lit) return;
      if (t.left > 0) {
        pushLog(s, op, { kind: 'torch', text: `${ch.name} relights their torch (${t.left} min left).` });
      } else {
        const item = (ch.inventory || []).find(it => isTorchItem(it) && it.qty > 0);
        if (item) {
          item.qty--;
          if (item.qty <= 0) ch.inventory.splice(ch.inventory.indexOf(item), 1);
        } else if (!op.free) return;
        t.left = TORCH_MINUTES;
        const n = torchesCarried(ch);
        pushLog(s, op, { kind: 'torch', text: `${ch.name} lights a torch${item ? ` (${n} left in the pack)` : ''}.` });
      }
      t.lit = true;
    }
    revealCurrent(s);
  },

  'dungeon.advance'(s, op) {
    const n = Math.max(1, Math.min(48, op.n | 0));
    advanceDungeon(s, op, n);
    pushLog(s, op, { kind: 'travel', text: `${n * TURN_MINUTES} minutes pass${op.note ? ` (${String(op.note).slice(0, 80)})` : ''}. ${fmtDungeonTime(s.dungeon.turn)} in the dungeon.` });
    revealCurrent(s);
  },

  'dungeon.addToken'(s, op) {
    const t = op.token;
    if (!t?.id || !s.dungeon.locations[t.loc]) return;
    s.dungeon.tokens[t.id] = { ...t };
  },
  'dungeon.updateToken'(s, op) {
    const t = s.dungeon.tokens[op.id];
    if (t) Object.assign(t, op.patch, { id: t.id, loc: t.loc });
  },
  'dungeon.removeToken'(s, op) { delete s.dungeon.tokens[op.id]; },

  // Replace the whole dungeon (a built-in one: op.dungeon { locations, tokens,
  // start }). The clock restarts; characters keep their torches. The party
  // stands at the start location's way in from outside.
  'dungeon.load'(s, op) {
    const src = op.dungeon;
    if (!src?.locations || typeof src.locations !== 'object') return;
    const traps = Object.fromEntries(Object.entries(src.traps || {}).map(([id, t]) => [id, { ...t, state: 'armed' }]));
    const d = s.dungeon = { ...emptyDungeon(), locations: src.locations, tokens: src.tokens || {}, traps, torches: s.dungeon.torches };
    const start = d.locations[src.start] || Object.values(d.locations)[0];
    if (!start) return;
    enterLocation(s, start, arrivalCell(start, DIRS.find(k => start.exits[k]?.to === null)));
    pushLog(s, op, { kind: 'travel', text: `The party stands at the entrance of ${String(op.name || 'the dungeon').slice(0, 80)}: ${start.name}.` });
  },

  // DM: save the dungeon as built (locations, monsters, traps) under op.name.
  // Loading it starts afresh: nothing explored, every trap armed, the party
  // at the way in.
  'dungeon.save'(s, op) {
    const d = s.dungeon;
    const name = String(op.name || '').trim().slice(0, 60);
    if (!name || !Object.keys(d.locations).length) return;
    const start = Object.values(d.locations).find(l => DIRS.some(k => l.exits[k]?.to === null)) || Object.values(d.locations)[0];
    s.dungeons[name] = JSON.parse(JSON.stringify({ locations: d.locations, tokens: d.tokens, traps: d.traps || {}, start: start.id, saved: op.ts }));
  },
  'dungeon.deleteSave'(s, op) { delete s.dungeons[op.name]; },
  'dungeon.loadSave'(s, op) {
    const src = s.dungeons[op.name];
    if (!src) return;
    const copy = JSON.parse(JSON.stringify(src));
    for (const loc of Object.values(copy.locations)) { loc.seen = '0'.repeat(loc.width * loc.height); loc.visited = false; }
    REDUCERS['dungeon.load'](s, { ...op, name: op.name, dungeon: copy });
  },

  // DM: hidden traps (see TRAP_STATES)
  'dungeon.addTrap'(s, op) {
    const t = op.trap;
    const loc = t && s.dungeon.locations[t.loc];
    if (!loc || t.col < 0 || t.row < 0 || t.col >= loc.width || t.row >= loc.height) return;
    (s.dungeon.traps ||= {})[t.id] = {
      id: t.id, loc: t.loc, col: t.col | 0, row: t.row | 0, name: String(t.name || 'Trap').slice(0, 60),
      save: ABILITY_NAMES[t.save] ? t.save : 'dex', dc: Math.max(1, Math.min(30, t.dc | 0 || 10)),
      damage: trapDamage(t.damage) || '', dmgType: TRAP_DAMAGE_TYPES.includes(t.dmgType) ? t.dmgType : 'piercing', state: 'armed',
    };
  },
  'dungeon.updateTrap'(s, op) {
    const t = s.dungeon.traps?.[op.id];
    if (!t) return;
    const p = op.patch || {};
    if ('name' in p) t.name = String(p.name || 'Trap').slice(0, 60);
    if (ABILITY_NAMES[p.save]) t.save = p.save;
    if ('dc' in p) t.dc = Math.max(1, Math.min(30, p.dc | 0 || 10));
    if ('damage' in p && trapDamage(p.damage) !== null) t.damage = trapDamage(p.damage);
    if (TRAP_DAMAGE_TYPES.includes(p.dmgType)) t.dmgType = p.dmgType;
    if (p.state in { armed: 1, found: 1, sprung: 1 }) t.state = p.state;
  },
  'dungeon.removeTrap'(s, op) {
    const d = s.dungeon;
    if (d.pending?.trap === op.id) d.pending = null;
    delete d.traps?.[op.id];
  },

  // The save against the trap the party is frozen on: the character's player
  // rolls (op.d20; the bonus comes from their sheet), or the DM decides
  // (op.result 'pass' | 'fail'). A pass: they spot it and step back. A fail:
  // it goes off and deals its damage, rolled with op.rand (numbers in [0, 1)
  // the sender rolled, since players don't know the trap's dice). Either way
  // the party can move again.
  'dungeon.trapSave'(s, op) {
    const d = s.dungeon;
    const p = d.pending;
    if (!p) return;
    const trap = d.traps?.[p.trap];
    const ch = s.party.chars[p.charId];
    d.pending = null;
    if (!trap || !ch) return;
    let pass, detail;
    if (op.result) {
      pass = op.result === 'pass';
      detail = 'the DM rules';
    } else {
      const d20 = Math.max(1, Math.min(20, op.d20 | 0));
      const total = d20 + saveBonus(ch, trap.save);
      recordD20(s, op.by, [d20]);
      pass = total >= trap.dc;
      detail = `${trap.save.toUpperCase()} save ${total} vs DC ${trap.dc}`;
    }
    const text = pass ? `${ch.name} noticed a trap!` : `${ch.name} has triggered a trap. Nice going!`;
    if (pass) d.pos[p.charId] = [...p.from];
    trap.state = pass ? 'found' : 'sprung';
    d.notice = { id: op.id, text, pass, charId: p.charId };
    pushLog(s, op, { kind: 'trap', text: `${text} (${trap.name}: ${detail})` });
    if (pass || !trap.damage) return;
    const rand = Array.isArray(op.rand) ? op.rand : [];
    let i = 0;
    const rng = () => { const v = rand[i++]; return typeof v === 'number' && v >= 0 && v < 1 ? v : 0.5; };
    const dmg = roll(trap.damage, { rng }).total;
    const r = damageCreature(s, { charId: ch.id }, dmg, false);
    actorStats(s, 'pc:' + ch.id, ch.name, true).dmgTaken += r.dealt;
    if (r.downed) { actorStats(s, 'pc:' + ch.id, ch.name, true).downs++; s.stats.party.downs++; }
    d.notice.damage = { amount: dmg, type: trap.dmgType, downed: r.downed, killed: r.killed };
    pushLog(s, op, { kind: 'trap', text: `${ch.name} takes ${dmg} ${trap.dmgType} damage` + (r.killed ? ' and dies!' : r.downed ? ' and falls unconscious!' : '.') });
    if (r.concLost || r.concDc) concentrationLog(s, op, ch.name, r, false);
  },

  // Room → players: the redacted view of the locations named in op.dungeon
  // (others are kept), plus the party's positions, torches and vision
  'dungeon.sync'(s, op) {
    const d = op.dungeon;
    if (!d) return;
    s.dungeon = { ...d, locations: { ...s.dungeon.locations, ...d.locations } };
  },

  // ---------------- NPCs ----------------
  'npc.upsert'(s, op) {
    const isNew = !s.npcs[op.npc.id];
    s.npcs[op.npc.id] = op.npc;
    if (isNew && !op.npc.hidden && op.npc.name) {
      pushAdventure(s, op, { icon: 'mask', title: `Met ${op.npc.name}`, text: [op.npc.role, op.npc.location].filter(Boolean).join(' · ') });
    }
  },
  'npc.remove'(s, op) { delete s.npcs[op.id]; },

  // ---------------- Custom monsters (DM) ----------------
  // Tokens are copies: changing or removing one here leaves those on the maps alone
  'monster.upsert'(s, op) {
    const m = op.monster;
    const name = String(m?.name || '').trim().slice(0, 40);
    if (typeof m?.id !== 'string' || !m.id || !name) return;
    s.monsters[m.id] = { ...m, name };
  },
  'monster.remove'(s, op) { delete s.monsters[op.id]; },

  // ---------------- Logs ----------------
  // DM: take an attack, spell or heal out of the log, with the deaths and
  // concentration checks it logged, and out of the stats. HP on the map stays.
  'log.remove'(s, op) {
    const entry = s.log.find(e => e.id === op.entry);
    if (!entry || !canRemoveEntry(entry)) return;
    const opId = entry.id.slice(0, entry.id.lastIndexOf(':'));
    s.log = s.log.filter(e => !e.id.startsWith(opId + ':'));
    if (entry.undo) undoStats(s, opId, entry.undo);
  },
  // DM: wipe a creature's combat numbers (op.actor, a stats key) or a player's
  // dice luck (op.dice, their name). The party's totals lose its share: times
  // downed, and for a hero the foes they slew.
  'stats.clear'(s, op) {
    const { actors, dice, party } = s.stats;
    const a = op.actor != null && Object.hasOwn(actors, op.actor) ? actors[op.actor] : null;
    if (a) {
      takeBack(party, { downs: a.downs, kills: a.isPC ? a.kills : 0 });
      delete actors[op.actor];
    }
    if (op.dice != null && Object.hasOwn(dice, op.dice)) delete dice[op.dice];
    // Removing an older hit later mustn't take the same numbers out again
    for (const { undo } of s.log) {
      if (!undo) continue;
      const mine = a && undo.actors[op.actor];
      if (mine) {
        takeBack(undo.party, { downs: mine.downs || 0, kills: a.isPC ? mine.kills || 0 : 0 });
        delete undo.actors[op.actor];
      }
      if (a && undo.hit?.key === op.actor) { delete undo.hit; delete undo.record; }
      if (op.dice != null) delete undo.dice[op.dice];
    }
  },
  'log.add'(s, op) { pushLog(s, op, { kind: 'note', text: String(op.text || '').slice(0, 2000) }); },

  'dice.roll'(s, op) {
    const d = diceStats(s, op.by);
    for (const r of op.rolls || []) {
      d.dice++;
      if (r.sides === 20) {
        d.d20s++; d.d20Sum += r.value;
        if (r.value === 20) d.nat20++;
        if (r.value === 1) d.nat1++;
      }
    }
    const label = op.label ? ` for ${op.label}` : '';
    const detail = (op.rolls || []).map(r => r.value).join(', ');
    pushLog(s, op, { kind: 'roll', text: `${op.by} rolls ${op.notation}${label}: ${op.total}${detail ? ` [${detail}]` : ''}` });
  },

  'adventure.add'(s, op) {
    const e = op.entry;
    s.adventure.push({ id: op.id, ts: op.ts, by: op.by, kind: e.kind || 'note', title: String(e.title || '').slice(0, 200), text: String(e.text || '').slice(0, 20000), icon: e.icon, session: e.session });
    if (s.adventure.length > ADVENTURE_CAP) s.adventure.shift();
  },
  'adventure.update'(s, op) {
    const e = s.adventure.find(x => x.id === op.id);
    if (e) Object.assign(e, { title: op.patch.title ?? e.title, text: op.patch.text ?? e.text, session: op.patch.session ?? e.session });
  },
  'adventure.remove'(s, op) { s.adventure = s.adventure.filter(x => x.id !== op.id); },

  'encounter.update'(s, op) {
    const e = s.encounters.find(x => x.id === op.id);
    if (e) Object.assign(e, { name: op.patch.name ?? e.name, notes: op.patch.notes ?? e.notes });
  },
  'encounter.remove'(s, op) { s.encounters = s.encounters.filter(x => x.id !== op.id); },

  'room.settings'(s, op) {
    if (typeof op.patch.name === 'string') s.meta.name = op.patch.name.slice(0, 80);
    if (op.patch.settings) Object.assign(s.meta.settings, op.patch.settings);
  },
};

function resolveBattleAction(s, op) {
  const b = s.battle;
  const actor = b.tokens[op.actorId];
  const av = actor ? tokenView(s, actor) : null;
  const actorName = av?.name || op.actorName || 'Someone';
  // Players don't learn who a hidden creature is from the log: their copy
  // says "Something attacks …" and leaves out hidden targets entirely
  const actorHidden = !!actor?.hidden;
  const a = op.action || {};
  const aKey = actor ? statKeyFor(s, actor) : npcStatKey(s, actorName);
  const aStats = actorStats(s, aKey, actorName, !!actor?.charId);
  const enc = currentEncounter(s);

  if (a.slot > 0 && actor?.charId) {
    const ch = s.party.chars[actor.charId];
    const slot = a.pact ? ch?.pact : ch?.slots?.find(x => x.level === a.slot);
    if (slot && slot.used < slot.max) slot.used++;
  }
  if (a.slot > 0 || a.kind === 'spell' || a.kind === 'save' || a.isSpell) aStats.spells++;
  if (a.conc && actor) {
    // Starting a concentration spell ends the previous one
    const rec = creatureRecord(s, actor);
    if ((rec.conditions || []).includes('concentrating') && rec.concentration && rec.concentration !== a.conc) {
      pushLog(s, op, { kind: 'conc', text: `${actorName} stops concentrating on ${rec.concentration}.`, ...(actorHidden && { secret: true }) });
    }
    addCondition(rec, 'concentrating');
    rec.concentration = a.conc;
    rec.concChecks = [];
  }
  if (actor && b.combat.active) {
    const ts = b.combat.turnState[actor.id] ||= {};
    if (a.cost === 'bonus') ts.bonus = true;
    else if (isWeaponAttack(a)) {
      // Extra Attack: the Attack action is spent once every attack is made
      ts.attacks = (ts.attacks || 0) + 1;
      if (ts.attacks >= (av.attacksPerAction || 1)) ts.action = true;
    } else ts.action = true;
  }
  // Lay on Hands heals from the paladin's pool, never more than is left in it
  const lohCh = a.loh && actor?.charId ? s.party.chars[actor.charId] : null;
  const lohPool = lohCh ? layOnHandsOf(lohCh) : null;
  let lohLeft = lohPool ? lohPool.max - lohPool.used : Infinity;

  const parts = [];
  const playerParts = [];
  for (const r of op.results || []) {
    const tgt = b.tokens[r.targetId];
    const tv = tgt ? tokenView(s, tgt) : null;
    const tName = tv?.name || r.targetName || 'target';
    const tgtHidden = !!tgt?.hidden;

    if (a.kind === 'heal') {
      if (lohPool) { r.heal = Math.max(0, Math.min(lohLeft, r.heal | 0)); lohLeft -= r.heal; }
      const healed = tgt ? healCreature(s, tgt, r.heal) : r.heal;
      aStats.healing += healed;
      parts.push(`${tName} +${healed} HP`);
      if (!tgtHidden) playerParts.push(parts.at(-1));
      continue;
    }

    resolveOutcome(r, a, tv);
    let desc = tName;
    // cond: flags land on a hit, a failed save, or any target of an auto effect
    const landed = r.attack ? r.hit : r.save ? !r.save.success : a.kind === 'auto';
    if (r.attack) {
      aStats.attacks++;
      recordD20(s, op.by, r.attack.rolls);
      if (r.crit) aStats.crits++;
      if (r.attack.value === 1) aStats.fumbles++;
      if (r.hit) aStats.hits++;
      // Monster AC stays out of the log — players can read it
      const vs = tgt && statsVisibleToPlayers(tgt) ? ` vs AC ${r.ac}` : '';
      desc += ` (${r.attack.total}${vs}${r.cover ? `, ${COVER_NOTE[r.cover]}` : ''}: ${r.crit ? 'CRIT' : r.hit ? 'hit' : 'miss'})`;
    } else if (r.save) {
      desc += ` (${r.save.ability.toUpperCase()} save ${r.save.total} vs DC ${r.save.dc}${r.cover ? `, ${COVER_NOTE[r.cover]}` : ''}: ${r.save.success ? 'saved' : 'failed'})`;
    }

    if (r.damage > 0 && tgt) {
      const res = damageCreature(s, tgt, r.damage, r.crit);
      const tKey = statKeyFor(s, tgt);
      actorStats(s, tKey, tName, !!tgt.charId).dmgTaken += res.dealt;
      aStats.dmgDealt += res.dealt;
      if (r.damage > aStats.maxHit) {
        aStats.maxHit = r.damage;
        aStats.maxHitDesc = `${a.name} → ${tName}`;
      }
      desc += ` — ${damageNote(r, a)}`;
      if (enc) enc.damage[actorName] = (enc.damage[actorName] || 0) + res.dealt;
      if (res.downed) {
        actorStats(s, tKey, tName, true).downs++;
        s.stats.party.downs++;
        desc += ' — DOWNED';
        pushLog(s, op, { kind: 'death', text: `${tName} falls unconscious!`, ...(tgtHidden && { secret: true }) });
      }
      if (res.killed) {
        aStats.kills++;
        if (!tgt.charId) s.stats.party.kills++;
        desc += ' — SLAIN';
        if (enc) enc.kills.push({ by: actorName, target: tName });
        pushLog(s, op, {
          kind: 'death', text: `${tName} was slain by ${actorName}.`,
          ...(tgtHidden ? { secret: true } : actorHidden && { playerText: `${tName} was slain by something.` }),
        });
        if (tgt.charId) {
          const during = enc ? ' during ' + enc.name : '';
          pushAdventure(s, op, {
            icon: 'skull', title: `${tName} has died`, text: `Slain by ${actorName}${during}.`,
            ...(actorHidden && { playerText: `Slain by something${during}.` }),
          });
        }
      }
      if (res.deathFail) desc += ` (+${res.deathFail} death save failure)`;
      concentrationLog(s, op, tName, res, tgtHidden);
    } else if (r.damage > 0) {
      desc += ` — ${damageNote(r, a)}`;
    }
    if (landed && a.conds?.length && tgt) {
      const rec = creatureRecord(s, tgt);
      if (!(rec.conditions || []).includes('dead')) {
        for (const c of a.conds) addCondition(rec, c);
        desc += ` — ${a.conds.join(', ')}`;
      }
    }
    parts.push(desc);
    if (!tgtHidden) playerParts.push(desc);
  }

  if (lohPool) lohCh.layOnHands = { max: lohPool.max, used: lohPool.max - lohLeft };

  const verb = a.kind === 'heal' ? 'heals with' : a.kind === 'save' ? 'casts' : 'uses';
  const entry = {
    kind: a.kind === 'heal' ? 'heal' : 'attack',
    actor: actorName,
    text: `${actorName} ${verb} ${a.name}${parts.length ? ': ' + parts.join('; ') : ''}`,
  };
  if (actorHidden) {
    // Nothing visible happened (e.g. a hidden creature buffing another) → players see nothing
    if (!playerParts.length) entry.secret = true;
    else entry.playerText = `Something ${a.kind === 'heal' ? 'heals' : 'attacks'} ${playerParts.join('; ')}`;
  } else if (playerParts.length < parts.length) {
    entry.playerText = `${actorName} ${verb} ${a.name}${playerParts.length ? ': ' + playerParts.join('; ') : ''}`;
  }
  pushLog(s, op, entry);
}

const FROZEN = 'The party is frozen until the trap is dealt with';

// Players may only go through doorways the party has found
function exitFound(d, dir) {
  const loc = d.locations[d.current];
  const ex = loc?.exits[dir];
  if (!loc || !ex) return true;
  const [c, r] = exitCell(loc, dir, ex.pos);
  return loc.seen[r * loc.width + c] === '1' || 'The party hasn\'t found a way through there';
}

// Who has to agree before the party travels: every player with a living character
export function travelVoters(state) {
  const names = Object.values(state.party.chars)
    .filter(c => c.player && !(c.conditions || []).includes('dead'))
    .map(c => c.player);
  return [...new Set(names)].sort();
}

// ---------------- Dungeon helpers ----------------

function enterLocation(s, loc, start) {
  const d = s.dungeon;
  d.current = loc.id;
  d.lastLoc = loc.id;
  d.vote = null;
  d.pending = null;
  placeParty(s, loc, start);
  revealCurrent(s);
}

function leaveDungeon(s, op) {
  const d = s.dungeon;
  const from = d.locations[d.current];
  if (!from) return;
  d.current = null;
  d.lastLoc = from.id;
  d.vote = null;
  d.pending = null;
  d.pos = {};
  d.entry = null;
  pushLog(s, op, { kind: 'travel', text: `The party leaves the dungeon through ${from.name}.` });
  pushAdventure(s, op, { icon: 'boot', title: 'Out of the dungeon', text: `After ${fmtDungeonTime(d.turn)} below, the party climbs out through ${from.name}.` });
}

// n exploration turns pass: lit torches burn down and gutter out
function advanceDungeon(s, op, n) {
  const d = s.dungeon;
  d.turn += n;
  for (const [id, t] of Object.entries(d.torches)) {
    if (!t.lit) continue;
    t.left = Math.max(0, t.left - n * TURN_MINUTES);
    if (t.left > 0) continue;
    t.lit = false;
    const ch = s.party.chars[id];
    if (ch) pushLog(s, op, { kind: 'torch', text: `${ch.name}'s torch burns out.` });
  }
}

// What players may know of the dungeon: only locations they've been in or
// seen into; in those, only cells they've seen (the rest is blank) and only
// doorways they've seen; no DM notes. Monsters only where the party can see
// them right now. `vis` carries the party's current vision ('0'–'2' per cell)
// since players can't work it out without the parts of the map they haven't seen.
// only: location ids to include (all known ones by default)
const UNSEEN_CELL = { terrain: 'void', elevation: 0, feature: null };

export function redactLocation(loc) {
  const { notes, ...rest } = loc;
  const w = loc.width;
  const cells = loc.cells.map((row, r) => row.map((cell, c) => (loc.seen[r * w + c] === '1' ? cell : UNSEEN_CELL)));
  const exits = {};
  for (const [dir, ex] of Object.entries(loc.exits)) {
    const [c, r] = exitCell(loc, dir, ex.pos);
    if (loc.seen[r * w + c] === '1') exits[dir] = ex;
  }
  return { ...rest, cells, exits, redacted: true };
}

export function redactDungeon(d, state, only = null) {
  const cur = d.locations[d.current];
  const vis = cur ? dungeonVision(state, cur) : null;
  const locations = {};
  for (const [id, loc] of Object.entries(d.locations)) {
    if (only && !only.includes(id)) continue;
    if (loc.visited || loc.seen.includes('1')) locations[id] = redactLocation(loc);
  }
  const tokens = {};
  if (cur) {
    for (const t of Object.values(d.tokens)) {
      if (t.loc === cur.id && !t.hidden && seenLevel(vis, cur, t) > 0) tokens[t.id] = redactToken(t);
    }
  }
  // Traps stay secret until found or sprung; the DC of the one being saved against too
  const traps = {};
  for (const t of Object.values(d.traps || {})) {
    const where = d.locations[t.loc];
    if (t.state !== 'armed' && where && (where.visited || where.seen.includes('1'))) traps[t.id] = { id: t.id, loc: t.loc, col: t.col, row: t.row, name: t.name, state: t.state };
  }
  return { ...d, locations, tokens, traps, vis: vis ? vis.join('') : '' };
}

function describeChar(ch) {
  const cls = (ch.classes || []).map(c => `${c.name} ${c.level}`).join(' / ');
  return [ch.race, cls].filter(Boolean).join(' · ');
}

// ------------------------------------------------------------
// Player redaction — DM-only information never reaches player sockets
// ------------------------------------------------------------

// Players see exact numbers only for player characters and tokens a player
// controls; everything else is reduced to a rough health state.
export const statsVisibleToPlayers = t => !!(t.charId || t.owner);

const HEALTH_FRACTION = { unhurt: 1, wounded: 0.75, bloodied: 0.45, critical: 0.15, down: 0 };
const HEALTH_LABEL = { unhurt: 'Unhurt', wounded: 'Wounded', bloodied: 'Bloodied', critical: 'Near death', down: 'Down' };

function healthState(hp, maxHp) {
  const pct = maxHp ? hp / maxHp : 1;
  return hp <= 0 ? 'down' : pct >= 1 ? 'unhurt' : pct > 0.5 ? 'wounded' : pct > 0.25 ? 'bloodied' : 'critical';
}

export function redactToken(t) {
  if (statsVisibleToPlayers(t)) return t;
  const { hp, maxHp, tempHp, ac, saves, actions, initBonus, attacksPerAction, ...rest } = t;
  return { ...rest, redacted: true, health: healthState(hp ?? 0, maxHp ?? 0) };
}

// 0..1 for HP bars, whether or not the exact numbers are known
export function healthFraction(v) {
  if (v.redacted) return HEALTH_FRACTION[v.health] ?? 1;
  return v.maxHp ? Math.max(0, Math.min(1, v.hp / v.maxHp)) : 1;
}

export function healthLabel(v) {
  if ((v.conditions || []).includes('dead')) return 'Dead';
  return HEALTH_LABEL[v.redacted ? v.health : healthState(v.hp ?? 0, v.maxHp ?? 0)];
}

// Players see the caravan only where they can see the hex it's on
function visibleCaravan(hex) {
  const cv = hex.caravan;
  if (!cv) return null;
  return !hex.fog || hex.hexes[hexKey(...cv)]?.revealed ? cv : null;
}

function redactHex(h, fog) {
  if (!h) return null;
  const { dmNote, ...rest } = h;
  if (fog && !h.revealed) return null;
  return Object.keys(rest).length ? rest : null;
}

export function redactSection(key, value, state) {
  switch (key) {
    case 'battle': {
      const tokens = {};
      for (const [id, t] of Object.entries(value.tokens)) if (!t.hidden) tokens[id] = redactToken(t);
      return { ...value, tokens };
    }
    case 'npcs': {
      const out = {};
      for (const [id, n] of Object.entries(value)) {
        if (n.hidden) continue;
        const { dmNotes, ...rest } = n;
        out[id] = rest;
      }
      return out;
    }
    case 'hex': {
      const hexes = {};
      for (const [k, h] of Object.entries(value.hexes)) {
        const r = redactHex(h, value.fog);
        if (r) hexes[k] = r;
      }
      return { ...value, hexes, caravan: visibleCaravan(value) };
    }
    case 'maps': return {};
    case 'monsters': return {};
    case 'dungeons': return {};
    case 'dungeon': return redactDungeon(value, state);
    case 'encounters': return value.map(e => ({ ...e, notes: '' }));
    case 'log':
    case 'adventure': return redactEntries(value);
    default: return value;
  }
}

// Log / journal entries about hidden creatures carry a players' version:
// `playerText` replaces the text, `secret` drops the entry for players
export function redactEntries(entries) {
  const out = [];
  for (const { undo, ...e } of entries) {
    if (e.secret) continue;
    if (e.playerText === undefined) { out.push(e); continue; }
    const { playerText, ...rest } = e;
    out.push({ ...rest, text: playerText, ...('actor' in rest && { actor: 'Something' }) });
  }
  return out;
}

export function redactState(state) {
  const out = {};
  for (const k of SECTIONS) out[k] = redactSection(k, state[k], state);
  return out;
}

// Snapshot of anything needed to decide what players see, taken BEFORE applying
export function inspectBefore(op, state) {
  if (op.type === 'battle.updateToken' || op.type === 'battle.moveToken' || op.type === 'battle.removeToken') {
    return { wasHidden: !!state.battle.tokens[op.id]?.hidden };
  }
  if (op.type === 'hex.vote') return { party: state.hex.party };
  return {};
}

// Messages to send to a player socket for an op (after it was applied)
export function playerMessages(op, before, state) {
  const opMsg = { type: 'op', op };
  const section = key => ({ type: 'section', key, value: redactSection(key, state[key], state) });
  const hexMsg = keys => {
    const hexes = {};
    for (const k of keys) hexes[k] = redactHex(state.hex.hexes[k], state.hex.fog);
    return { type: 'op', op: { type: 'hex.setMany', id: op.id, ts: op.ts, by: op.by, hexes, party: state.hex.party, caravan: visibleCaravan(state.hex) } };
  };

  const setTokens = tokens => ({ type: 'op', op: { type: 'battle.setTokens', id: op.id, ts: op.ts, by: op.by, tokens } });

  switch (op.type) {
    case 'battle.addToken':
      return op.token.hidden ? [] : [{ type: 'op', op: { ...op, token: redactToken(op.token) } }];
    case 'battle.updateToken': {
      const t = state.battle.tokens[op.id];
      if (!t) return [];
      if (t.hidden && before.wasHidden) return [];
      if (t.hidden) return [{ type: 'op', op: { type: 'battle.removeToken', id: op.id, ts: op.ts, by: op.by } }];
      if (before.wasHidden || !statsVisibleToPlayers(t)) return [setTokens({ [op.id]: redactToken(t) })];
      return [opMsg];
    }
    case 'battle.action':
      return actionMessages(op, state);
    case 'battle.moveToken':
    case 'battle.removeToken':
      return before.wasHidden ? [] : [opMsg];
    case 'battle.setMap':
    case 'battle.loadMap':
      return [section('map'), section('battle')];
    case 'battle.saveMap':
    case 'battle.deleteMap':
      return [];
    case 'monster.upsert':
    case 'monster.remove':
      return [];
    case 'npc.upsert':
    case 'npc.remove':
      return [section('npcs'), section('adventure')];
    case 'log.remove':
      return [section('log'), section('stats'), section('encounters')];
    case 'stats.clear':
      return [section('stats')];
    case 'encounter.update':
      return [section('encounters')];
    case 'hex.paint':
      return [hexMsg((op.hexes || []).map(h => h.k))];
    case 'hex.setHex':
      return [hexMsg([op.k])];
    case 'hex.moveParty': {
      const [c, r] = op.to;
      const keys = [[c, r], ...hexNeighbors(c, r, state.hex.orientation)].map(([a, b]) => hexKey(a, b));
      return [opMsg, hexMsg(keys)];
    }
    case 'hex.moveCaravan':
      return [hexMsg([])];
    case 'hex.config':
      return [section('hex')];
    // The room decides the outcome (route, revealed hexes); players get the result
    case 'hex.vote':
      return String(before.party) === String(state.hex.party)
        ? [section('hex')] : [section('hex'), section('adventure'), section('stats')];
    // Dungeon: players get the room's redacted result, never the op itself
    // (it may carry cells they haven't seen). Moves and torches change just
    // the current location; the rest can change which locations they know.
    case 'dungeon.addLocation': case 'dungeon.removeLocation': case 'dungeon.setExit':
    case 'dungeon.setCurrent': case 'dungeon.travel': case 'dungeon.vote': case 'dungeon.load':
    case 'dungeon.reveal': case 'dungeon.loadSave':
      return [section('dungeon'), ...newEntries(op, state)];
    // A sprung trap's damage lands on the character sheet
    case 'dungeon.trapSave':
      return [section('dungeon'), section('party'), section('stats'), ...newEntries(op, state)];
    case 'dungeon.addTrap': case 'dungeon.updateTrap': case 'dungeon.removeTrap':
    case 'dungeon.move': case 'dungeon.torch': case 'dungeon.advance': case 'dungeon.paint':
    case 'dungeon.updateLocation': case 'dungeon.addToken': case 'dungeon.updateToken': case 'dungeon.removeToken': {
      const d = state.dungeon;
      const ids = [...new Set([d.current, op.loc])].filter(id => id && d.locations[id]);
      const sync = { type: 'dungeon.sync', id: op.id, ts: op.ts, by: op.by, dungeon: redactDungeon(d, state, ids) };
      // Lets other players' screens animate a move they can see
      if (op.type === 'dungeon.move' && op.path?.length > 1 && (op.charId || sync.dungeon.tokens[op.tokenId])) {
        sync.move = { id: op.charId ? 'd:' + op.charId : op.tokenId, path: op.path };
      }
      return [{ type: 'op', op: sync }, ...(op.type === 'dungeon.torch' ? [section('party')] : []), ...newEntries(op, state)];
    }
    case 'dungeon.sync': case 'dungeon.save': case 'dungeon.deleteSave':
      return [];
    default:
      return [opMsg];
  }
}

// A resolved attack/spell for players: an animation-only copy of the op with
// monster AC and save bonuses stripped, plus a patch carrying the results.
function actionMessages(op, state) {
  const results = (op.results || []).map(r => {
    const t = state.battle.tokens[r.targetId];
    if (!t || statsVisibleToPlayers(t)) return r;
    const { ac, ...rest } = r;
    if (rest.save) rest.save = { ability: rest.save.ability, dc: rest.save.dc, d20: rest.save.d20, success: rest.save.success };
    return rest;
  });
  const fxOp = { ...op, fx: true, results };

  const tokens = {}, chars = {};
  for (const id of [op.actorId, ...(op.results || []).map(r => r.targetId)]) {
    const t = state.battle.tokens[id];
    if (!t || t.hidden) continue;
    tokens[id] = redactToken(t);
    if (t.charId && state.party.chars[t.charId]) chars[t.charId] = state.party.chars[t.charId];
  }
  const fromOp = e => e.id.startsWith(op.id + ':');
  return [
    { type: 'op', op: fxOp },
    {
      type: 'patch', tokens, chars, combat: state.battle.combat, stats: state.stats,
      encounters: redactSection('encounters', state.encounters, state),
      log: redactEntries(state.log.filter(fromOp)), adventure: redactEntries(state.adventure.filter(fromOp)),
    },
  ];
}

// Log and journal entries an op added, as players see them
function newEntries(op, state) {
  const fromOp = e => e.id.startsWith(op.id + ':');
  const log = redactEntries(state.log.filter(fromOp)), adventure = redactEntries(state.adventure.filter(fromOp));
  return log.length || adventure.length ? [{ type: 'patch', log, adventure }] : [];
}

// Ops a player's browser can't resolve itself (it lacks monster numbers, or
// the parts of the dungeon it hasn't seen): the room sends the player-facing
// messages back to the sender too.
export const PLAYER_ROUND_TRIP = new Set(['battle.action', 'hex.vote', 'dungeon.move', 'dungeon.torch', 'dungeon.travel', 'dungeon.vote', 'dungeon.trapSave']);

export { hexKey, parseHexKey };
