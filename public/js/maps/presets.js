// ============================================================
// Built-in battle maps a DM can load into any room. Layouts are
// drawn as text, one character per cell (see LEGEND).
// ============================================================

import { MONSTER_TOKENS } from '../constants.js';
import { parseActionText } from '../core/actions.js';
import { uid } from '../core/util.js';

// char → cell, one legend per setting. Elevation 1–3 are ledges, 4 is a wall.
const CAVE = {
  '#': { terrain: 'stone', elevation: 4 },
  '.': { terrain: 'stone' },
  ',': { terrain: 'dirt' },
  '1': { terrain: 'stone', elevation: 1 },
  '2': { terrain: 'stone', elevation: 2 },
  '3': { terrain: 'stone', elevation: 3 },
  'n': { terrain: 'dirt', elevation: 3 },                     // nest on the high ledge
  'L': { terrain: 'lava' },
  'r': { terrain: 'dirt', feature: 'rubble' },
  'o': { terrain: 'stone', feature: 'boulder' },
  'P': { terrain: 'stone', feature: 'pillar' },               // stalagmite
  'C': { terrain: 'dirt', elevation: 3, feature: 'chest' },   // the owlbears' hoard
};

// Desert: dunes rise in two steps; an oasis sits among the ruins of an old shrine,
// ringed by the statues of the basilisks' past meals
const DESERT = {
  '.': { terrain: 'sand' },
  ':': { terrain: 'sand', elevation: 1 },                     // dune slope
  ';': { terrain: 'sand', elevation: 2 },                     // dune crest
  ',': { terrain: 'dirt' },                                   // sun-baked hardpan
  'o': { terrain: 'sand', feature: 'boulder' },
  'S': { terrain: 'sand', feature: 'statue' },                // petrified traveler
  '_': { terrain: 'stone' },                                  // old flagstones
  '#': { terrain: 'stone', elevation: 4 },                    // standing ruin wall
  'P': { terrain: 'stone', feature: 'pillar' },
  'r': { terrain: 'stone', feature: 'rubble' },
  'g': { terrain: 'grass' },
  'T': { terrain: 'grass', feature: 'tree' },                 // date palm
  'w': { terrain: 'water' },
};

// Badlands: cracked earth cut by a dry ravine, rock spires, and a mesa
// stepping up to the wyvern's nest
const BADLANDS = {
  '.': { terrain: 'dirt' },
  ',': { terrain: 'stone' },                                  // bare rock
  '1': { terrain: 'stone', elevation: 1 },
  '2': { terrain: 'stone', elevation: 2 },
  '3': { terrain: 'stone', elevation: 3 },
  'n': { terrain: 'dirt', elevation: 3, feature: 'rubble' },  // nest of bones and brush
  '#': { terrain: 'stone', elevation: 4 },                    // cliff or rock spire
  '~': { terrain: 'dirt', feature: 'ravine' },
  '=': { terrain: 'stone' },                                  // natural stone bridge
  'r': { terrain: 'dirt', feature: 'rubble' },
  'o': { terrain: 'dirt', feature: 'boulder' },
};

function fromText(rows, legend = CAVE) {
  const height = rows.length, width = rows[0].length;
  const cells = rows.map((line, r) => {
    if (line.length !== width) throw new Error(`Row ${r} is ${line.length} wide, expected ${width}`);
    return [...line].map(ch => {
      const def = legend[ch];
      if (!def) throw new Error(`Unknown map character "${ch}"`);
      return { terrain: def.terrain, elevation: def.elevation || 0, feature: def.feature || null };
    });
  });
  return { width, height, cells };
}

function monster(type, col, row, overrides = {}) {
  const m = MONSTER_TOKENS.find(x => x.type === type);
  return {
    id: 't-' + uid(8), type, name: m.label, col, row, size: m.size ?? 1,
    color: m.color, hp: m.hp, maxHp: m.hp, ac: m.ac, speed: m.speed || 30, initBonus: m.initBonus ?? 1,
    side: 'enemy', darkvision: m.darkvision || 0, actions: parseActionText(m.actions), saves: { ...(m.saves || {}) },
    conditions: [], ...(m.attacksPerAction > 1 && { attacksPerAction: m.attacksPerAction }), ...(m.art && { art: m.art }),
    ...overrides,
  };
}

// ------------------------------------------------------------

