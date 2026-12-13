// ============================================================
// Built-in dungeons a DM can load into any room. Each location is
// drawn as text, one character per cell (see LEGEND); its outer ring
// is wall and the doorways are cut by its exits. The dungeon is built
// by running the same ops a DM would, so it obeys the same rules.
// ============================================================

import { initialState, applyOp } from '../core/ops.js';
import { MONSTER_TOKENS } from '../constants.js';
import { parseActionText } from '../core/actions.js';

const LEGEND = {
  '.': { terrain: 'stone' },
  ',': { terrain: 'dirt' },
  '#': { terrain: 'stone', elevation: 4 },
  'w': { terrain: 'water' },
  'p': { terrain: 'water', feature: 'pool' },
  'P': { feature: 'pillar' },
  'S': { feature: 'statue' },
  'o': { feature: 'boulder' },
  'r': { feature: 'rubble' },
  'W': { feature: 'web' },
  't': { feature: 'table' },
  'b': { feature: 'barrel' },
  'c': { feature: 'crate' },
  'C': { feature: 'chest' },
  'T': { feature: 'torch' },        // wall sconce: lights the room
  'F': { feature: 'fire' },         // brazier
  'L': { feature: 'light' },
  'D': { feature: 'darkness' },     // magical darkness
  'x': { feature: 'trap' },
};

// Location spec: { id, name, kind, rows, ambient?, notes?, from?: [locId, dir, pos], toPos?, outside?,
//   monsters?: [[type, col, row, name?, hidden?]] }. The first one is where the party enters.
const SUNKEN_CRYPT = [
  {
    id: 'stairs', name: 'Crypt Stairs', kind: 'room', outside: 's', ambient: 'dim',
    notes: 'Daylight spills down the steps behind the party. Fresh goblin tracks in the dust lead north.',
    rows: [
      '########',
      '#,,..,,#',
      '#,....,#',
      '#..rr..#',
      '#......#',
      '#.,..,.#',
      '#......#',
      '#,....,#',
      '########',
    ],
  },
  {
    id: 'hall', name: 'Hall of Pillars', kind: 'room', from: ['stairs', 'n', 3], toPos: 7,
    notes: 'Two skeletons stand motionless between the pillars and attack when anyone passes the statue.',
    rows: [
      '###############',
      '#.............#',
      '#..P...P...P..#',
      '#.............#',
      '#.............#',
      '#..P...S...P..#',
      '#.............#',
      '#.............#',
      '#..P...P...P..#',
      '#.............#',
      '###############',
    ],
    monsters: [['undead', 4, 4, 'Skeleton'], ['undead', 10, 6, 'Skeleton 2']],
  },
  {
    id: 'guard', name: 'Guard Room', kind: 'room', from: ['hall', 'w', 5], toPos: 3,
    notes: 'Lit by two sconces, so the party can see into it from the hall. The goblins are dicing; the chest holds 40 gp and a potion of healing.',
    rows: [
      '##########',
      '#T.....bb#',
      '#..tt....#',
      '#..tt...c#',
      '#........#',
      '#C......b#',
      '#.......T#',
      '##########',
    ],
    monsters: [['goblin', 3, 4, 'Goblin'], ['goblin', 6, 2, 'Goblin 2'], ['goblin', 7, 5, 'Goblin Boss', true]],
  },
  {
    id: 'passage', name: 'Narrow Passage', kind: 'hall', from: ['hall', 'e', 5], toPos: 1,
    notes: 'Pit trap at the X (DC 12 Perception to spot, 2d6 falling damage).',
    rows: [
      '##################',
      '#..W.....r....W..#',
      '#.....rr....x....#',
      '##################',
    ],
  },
  {
    id: 'flooded', name: 'Flooded Chamber', kind: 'room', from: ['passage', 'e', 2], toPos: 4,
    notes: 'Waist-deep water (difficult terrain). The chest sits in magical darkness; the ooze waits beside it.',
    rows: [
      '############',
      '#,,,www,,,,#',
      '#,wwwwwww,,#',
      '#,wwwppww,,#',
      '#,,wwwww,,,#',
      '#,,,ww,,DD,#',
      '#,,,,,,,DDC#',
      '#,o,,,,,,,,#',
      '#,,,,o,,,,,#',
      '############',
    ],
    monsters: [['ooze', 8, 7, 'Grey Ooze']],
  },
  {
    id: 'corridor', name: 'Collapsed Corridor', kind: 'hall', from: ['hall', 'n', 7], toPos: 1,
    notes: 'Fallen rubble everywhere (difficult terrain). A boulder blocks half the way.',
    rows: [
      '####',
      '#r.#',
      '#..#',
      '#.r#',
      '#..#',
      '#rr#',
      '#..#',
      '#.o#',
      '#..#',
      '#r.#',
      '#..#',
      '#.r#',
      '####',
    ],
  },
  {
    id: 'shrine', name: 'Shrine of the Pale King', kind: 'room', from: ['corridor', 'n', 2], toPos: 6,
    notes: 'A brazier burns with cold fire. The Pale King (fiend) rises when the chest is touched; his two guards step down from their alcoves. Traps flank the entrance.',
    rows: [
      '#############',
      '#S....L....S#',
      '#...........#',
      '#..P.....P..#',
      '#.....F.....#',
      '#..P..C..P..#',
      '#...........#',
      '#S.........S#',
      '#...........#',
      '#....x.x....#',
      '#############',
    ],
    monsters: [['fiend', 6, 2, 'The Pale King'], ['undead', 2, 2, 'Crypt Guard'], ['undead', 10, 2, 'Crypt Guard 2']],
  },
];

