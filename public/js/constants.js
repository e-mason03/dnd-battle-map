// ============================================================
// Constants — terrain, elevation, features, tokens, conditions,
// damage types, hexcrawl terrain & icons
// ============================================================

export const TERRAINS = {
  grass: { label: 'Grass', color: '#2d5c37' },
  stone: { label: 'Stone', color: '#4a4a4a' },
  wood:  { label: 'Wood',  color: '#5b3d22' },
  dirt:  { label: 'Dirt',  color: '#6b4a14' },
  sand:  { label: 'Sand',  color: '#b09060' },
  snow:  { label: 'Snow',  color: '#cccccc' },
  water: { label: 'Water', color: '#163c5a', difficult: true },
  lava:  { label: 'Lava',  color: '#9e2800' },
  void:  { label: 'Void',  color: '#04040a' },
  none:  { label: 'Clear', color: 'transparent' },
};

export const ELEVATIONS = [
  { level: 0, label: 'Flat',   bw: 0, bc: null,      marker: null },
  { level: 1, label: 'Low',    bw: 2, bc: '#7a7a7a', marker: null },
  { level: 2, label: 'Medium', bw: 3, bc: '#9a9a9a', marker: null },
  { level: 3, label: 'High',   bw: 4, bc: '#cccccc', marker: '▲' },
  { level: 4, label: 'Wall',   bw: 4, bc: '#222',    marker: null, isWall: true },
];

// light: [bright ft, dim ft] it sheds; lit: the cell itself is brightly lit;
// obscures: blocks line of sight (you see it, not past it)
export const FEATURES = {
  door:     { label: 'Door',    color: 'rgba(120,70,30,0.0)',  icon: '🚪', cover: 'total' },
  doorOpen: { label: 'Open Door', color: 'rgba(120,70,30,0.0)', icon: '🔓' },
  ravine:   { label: 'Ravine',  color: 'rgba(10,5,2,0.72)',    icon: '≋', difficult: true },
  pool:     { label: 'Pool',    color: 'rgba(20,70,110,0.65)', icon: '◉', difficult: true },
  stream:   { label: 'Stream',  color: 'rgba(30,90,150,0.55)', icon: '〜', difficult: true },
  fire:     { label: 'Fire',    color: 'rgba(180,60,0,0.55)',  icon: '🔥', light: [10, 20] },
  torch:    { label: 'Torch',   color: 'rgba(255,170,40,0.18)', icon: '🕯️', light: [20, 40] },
  web:      { label: 'Web',     color: 'rgba(180,180,180,0.35)', icon: '✦', difficult: true },
  rubble:   { label: 'Rubble',  color: 'rgba(90,80,70,0.55)',  icon: '⁂', difficult: true },
  fog:      { label: 'Fog',     color: 'rgba(140,140,155,0.55)', icon: '◌', obscures: true },
  light:    { label: 'Light',   color: 'rgba(255,220,60,0.28)', icon: '☀', lit: true },
  darkness: { label: 'Dark',    color: 'rgba(0,0,10,0.75)',    icon: '◼', obscures: true },
  spike:    { label: 'Spikes',  color: 'rgba(110,110,110,0.6)', icon: '△' },
  trap:     { label: 'Trap',    color: 'rgba(190,0,0,0.45)',   icon: '✕' },
  chest:    { label: 'Chest',   color: 'rgba(0,0,0,0)',        icon: '🧰' },

  // Obstacles — `cover` is the most cover they can give; `blocks` makes them impassable
  crate:    { label: 'Crate',    color: 'rgba(0,0,0,0)', icon: '📦', obstacle: true, cover: 'half', difficult: true },
  barrel:   { label: 'Barrel',   color: 'rgba(0,0,0,0)', icon: '🛢️', obstacle: true, cover: 'half', difficult: true },
  table:    { label: 'Table',    color: 'rgba(0,0,0,0)', icon: '▭', obstacle: true, cover: 'half', difficult: true },
  lowWall:  { label: 'Low Wall', color: 'rgba(0,0,0,0)', icon: '🧱', obstacle: true, cover: 'half', difficult: true },
  boulder:  { label: 'Boulder',  color: 'rgba(0,0,0,0)', icon: '🪨', obstacle: true, cover: 'three', blocks: true },
  pillar:   { label: 'Pillar',   color: 'rgba(0,0,0,0)', icon: '🏛️', obstacle: true, cover: 'three', blocks: true },
  tree:     { label: 'Tree',     color: 'rgba(0,0,0,0)', icon: '🌳', obstacle: true, cover: 'three', blocks: true },
  statue:   { label: 'Statue',   color: 'rgba(0,0,0,0)', icon: '🗿', obstacle: true, cover: 'three', blocks: true },
};

