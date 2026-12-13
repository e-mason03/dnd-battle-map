// ============================================================
// Dungeon crawl — rooms and hallways ("locations") joined by exits.
//
// Shared by the Worker and the browser (like ops.js), so everything here
// is deterministic. A location is a small battle-map-like grid whose outer
// ring is wall; each exit opens one ring cell on the north, east, south or
// west wall and leads to another location (or out of the dungeon: to null).
// Every location keeps at least one exit, and exits always come in pairs:
// A's north exit to B is B's south exit to A.
//
// The whole party moves through the dungeon together: travelling through
// an exit takes one 10-minute exploration turn. Inside a location each
// member moves freely. Torches burn 60 minutes (six turns) and shed bright
// light 20 ft and dim light 20 ft beyond that. Cells the party has seen are
// remembered in loc.seen ('0'/'1' per cell) and drawn on the dungeon map.
// ============================================================

import { computeVision, lightSources } from './vision.js';
import { FEATURES } from '../constants.js';

export const DIRS = ['n', 'e', 's', 'w'];
export const OPPOSITE = { n: 's', e: 'w', s: 'n', w: 'e' };
export const DIR_NAME = { n: 'north', e: 'east', s: 'south', w: 'west' };
export const STEP = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };

export const TURN_MINUTES = 10;
export const TORCH_MINUTES = 60;
export const TORCH_LIGHT = 20;            // bright ft; dim light reaches twice as far
export const LOCATION_KINDS = { room: 'Room', hall: 'Hallway' };
export const DUNGEON_AMBIENT = { dark: 'Darkness', dim: 'Dim light', bright: 'Bright light' };
export const MIN_SIZE = 3, MAX_SIZE = 60;

export function emptyDungeon() {
  return { locations: {}, current: null, lastLoc: null, entry: null, pos: {}, tokens: {}, torches: {}, turn: 0, vote: null,
    traps: {}, pending: null, notice: null };
}

// Hidden traps: { id, loc, col, row, name, save (ability), dc, damage
// (dice, '' for none), dmgType, state }. A failed save deals the damage.
// state: 'armed' (hidden, goes off when a character steps on it), 'found'
// (spotted: a passed save) or 'sprung' (a failed one). Only armed traps go off.
export const TRAP_STATES = { armed: 'Armed', found: 'Found', sprung: 'Sprung' };
export const TRAP_DAMAGE_TYPES = ['piercing', 'slashing', 'bludgeoning', 'fire', 'cold', 'lightning', 'thunder', 'acid', 'poison', 'necrotic', 'radiant', 'force', 'psychic'];
export const TRAP_MAX_DICE = 40;   // the save op carries this many random numbers to roll them with

// '2d10', '4d6+2', '' → cleaned notation, or null if it isn't dice
export function trapDamage(text) {
  const t = String(text ?? '').toLowerCase().replace(/\s+/g, '');
  if (!t) return '';
  if (!/^(\d*d\d+|\d+)([+-](\d*d\d+|\d+))*$/.test(t)) return null;
  let dice = 0;
  for (const m of t.matchAll(/(\d*)d(\d+)/g)) {
    dice += parseInt(m[1] || '1', 10);
    if (+m[2] < 1 || +m[2] > 100) return null;
  }
  return dice <= TRAP_MAX_DICE ? t : null;
}

export function armedTrapAt(d, locId, c, r) {
  return Object.values(d.traps || {}).find(t => t.loc === locId && t.col === c && t.row === r && t.state === 'armed') || null;
}

// Whether going through an exit of the current location needs the party's
// agreement: leaving the dungeon ('out') or heading somewhere none of them
// has been ('new'). Explored doorways are instant. Works on players' redacted
// copies too, where unvisited locations are missing.
export function travelNeedsVote(d, dir) {
  const ex = d.locations[d.current]?.exits[dir];
  if (!ex) return null;
  if (ex.to === null) return 'out';
  return d.locations[ex.to]?.visited ? null : 'new';
}

const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(+v || 0)));
const wallCell = () => ({ terrain: 'stone', elevation: 4, feature: null });
const floorCell = () => ({ terrain: 'stone', elevation: 0, feature: null });