export const PRESET_DUNGEONS = [
  {
    id: 'sunken-crypt', name: 'The Sunken Crypt', spec: SUNKEN_CRYPT,
    description: '7 locations: stairs, a pillared hall, a lit guard room, a trapped passage, a flooded chamber, a collapsed corridor and a shrine. Skeletons, goblins, an ooze and a fiend.',
  },
];

function monsterToken(type, col, row, name, hidden, loc, n) {
  const m = MONSTER_TOKENS.find(x => x.type === type) || MONSTER_TOKENS[0];
  return {
    id: `pre-${loc}-${n}`, loc, type: m.type, name: name || m.label, col, row, size: m.size || 1,
    color: m.color, hp: m.hp, maxHp: m.hp, ac: m.ac, speed: m.speed || 30, initBonus: m.initBonus ?? 1, side: 'enemy',
    darkvision: m.darkvision || 0, actions: parseActionText(m.actions), saves: { ...(m.saves || {}) }, conditions: [], hidden: !!hidden,
    ...(m.attacksPerAction > 1 && { attacksPerAction: m.attacksPerAction }), ...(m.art && { art: m.art }),
  };
}

// Builds the dungeon on a scratch state; returns { locations, tokens, start }
export function buildPresetDungeon(preset) {
  const s = initialState();
  let n = 0;
  const run = op => applyOp(s, { id: 'pre' + ++n, ts: 0, by: 'preset', ...op });
  for (const L of preset.spec) {
    const width = L.rows[0].length, height = L.rows.length;
    run({
      type: 'dungeon.addLocation', loc: { id: L.id, name: L.name, kind: L.kind, width, height },
      ...(L.from ? { from: { loc: L.from[0], dir: L.from[1], pos: L.from[2] }, toPos: L.toPos } : { outside: L.outside }),
    });
    // Paint the inside only: the ring is wall already and holds the doorways
    const cells = [];
    for (let r = 1; r < height - 1; r++) {
      for (let c = 1; c < width - 1; c++) {
        const def = LEGEND[L.rows[r][c]];
        if (def) cells.push({ c, r, terrain: def.terrain || 'stone', elevation: def.elevation || 0, feature: def.feature || null });
      }
    }
    run({ type: 'dungeon.paint', loc: L.id, cells });
    run({ type: 'dungeon.updateLocation', loc: L.id, patch: { ambient: L.ambient || 'dark', notes: L.notes || '' } });
    (L.monsters || []).forEach(([type, c, r, name, hidden], i) => run({ type: 'dungeon.addToken', token: monsterToken(type, c, r, name, hidden, L.id, i + 1) }));
  }
  for (const loc of Object.values(s.dungeon.locations)) {
    loc.seen = '0'.repeat(loc.width * loc.height);
    loc.visited = false;
  }
  return { locations: s.dungeon.locations, tokens: s.dungeon.tokens, start: preset.spec[0].id };
}

// The op that replaces the room's dungeon with a built-in one
export function presetDungeonOp(preset) {
  return { type: 'dungeon.load', name: preset.name, dungeon: buildPresetDungeon(preset) };
}