export const PLAYER_TOKENS = [
  { type: 'barbarian', label: 'Barbarian', abbr: 'Ba', color: '#c0392b' },
  { type: 'bard',      label: 'Bard',      abbr: 'Bd', color: '#8e44ad' },
  { type: 'cleric',    label: 'Cleric',    abbr: 'Cl', color: '#b7950b' },
  { type: 'druid',     label: 'Druid',     abbr: 'Dr', color: '#1e8449' },
  { type: 'fighter',   label: 'Fighter',   abbr: 'Fi', color: '#1f618d' },
  { type: 'monk',      label: 'Monk',      abbr: 'Mo', color: '#148f77' },
  { type: 'paladin',   label: 'Paladin',   abbr: 'Pa', color: '#d4ac0d' },
  { type: 'ranger',    label: 'Ranger',    abbr: 'Ra', color: '#196f3d' },
  { type: 'rogue',     label: 'Rogue',     abbr: 'Ro', color: '#616a6b' },
  { type: 'sorcerer',  label: 'Sorcerer',  abbr: 'So', color: '#7d3c98' },
  { type: 'warlock',   label: 'Warlock',   abbr: 'Wl', color: '#4a235a' },
  { type: 'wizard',    label: 'Wizard',    abbr: 'Wi', color: '#1a5276' },
  { type: 'artificer', label: 'Artificer', abbr: 'Ar', color: '#9c640c' },
];