const OWLBEARS_LAIR = [
  '#############################',
  '###########....#####1112#####',
  '#######......,,,..###11223###',
  '#####.....,,,...,....1122333#',
  '####....o.....,,......11233n#',
  '###.....,,......P.....1122nn#',
  ',,.......,,,,.........,112nC#',
  ',,,.....LLL............,11nn#',
  ',,,....LLLL..r.....o....,1n##',
  '###....LLL..rr...........,,##',
  '####.....,..........P.....,##',
  '#####..o......,,,,.........##',
  '######.......,,,11,,.....o###',
  '#######..P..,,1122,.......###',
  '########.....,1111......#####',
  '###########.....,.....#######',
  '################....#########',
  '#############################',
];

const BASILISK_OASIS = [
  '..::;;::.......::::.....:;;;',
  '.:;;;;:.........::.......:;;',
  '..::::.....o.............::;',
  '..............___#_#__....::',
  '.......S......_P____P_r.....',
  ':.........gggg_________.....',
  '::......gTgwwwg__S___#_..o..',
  ';:.....ggwwwwwg___r___......',
  '.......gwwwwwwgg_P___P_.....',
  '........gwwwwgT__________...',
  '...S....ggggggg..rr__#_.....',
  ':........S...........S...::.',
  '::...o...........,,,.....:;:',
  ';;:.........:::.,,,,....::;;',
  ';;;:.......:;;;:.,,.....:;;;',
  '::::........:;:..........:;;',
  '.::.....o.............o...::',
  '.........::::.........::::..',
];

const WYVERN_PERCH = [
  '###...,,,....~~.....,,1112####',
  '##.....,.....~~......11223####',
  '#....o.......~~....,,1223333##',
  '.......r....~~~.....11233nn3##',
  '...,,.......~~......11233nn3##',
  '............~~.....,11223333##',
  '.....#......==.......1122333##',
  '....##.....~~...r.....,1122###',
  '...........~~..........,,11###',
  '..r.......~~.....o.......,,.##',
  '..........~~...........#.....#',
  '.....o....~~....##..........,#',
  '#.........==....##.....r.....#',
  '##.......~~..............o...#',
  '###...r..~~.....,,...........#',
  '####.....~~....,,,,....#.....#',
  '#####....~~.....,,....##...###',
  '##############################',
];

export const PRESET_MAPS = [
  {
    name: "Owlbears' Lair",
    description: 'A cave with ledges climbing to a nest, a small lava pool and two owlbears.',
    // Where the party's tokens are moved to when the map loads (the west tunnel)
    start: [[1, 7], [0, 7], [1, 6], [0, 6], [2, 7], [1, 8], [0, 8], [2, 8], [2, 6]],
    build: () => ({
      map: { ...fromText(OWLBEARS_LAIR), bg: null, vision: { mode: 'off', ambient: 'dark' } },
      tokens: [
        monster('monstrosity', 25, 5, { name: 'Owlbear' }),      // guarding the nest and its hoard
        monster('monstrosity', 14, 8, { name: 'Owlbear 2' }),    // prowling near the lava
      ],
    }),
  },
  {
    name: 'Basilisk Oasis',
    description: 'Desert dunes around a ruined shrine and its oasis, ringed by petrified travelers. Two basilisks and their young.',
    start: [[1, 9], [0, 9], [1, 8], [0, 8], [2, 9], [1, 10], [0, 10], [2, 8], [2, 10]],
    build: () => ({
      map: { ...fromText(BASILISK_OASIS, DESERT), bg: null, vision: { mode: 'off', ambient: 'bright' } },
      tokens: [
        monster('basilisk', 16, 7),                                  // basking among the ruins
        monster('basilisk', 19, 4, { name: 'Basilisk 2' }),          // by the north wall
        monster('young-basilisk', 15, 9),                            // under the palm by the water
      ],
    }),
  },
  {
    name: "Wyvern's Perch",
    description: 'Badlands cut by a dry ravine, with a mesa climbing to a wyvern nest.',
    start: [[1, 9], [0, 9], [1, 8], [0, 8], [2, 8], [1, 10], [0, 10], [2, 10], [0, 7]],
    build: () => ({
      map: { ...fromText(WYVERN_PERCH, BADLANDS), bg: null, vision: { mode: 'off', ambient: 'bright' } },
      tokens: [
        monster('wyvern', 25, 3),                                    // on its nest atop the mesa
      ],
    }),
  },
];

// The map and tokens to load, with the party's PC tokens moved to the
// preset's start cells (PCs beyond the start cells are left off the map)
export function presetMapOp(preset, currentTokens) {
  const { map, tokens } = preset.build();
  const out = Object.fromEntries(tokens.map(t => [t.id, t]));
  const pcs = Object.values(currentTokens).filter(t => t.charId);
  pcs.slice(0, preset.start.length).forEach((t, i) => {
    out[t.id] = { ...t, col: preset.start[i][0], row: preset.start[i][1] };
  });
  return { type: 'battle.setMap', map, tokens: out };
}