// A new location: stone floor inside a ring of wall. width/height include the walls.
export function makeLocation({ id, name, kind, width, height, gx = 0, gy = 0, ambient = 'dark' }) {
  const w = clampInt(width ?? 10, MIN_SIZE, MAX_SIZE), hh = clampInt(height ?? 8, MIN_SIZE, MAX_SIZE);
  const cells = [];
  for (let r = 0; r < hh; r++) {
    cells[r] = [];
    for (let c = 0; c < w; c++) cells[r][c] = r === 0 || c === 0 || r === hh - 1 || c === w - 1 ? wallCell() : floorCell();
  }
  return {
    id, name: String(name || (kind === 'hall' ? 'Hallway' : 'Room')).slice(0, 60), kind: kind === 'hall' ? 'hall' : 'room',
    width: w, height: hh, gx: gx | 0, gy: gy | 0, ambient: DUNGEON_AMBIENT[ambient] ? ambient : 'dark',
    cells, exits: {}, seen: '0'.repeat(w * hh), visited: false, notes: '',
  };
}

// Default size for a new location, by kind and (for a hallway) the way it runs
export function defaultSize(kind, dir) {
  if (kind !== 'hall') return { width: 10, height: 8 };
  return dir === 'n' || dir === 's' ? { width: 4, height: 12 } : { width: 12, height: 4 };
}

// ------------------------------------------------------------
// Exits
// ------------------------------------------------------------

export const wallLength = (loc, dir) => (dir === 'n' || dir === 's' ? loc.width : loc.height);
// Corners can't hold an exit
export const clampExitPos = (loc, dir, pos) => clampInt(pos ?? Math.floor((wallLength(loc, dir) - 1) / 2), 1, wallLength(loc, dir) - 2);

// The ring cell an exit opens, [col, row]
export function exitCell(loc, dir, pos = loc.exits[dir]?.pos) {
  if (dir === 'n') return [pos, 0];
  if (dir === 's') return [pos, loc.height - 1];
  if (dir === 'w') return [0, pos];
  return [loc.width - 1, pos];
}

export function openWall(loc, dir, pos) {
  const [c, r] = exitCell(loc, dir, pos);
  const cell = loc.cells[r]?.[c];
  if (cell && cell.elevation === 4) cell.elevation = 0;
}

export function closeWall(loc, dir, pos) {
  const [c, r] = exitCell(loc, dir, pos);
  const cell = loc.cells[r]?.[c];
  if (cell) { cell.elevation = 4; cell.feature = null; }
}

export const exitCount = loc => Object.keys(loc.exits || {}).length;

// Places `to` on the dungeon layout so its doorway (on the opposite wall at
// toPos) sits right next to from's doorway (dir, pos)
export function placeBeside(from, dir, pos, to, toPos) {
  const [ac, ar] = exitCell(from, dir, pos);
  const [bc, br] = exitCell(to, OPPOSITE[dir], toPos);
  const [dx, dy] = STEP[dir];
  to.gx = from.gx + ac + dx - bc;
  to.gy = from.gy + ar + dy - br;
}

// ------------------------------------------------------------
// Movement
// ------------------------------------------------------------

export function passable(cell) {
  return !!cell && cell.elevation !== 4 && !FEATURES[cell.feature]?.blocks;
}

// The longest valid prefix of a path from `start`: each step goes to a
// neighbouring passable cell, never squeezing diagonally between two walls
export function validPath(loc, start, path) {
  const out = [start];
  const at = (c, r) => loc.cells[r]?.[c];
  for (const p of (path || []).slice(1)) {
    const [pc, pr] = out[out.length - 1];
    const c = p?.[0] | 0, r = p?.[1] | 0;
    const dc = c - pc, dr = r - pr;
    if (Math.max(Math.abs(dc), Math.abs(dr)) !== 1) break;
    if (!passable(at(c, r))) break;
    if (dc && dr && !passable(at(pc + dc, pr)) && !passable(at(pc, pr + dr))) break;
    out.push([c, r]);
  }
  return out;
}