// Generic monsters come with a sensible default stat block (darkvision in ft;
// initBonus defaults to +1, size to 1 = Medium or smaller)
export const MONSTER_TOKENS = [
  { type: 'humanoid',    label: 'Bandit',      abbr: 'Hu', color: '#424949', hp: 11, ac: 12, actions: 'Scimitar | melee | 3 | 1d6+1 slashing | 5\nLight Crossbow | ranged | 3 | 1d8+1 piercing | 80' },
  { type: 'goblin',      label: 'Goblin',      abbr: 'Gb', color: '#4d6b2f', hp: 7, ac: 15, darkvision: 60, actions: 'Scimitar | melee | 4 | 1d6+2 slashing | 5\nShortbow | ranged | 4 | 1d6+2 piercing | 80' },
  { type: 'beast',       label: 'Wolf',        abbr: 'Be', color: '#935116', hp: 11, ac: 13, speed: 40, actions: 'Bite | melee | 4 | 2d4+2 piercing | 5' },
  { type: 'undead',      label: 'Skeleton',    abbr: 'Un', color: '#717d7e', hp: 13, ac: 13, darkvision: 60, actions: 'Shortsword | melee | 4 | 1d6+2 piercing | 5\nShortbow | ranged | 4 | 1d6+2 piercing | 80' },
  { type: 'monstrosity', label: 'Owlbear',     abbr: 'Mn', color: '#5b2333', hp: 59, ac: 13, speed: 40, size: 2, darkvision: 60,
    saves: { str: 5, dex: 1, con: 3, int: -4, wis: 1, cha: -2 }, actions: 'Beak | melee | 7 | 1d10+5 piercing | 5\nClaws | melee | 7 | 2d8+5 slashing | 5' },
  { type: 'giant',       label: 'Ogre',        abbr: 'Gi', color: '#5d6d7e', hp: 59, ac: 11, darkvision: 60, actions: 'Greatclub | melee | 6 | 2d8+4 bludgeoning | 5\nJavelin | melee | 6 | 2d6+4 piercing | 5 | | thrown:30' },
  { type: 'dragon',      label: 'Young Dragon', abbr: 'Dg', color: '#7b241c', hp: 178, ac: 18, speed: 40, darkvision: 120, actions: 'Bite | melee | 10 | 2d10+6 piercing | 10\nClaw | melee | 10 | 2d6+6 slashing | 5\nFire Breath | save:dex | 17 | 16d6 fire | 30 | 30 cone' },
  { type: 'jackal',      label: 'Jackal',      abbr: 'Ja', color: '#a0743c', hp: 3, ac: 12, speed: 40, initBonus: 2,
    saves: { str: -1, dex: 2, con: 0, int: -4, wis: 1, cha: -2 }, actions: 'Bite | melee | 1 | 1d4-1 piercing | 5' },
  // Basilisk (SRD): the bite's 2d6 poison is rolled in with its piercing. Petrifying Gaze is a
  // trait (start of a creature's turn within 30 ft, if it can see the basilisk's eyes): bonus here
  // so it doesn't use the bite. A failed save restrains; failing again on its next turn petrifies.
  { type: 'basilisk',    label: 'Basilisk',    abbr: 'Bs', color: '#4f6d7a', hp: 52, ac: 15, speed: 20, size: 1, darkvision: 60, initBonus: -1,
    saves: { str: 3, dex: -1, con: 2, int: -4, wis: -1, cha: -2 },
    actions: 'Bite | melee | 5 | 4d6+3 piercing | 5\nPetrifying Gaze | save:con | 12 | | 30 | | bonus, nohalf, cond:restrained' },
  // Young Basilisk (Out of the Abyss, CR 1): bite's 1d4 poison rolled in with its piercing; its
  // Petrifying Gaze reaches 15 ft. Uses the Basilisk portrait (`art`).
  { type: 'young-basilisk', label: 'Young Basilisk', abbr: 'yB', color: '#6b8a96', hp: 22, ac: 13, speed: 15, size: 1, darkvision: 60, initBonus: -1, art: 'basilisk',
    saves: { str: 1, dex: -1, con: 2, int: -4, wis: -1, cha: -2 },
    actions: 'Bite | melee | 3 | 2d4+1 piercing | 5\nPetrifying Gaze | save:con | 12 | | 15 | | bonus, nohalf, cond:restrained' },
  // Wyvern (SRD): flies 80 ft (walks 20), so the map uses its flying speed. Multiattack is
  // a bite and a stinger; on a stinger hit, roll Stinger Venom (bonus here so it doesn't use an attack)
  { type: 'wyvern',      label: 'Wyvern',      abbr: 'Wy', color: '#8a4b2d', hp: 110, ac: 13, speed: 80, size: 2, darkvision: 60, initBonus: 0, attacksPerAction: 2,
    saves: { str: 4, dex: 0, con: 3, int: -3, wis: 1, cha: -2 },
    actions: 'Bite | melee | 7 | 2d6+4 piercing | 10\nStinger | melee | 7 | 2d6+4 piercing | 10\nClaws | melee | 7 | 2d8+4 slashing | 5\nStinger Venom | save:con | 15 | 7d6 poison | 10 | | bonus' },
  // Sandworm (D&D Wiki homebrew, CR 9): burrows 30 ft and tunnels through rock at half that.
  // Multiattack is a bite and a slam; on a slam hit, roll Slam Knockdown (bonus here so it
  // doesn't use an attack). Vulnerable to necrotic and thunder; resists fire and nonmagical
  // weapons; immune to poison, blinded and poisoned; blindsight 30 ft, tremorsense 60 ft.
  { type: 'sandworm',    label: 'Sandworm',    abbr: 'Sw', color: '#b08d57', hp: 149, ac: 18, speed: 40, size: 3, initBonus: 2, attacksPerAction: 2,
    saves: { str: 9, dex: 2, con: 9, int: -4, wis: -1, cha: -4 },
    actions: 'Bite | melee | 9 | 2d10+5 piercing | 15\nSlam | melee | 9 | 3d8+5 bludgeoning | 30\nSlam Knockdown | save:str | 15 | | 30 | | bonus, nohalf, cond:prone' },
  // Skeleton Archer (Monstershuffler community stat block, CR 1): multiattack is two longbow
  // shots. Saves are its ability modifiers. Vulnerable to bludgeoning; immune to poison,
  // exhaustion and poisoned (not modelled). Portrait: img/monsters/skeleton-archer.jpg.
  { type: 'skeleton-archer', label: 'Skeleton Archer', abbr: 'SA', color: '#8c8a7d', hp: 19, ac: 15, speed: 30, darkvision: 60, initBonus: 3, attacksPerAction: 2,
    saves: { str: -1, dex: 3, con: 2, int: -2, wis: -1, cha: -3 },
    actions: 'Longbow | ranged | 5 | 1d8+3 piercing | 150\nShortsword | melee | 5 | 1d6+3 piercing | 5' },
  // Gelatinous Cube (Basic Rules 2014, CR 2): Large, transparent (DC 15 Perception to spot while
  // still). Blindsight 60 ft is played as darkvision 60. Engulf: on a failed DC 12 Dex save a
  // creature takes 3d6 acid and is restrained (engulfed); a success takes nothing. Engulfed
  // creatures take 6d6 acid at the start of each of the cube's turns: roll Digest (bonus here so
  // it doesn't use the action). Escaping takes an action and a DC 12 Strength check.
  { type: 'gelatinous-cube', label: 'Gelatinous Cube', abbr: 'GC', color: '#5fb8a0', hp: 84, ac: 6, speed: 15, size: 2, darkvision: 60, initBonus: -4,
    saves: { str: 2, dex: -4, con: 5, int: -5, wis: -2, cha: -5 },
    actions: 'Pseudopod | melee | 4 | 3d6 acid | 5\nEngulf | save:dex | 12 | 3d6 acid | 5 | | nohalf, cond:restrained\nDigest | auto | 0 | 6d6 acid | 5 | | bonus' },
  { type: 'npc',         label: 'NPC',         abbr: 'NP', color: '#2e6b8a', hp: 10, ac: 10, actions: 'Club | melee | 2 | 1d4 bludgeoning | 5' },
  // Bugbear (MM 2014, CR 1): Brute's extra die is included in the morningstar. The javelin is
  // listed as its ranged attack; in melee it deals 2d6+2.
  { type: 'bugbear',     label: 'Bugbear',     abbr: 'Bu', color: '#5c1e03', hp: 27, ac: 16, speed: 30, size: 1, darkvision: 60, initBonus: 2,
    saves: { str: 2, dex: 2, con: 1, int: -1, wis: 0, cha: -1 },
    actions: 'Morningstar | melee | 4 | 2d8+2 piercing | 5\nJavelin | ranged | 4 | 1d6+2 piercing | 30' },
  // Spectator (MM 2014, CR 3): hovers, so the map uses its flying speed. Its action is one bite or
  // up to two different eye rays; the first ray marks the action as used, so just roll the second.
  // Confusion Ray has no matching condition: apply its effect by hand.
  { type: 'spectator',   label: 'Spectator',   abbr: 'Sp', color: '#327a3c', hp: 39, ac: 14, speed: 30, size: 1, darkvision: 120, initBonus: 2,
    saves: { str: -1, dex: 2, con: 2, int: 1, wis: 2, cha: 0 },
    actions: 'Bite | melee | 1 | 1d6-1 piercing | 5\nConfusion Ray | save:wis | 13 | | 90 | | nohalf\nParalyzing Ray | save:con | 13 | | 90 | | nohalf, cond:paralyzed\nFear Ray | save:wis | 13 | | 90 | | nohalf, cond:frightened\nWounding Ray | save:con | 13 | 3d10 necrotic | 90' },
  // Hellhound (MM 2014, CR 3): Fire Breath recharges on a 5-6 (not modelled).
  { type: 'hellhound',   label: 'Hellhound',   abbr: 'Hh', color: '#750101', hp: 45, ac: 15, speed: 50, size: 1, darkvision: 60, initBonus: 1,
    saves: { str: 3, dex: 1, con: 2, int: -2, wis: 1, cha: -2 },
    actions: 'Bite | melee | 5 | 1d8+3 piercing, 2d6 fire | 5\nFire Breath | save:dex | 12 | 6d6 fire | 15 | 15 cone' },
  // Zombie (MM 2014, CR 1/4): Undead Fortitude (not modelled): dropping to 0 HP, it stays at 1 on a
  // Con save (+3) against DC 5 + the damage, unless the damage was radiant or a critical hit.
  { type: 'zombie',      label: 'Zombie',      abbr: 'Zo', color: '#6b7a4f', hp: 22, ac: 8, speed: 20, size: 1, darkvision: 60, initBonus: -2,
    saves: { str: 1, dex: -2, con: 3, int: -4, wis: 0, cha: -3 },
    actions: 'Slam | melee | 3 | 1d6+1 bludgeoning | 5' },
  // Death Dog (MM 2014, CR 1): two bites. A creature that's bitten saves against disease: roll
  // Bite Disease (bonus here so it doesn't use an attack).
  { type: 'death-dog',   label: 'Death Dog',   abbr: 'DD', color: '#5a4636', hp: 39, ac: 12, speed: 40, size: 1, darkvision: 120, initBonus: 2, attacksPerAction: 2,
    saves: { str: 2, dex: 2, con: 2, int: -4, wis: 1, cha: -2 },
    actions: 'Bite | melee | 4 | 1d6+2 piercing | 5\nBite Disease | save:con | 12 | | 5 | | bonus, nohalf, cond:poisoned' },
  // Green Hag (MM 2014, CR 3): Illusory Appearance and Invisible Passage (add the invisible
  // condition) are played by hand.
  { type: 'green-hag',   label: 'Green Hag',   abbr: 'GH', color: '#3f6b3a', hp: 82, ac: 17, speed: 30, size: 1, darkvision: 60, initBonus: 1,
    saves: { str: 4, dex: 1, con: 3, int: 1, wis: 2, cha: 2 },
    actions: 'Claws | melee | 6 | 2d8+4 slashing | 5\nVicious Mockery | save:wis | 12 | 1d4 psychic | 60 | | nohalf' },
  // Night Hag (MM 2014, CR 5): Magic Resistance (advantage on saves against magic), Etherealness,
  // Nightmare Haunting and its 2/day spells (ray of enfeeblement, sleep, plane shift) are played by hand.
  { type: 'night-hag',   label: 'Night Hag',   abbr: 'NH', color: '#4b3b6b', hp: 112, ac: 17, speed: 30, size: 1, darkvision: 120, initBonus: 2,
    saves: { str: 4, dex: 2, con: 3, int: 3, wis: 2, cha: 3 },
    actions: 'Claws | melee | 7 | 2d8+4 slashing | 5\nMagic Missile | auto | 0 | 1d4+1 force | 120 | | targets:3' },
  // Vampire Spawn (MM 2014, CR 5): two attacks, only one a bite, and only on a creature that's
  // willing, grappled, incapacitated or restrained. By hand: the bite heals it for the necrotic
  // damage (and lowers the target's max HP), claws can grapple (escape DC 13) instead of dealing
  // damage, and it regains 10 HP at the start of its turn.
  { type: 'vampire-spawn', label: 'Vampire Spawn', abbr: 'VS', color: '#7a3b46', hp: 82, ac: 15, speed: 30, size: 1, darkvision: 60, initBonus: 3, attacksPerAction: 2,
    saves: { str: 3, dex: 6, con: 3, int: 0, wis: 3, cha: 1 },
    actions: 'Claws | melee | 6 | 2d4+3 slashing | 5\nBite | melee | 6 | 1d6+3 piercing, 2d6 necrotic | 5' },
  // Vampire (MM 2014, CR 13): as its spawn, but the grapple is an unarmed strike (escape DC 18)
  // and it regains 20 HP. Also by hand: Shapechanger, Misty Escape, Children of the Night, Legendary
  // Resistance (3/day) and 3 legendary actions (move, unarmed strike, or a bite for 2).
  { type: 'vampire',     label: 'Vampire',     abbr: 'Va', color: '#8b0f1f', hp: 144, ac: 16, speed: 30, size: 1, darkvision: 120, initBonus: 4, attacksPerAction: 2,
    saves: { str: 4, dex: 9, con: 4, int: 3, wis: 7, cha: 9 },
    actions: 'Unarmed Strike | melee | 9 | 1d8+4 bludgeoning | 5\nBite | melee | 9 | 1d6+4 piercing, 3d6 necrotic | 5\nCharm | save:wis | 17 | | 30 | | nohalf, cond:charmed' },
  // Lich (MM 2014, CR 21): truesight 120 ft is played as darkvision. On a touch that hits, roll
  // Touch Paralysis. Its attack spells are listed; its other spells, and the slots it has left (4/3/3/3/3/1/
  // 1/1/1 for levels 1-9), are tracked by hand. So are Legendary Resistance (3/day) and its 3
  // legendary actions: a cantrip, the touch (2), Frightening Gaze (2) and Disrupt Life (3), which
  // takes targets one by one so the lich isn't caught in it. Those two are bonus here so they
  // don't use its action.
  { type: 'lich',        label: 'Lich',        abbr: 'Li', color: '#3b5f6b', hp: 135, ac: 17, speed: 30, size: 1, darkvision: 120, initBonus: 3,
    saves: { str: 0, dex: 3, con: 10, int: 12, wis: 9, cha: 3 },
    actions: 'Paralyzing Touch | spell | 12 | 3d6 cold | 5\nTouch Paralysis | save:con | 18 | | 5 | | bonus, nohalf, cond:paralyzed\nRay of Frost | spell | 12 | 4d8 cold | 60\nMagic Missile | auto | 0 | 1d4+1 force | 120 | | slot:1, targets:3\nThunderwave | save:con | 20 | 2d8 thunder | 15 | 15 cube | slot:1\nAcid Arrow | spell | 12 | 4d4 acid | 90 | | slot:2\nFireball | save:dex | 20 | 8d6 fire | 150 | 20 | slot:3\nBlight | save:con | 20 | 8d8 necrotic | 30 | | slot:4\nCloudkill | save:con | 20 | 5d8 poison | 120 | 20 | slot:5, conc\nDisintegrate | save:dex | 20 | 10d6+40 force | 60 | | slot:6, nohalf\nFinger of Death | save:con | 20 | 7d8+30 necrotic | 60 | | slot:7\nPower Word Stun | auto | 0 | | 60 | | slot:8, cond:stunned\nFrightening Gaze | save:wis | 18 | | 10 | | bonus, nohalf, cond:frightened\nDisrupt Life | save:con | 18 | 6d6 necrotic | 20 | | bonus, targets:10' },
  // Giant Frog (MM 2014, CR 1/4): walks and swims 30 ft. A bite grapples (escape DC 11) and restrains,
  // and the frog can't bite anyone else meanwhile. Swallow is a bite on a Small or smaller creature it's
  // grappling: take grappled off by hand, and roll Swallowed Acid at the start of each of the frog's
  // turns (bonus here so it doesn't use the action).
  { type: 'giant-frog',  label: 'Giant Frog',  abbr: 'GF', color: '#5c7a2e', hp: 18, ac: 11, speed: 30, size: 1, darkvision: 30, initBonus: 1,
    saves: { str: 1, dex: 1, con: 0, int: -4, wis: 0, cha: -4 },
    actions: 'Bite | melee | 3 | 1d6+1 piercing | 5 | | cond:grappled, cond:restrained\nSwallow | melee | 3 | 1d6+1 piercing | 5 | | cond:blinded, cond:restrained\nSwallowed Acid | auto | 0 | 2d4 acid | 5 | | bonus' },
];