// Characters who travel with the party (all of them), in a stable order
export const partyIds = state => Object.keys(state.party.chars).sort();

// Where a character stands in the current location (newcomers wait at the entrance)
export function partyPos(state, id) {
  const d = state.dungeon;
  return d.pos[id] || d.entry || null;
}

// Spreads the party out from `start` over the nearest free floor cells
export function placeParty(state, loc, start) {
  const d = state.dungeon;
  const ids = partyIds(state);
  const order = [];
  const seen = new Set([start.join()]);
  const queue = [start];
  while (queue.length && order.length < ids.length) {
    const [c, r] = queue.shift();
    if (passable(loc.cells[r]?.[c])) order.push([c, r]);
    for (const [dc, dr] of [[0, 1], [0, -1], [1, 0], [-1, 0], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const nc = c + dc, nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= loc.width || nr >= loc.height || seen.has(nc + ',' + nr)) continue;
      seen.add(nc + ',' + nr);
      if (passable(loc.cells[nr][nc])) queue.push([nc, nr]);
    }
  }
  d.entry = [...start];
  d.pos = {};
  ids.forEach((id, i) => { d.pos[id] = order[i] || [...start]; });
}

// Where the party arrives when it enters `loc` through its `dir` exit
export function arrivalCell(loc, dir) {
  if (dir && loc.exits[dir]) return exitCell(loc, dir);
  const first = DIRS.find(k => loc.exits[k]);
  return first ? exitCell(loc, first) : [loc.width >> 1, loc.height >> 1];
}

// ------------------------------------------------------------
// Vision: the party's eyes plus torches and glowing features
// ------------------------------------------------------------

export const locMap = loc => ({
  width: loc.width, height: loc.height, cells: loc.cells,
  vision: { mode: 'light', ambient: loc.ambient || 'dark' },
});

const awake = ch => !(ch.conditions || []).some(c => c === 'dead' || c === 'unconscious');

export function torchOf(state, id) {
  return state.dungeon.torches[id] || { lit: false, left: 0 };
}

// Torch items in a character's pack ("Torch", "Torches")
export const isTorchItem = it => /^torch(es)?\b/i.test(String(it?.name || '').trim());
export const torchesCarried = ch => (ch?.inventory || []).filter(isTorchItem).reduce((n, it) => n + (it.qty || 0), 0);

// Per-cell visibility of `loc` for the party: 0 unseen, 1 dim, 2 bright.
// Only meaningful for the current location (that's where the party is).
export function dungeonVision(state, loc) {
  const map = locMap(loc);
  const viewers = [], torches = [];
  for (const id of partyIds(state)) {
    const ch = state.party.chars[id];
    const p = partyPos(state, id);
    if (!p) continue;
    if (awake(ch)) viewers.push({ x: p[0] + 0.5, y: p[1] + 0.5, darkvision: ch.darkvision || 0 });
    if (torchOf(state, id).lit) torches.push({ col: p[0], row: p[1], light: TORCH_LIGHT, conditions: ch.conditions || [] });
  }
  return computeVision(map, viewers, lightSources(map, torches));
}

// Remembers every cell the party can see right now. Players' copies hold
// only what they've seen, so only the full copy (room / DM) does this.
export function revealCurrent(state) {
  const d = state.dungeon;
  const loc = d.locations[d.current];
  if (!loc || loc.redacted) return;
  loc.visited = true;
  const vis = dungeonVision(state, loc);
  let changed = false;
  const seen = loc.seen.split('');
  for (let i = 0; i < vis.length; i++) if (vis[i] && seen[i] !== '1') { seen[i] = '1'; changed = true; }
  if (changed) loc.seen = seen.join('');
}

// Exploration time as text: 0 → "0 min", 9 turns → "1 h 30 min"
export function fmtDungeonTime(turns) {
  const m = (turns | 0) * TURN_MINUTES;
  const hrs = Math.floor(m / 60), min = m % 60;
  return hrs ? `${hrs} h${min ? ` ${min} min` : ''}` : `${min} min`;
}