export const ALL_TOKENS = [...PLAYER_TOKENS, ...MONSTER_TOKENS];

// Monster portraits shown when hovering a token (public/img/monsters/<slug>.jpg).
// To add one, drop a resized image in that folder and list its slug here.
export const MONSTER_ART = {
  'bandit': 'Bandit', 'basilisk': 'Basilisk', 'bugbear': 'Bugbear', 'death-dog': 'Death Dog', 'giant-frog': 'Giant Frog', 'goblin': 'Goblin', 'green-hag': 'Green Hag', 'hellhound': 'Hellhound', 'jackal': 'Jackal', 'lich': 'Lich',
  'night-hag': 'Night Hag', 'ogre': 'Ogre', 'sandworm': 'Sandworm', 'skeleton': 'Skeleton', 'skeleton-archer': 'Skeleton Archer', 'spectator': 'Spectator', 'vampire': 'Vampire',
  'vampire-spawn': 'Vampire Spawn', 'wolf': 'Wolf', 'wyvern': 'Wyvern', 'zombie': 'Zombie',
};
// Art painted as a full scene rather than on a white background; the card
// shows these edge to edge instead of blending them into the parchment
export const SCENE_ART = new Set(['skeleton-archer']);

const artSlug = name => String(name || '').toLowerCase().replace(/\s+\d+$/, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// Portrait for a token: { url, scene } or null. token.art: undefined = match
// by name ("Goblin 3" → goblin), 'none' = never, otherwise a MONSTER_ART slug.
export function monsterArt(t) {
  if (!t || t.charId || t.art === 'none') return null;
  const slug = t.art && MONSTER_ART[t.art] ? t.art : artSlug(t.name);
  return MONSTER_ART[slug] ? { url: `img/monsters/${slug}.jpg`, scene: SCENE_ART.has(slug) } : null;
}

export const monsterArtUrl = t => monsterArt(t)?.url || null;
export const tokenDef = type => ALL_TOKENS.find(t => t.type === type) || MONSTER_TOKENS[0];

export const CONDITIONS = [
  'blinded', 'charmed', 'deafened', 'frightened', 'grappled', 'incapacitated', 'invisible',
  'paralyzed', 'petrified', 'poisoned', 'prone', 'restrained', 'stunned', 'unconscious',
  'concentrating', 'blessed', 'hasted', 'raging', 'outlined', 'half cover', 'three-quarters cover', 'dead',
];

export const DAMAGE_COLORS = {
  fire: '#ff7a1a', cold: '#7fd7ff', lightning: '#ffe94d', thunder: '#9db4ff', acid: '#9cff3a',
  poison: '#5fd35f', necrotic: '#9b59b6', radiant: '#ffe9a6', force: '#ff5ce1', psychic: '#ff7ab8',
  slashing: '#f2f2f2', piercing: '#e6e6e6', bludgeoning: '#d9d0c0', healing: '#58ff9a',
};

export const HEX_TERRAINS = {
  plains:    { label: 'Plains',    color: '#7d9b4c' },
  grassland: { label: 'Grassland', color: '#93b25a' },
  forest:    { label: 'Forest',    color: '#2f6b3a' },
  jungle:    { label: 'Jungle',    color: '#1e5a2a' },
  hills:     { label: 'Hills',     color: '#9a8a55' },
  mountains: { label: 'Mountains', color: '#7b746a' },
  swamp:     { label: 'Swamp',     color: '#4a5d3a' },
  desert:    { label: 'Desert',    color: '#d6b46a' },
  tundra:    { label: 'Tundra',    color: '#c9d6db' },
  water:     { label: 'Water',     color: '#2e5f8a' },
  deep:      { label: 'Deep Sea',  color: '#1b3d63' },
  badlands:  { label: 'Badlands',  color: '#9c5a3a' },
  farmland:  { label: 'Farmland',  color: '#b4a24e' },
};

export const HEX_ICONS = {
  city: '🏰', village: '🏘️', tower: '🗼', ruins: '🏛️', cave: '🕳️', dungeon: '💀', camp: '⛺',
  temple: '⛩️', port: '⚓', portal: '🌀', treasure: '💎', danger: '⚠️', lair: '🐉', shrine: '🕯️',
  mine: '⛏️', inn: '🍺', quest: '❗', tree: '🌳',
};
