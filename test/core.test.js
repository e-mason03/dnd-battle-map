// Run with: npm run check
import test from 'node:test';
import assert from 'node:assert/strict';
import { travelNeedsVote } from '../public/js/core/dungeon.js';
import { initialState, applyOp, canApply, redactState, playerMessages, inspectBefore, tokenView, redactSection, checkAttack } from '../public/js/core/ops.js';
import { parseDice, roll } from '../public/js/core/dice.js';
import { hexDistance, hexNeighbors, hexCenter, pixelToHex } from '../public/js/core/hexmath.js';
import { parseActionLine, actionToLine, resolveAction, parseActionText } from '../public/js/core/actions.js';
import { parseDdbCharacter, extractDdbId, targetsFromDescription } from '../public/js/core/ddb.js';

const DM = { name: 'Dee', role: 'dm' };
const PLAYER = { name: 'Pat', role: 'player' };
let n = 0;
const op = (o, by = 'Dee') => ({ id: 'op' + (++n), ts: 1000 + n, by, ...o });

function withParty() {
  const s = initialState();
  applyOp(s, op({ type: 'party.upsertChar', char: { id: 'c1', name: 'Aria', player: 'Pat', hp: 20, maxHp: 20, tempHp: 0, ac: 15, level: 3, classes: [{ name: 'Rogue', level: 3 }], conditions: [], slots: [{ level: 1, max: 2, used: 0 }] } }));
  applyOp(s, op({ type: 'battle.addToken', token: { id: 'pc', charId: 'c1', col: 1, row: 1 } }));
  applyOp(s, op({ type: 'battle.addToken', token: { id: 'gob', name: 'Goblin', col: 2, row: 1, hp: 7, maxHp: 7, ac: 15, conditions: [] } }));
  return s;
}

test('dice notation parses and rolls within bounds', () => {
  assert.deepEqual(parseDice('2d6+1d4-1'), { dice: [{ count: 2, sides: 6, sign: 1 }, { count: 1, sides: 4, sign: 1 }], mod: -1 });
  for (let i = 0; i < 200; i++) {
    const r = roll('2d6+3');
    assert.ok(r.total >= 5 && r.total <= 15);
    assert.equal(roll('1d8', { crit: true }).rolls.length, 2);
  }
});

test('hex math round-trips and measures distance', () => {
  for (const o of ['flat', 'pointy']) {
    for (const [c, r] of [[0, 0], [3, 4], [7, 2], [5, 5]]) {
      const p = hexCenter(c, r, 30, o);
      assert.deepEqual(pixelToHex(p.x, p.y, 30, o), [c, r]);
      for (const nb of hexNeighbors(c, r, o)) assert.equal(hexDistance([c, r], nb, o), 1);
    }
    assert.equal(hexDistance([0, 0], [4, 0], o), 4);
  }
});

test('action lines round-trip', () => {
  const a = parseActionLine('Fire Breath | save:dex | 13 | 7d6 fire | 15 | 15 | bonus, slot:3');
  assert.equal(a.kind, 'save'); assert.equal(a.dc, 13); assert.equal(a.save, 'dex');
  assert.equal(a.damage, '7d6'); assert.equal(a.dmgType, 'fire'); assert.equal(a.radius, 15);
  assert.equal(a.cost, 'bonus'); assert.equal(a.slot, 3);
  const b = parseActionLine(actionToLine(a));
  assert.deepEqual({ ...b, id: 0 }, { ...a, id: 0 });
});

test('attack applies damage, kills, logs and records stats', () => {
  const s = withParty();
  const o = op({ type: 'battle.action', actorId: 'pc', action: { name: 'Rapier', kind: 'melee', dmgType: 'piercing' },
    results: [{ targetId: 'gob', hit: true, crit: true, ac: 15, attack: { rolls: [20], value: 20, bonus: 5, total: 25 }, damage: 12 }] }, 'Pat');
  assert.equal(canApply(o, PLAYER, s), true);
  applyOp(s, o);
  assert.equal(s.battle.tokens.gob.hp, 0);
  assert.ok(s.battle.tokens.gob.conditions.includes('dead'));
  const st = s.stats.actors['pc:c1'];
  assert.equal(st.dmgDealt, 7, 'overkill does not count');
  assert.equal(st.kills, 1); assert.equal(st.crits, 1);
  assert.equal(s.stats.dice.Pat.nat20, 1);
  assert.ok(s.log.some(l => l.text.includes('SLAIN')));
});

test('PC damage flows to the character sheet, temp HP first, then downed', () => {
  const s = withParty();
  applyOp(s, op({ type: 'party.hp', id: 'c1', mode: 'temp', amount: 5 }));
  applyOp(s, op({ type: 'battle.action', actorId: 'gob', action: { name: 'Scimitar', kind: 'melee' }, results: [{ targetId: 'pc', hit: true, damage: 8 }] }));
  assert.equal(s.party.chars.c1.tempHp, 0);
  assert.equal(s.party.chars.c1.hp, 17);
  applyOp(s, op({ type: 'battle.action', actorId: 'gob', action: { name: 'Scimitar', kind: 'melee' }, results: [{ targetId: 'pc', hit: true, damage: 30 }] }));
  assert.equal(s.party.chars.c1.hp, 0);
  assert.ok(s.party.chars.c1.conditions.includes('unconscious'));
  assert.equal(tokenView(s, s.battle.tokens.pc).hp, 0);
  applyOp(s, op({ type: 'battle.action', actorId: 'pc', action: { name: 'Potion', kind: 'heal' }, results: [{ targetId: 'pc', heal: 4 }] }));
  assert.equal(s.party.chars.c1.hp, 4);
  assert.ok(!s.party.chars.c1.conditions.includes('unconscious'));
});

test('spell slot is spent when a levelled spell is cast', () => {
  const s = withParty();
  applyOp(s, op({ type: 'battle.action', actorId: 'pc', action: { name: 'Sleep', kind: 'auto', slot: 1 }, results: [] }));
  assert.equal(s.party.chars.c1.slots[0].used, 1);
});

test('combat flow builds an encounter record', () => {
  const s = withParty();
  applyOp(s, op({ type: 'battle.combatStart', encId: 'e1', name: 'Ambush', order: [{ id: 'gob', init: 12 }, { id: 'pc', init: 18 }] }));
  assert.equal(s.battle.combat.order[0].id, 'pc');
  assert.equal(canApply(op({ type: 'battle.combatNext' }), PLAYER, s), true, 'player ends own turn');
  applyOp(s, op({ type: 'battle.combatNext' }));
  assert.equal(canApply(op({ type: 'battle.combatNext' }), PLAYER, s), 'It is not your turn');
  applyOp(s, op({ type: 'battle.combatNext' }));
  assert.equal(s.battle.combat.round, 2);
  applyOp(s, op({ type: 'battle.combatEnd' }));
  assert.equal(s.encounters[0].rounds, 2);
  assert.ok(s.encounters[0].end);
  assert.equal(s.battle.combat.active, false);
  assert.ok(s.adventure.some(e => e.title.includes('Ambush')));
});

test('players cannot do DM things or touch other characters', () => {
  const s = withParty();
  assert.notEqual(canApply(op({ type: 'battle.paint', cells: [] }), PLAYER, s), true);
  assert.notEqual(canApply(op({ type: 'npc.upsert', npc: { id: 'n' } }), PLAYER, s), true);
  assert.notEqual(canApply(op({ type: 'battle.moveToken', id: 'gob', path: [[0, 0]] }), PLAYER, s), true);
  assert.equal(canApply(op({ type: 'battle.moveToken', id: 'pc', path: [[0, 0]] }), PLAYER, s), true);
  assert.notEqual(canApply(op({ type: 'party.hp', id: 'c1', mode: 'heal', amount: 1 }), { name: 'Eve', role: 'player' }, s), true);
  applyOp(s, op({ type: 'room.settings', patch: { settings: { playersCanEdit: true } } }));
  assert.equal(canApply(op({ type: 'battle.paint', cells: [] }), PLAYER, s), true);
  assert.equal(canApply(op({ type: 'bogus' }), DM, s), 'Unknown operation');
});

test('redaction hides DM secrets from players', () => {
  const s = withParty();
  applyOp(s, op({ type: 'npc.upsert', npc: { id: 'n1', name: 'Spy', hidden: true } }));
  applyOp(s, op({ type: 'npc.upsert', npc: { id: 'n2', name: 'Barkeep', dmNotes: 'is a dragon' } }));
  applyOp(s, op({ type: 'hex.paint', hexes: [{ k: '1,1', patch: { terrain: 'forest', dmNote: 'lair' } }, { k: '2,2', patch: { terrain: 'hills', revealed: true, dmNote: 'x' } }] }));
  const before = inspectBefore(op({ type: 'battle.updateToken', id: 'gob' }), s);
  const hideOp = op({ type: 'battle.updateToken', id: 'gob', patch: { hidden: true } });
  applyOp(s, hideOp);
  const r = redactState(s);
  assert.equal(r.npcs.n1, undefined);
  assert.equal(r.npcs.n2.dmNotes, undefined);
  assert.equal(r.hex.hexes['1,1'], undefined, 'fogged hex is hidden');
  assert.deepEqual(r.hex.hexes['2,2'], { terrain: 'hills', revealed: true });
  assert.equal(r.battle.tokens.gob, undefined);
  assert.equal(playerMessages(hideOp, before, s)[0].op.type, 'battle.removeToken');
  // Unhiding sends players the (stat-stripped) token
  const b2 = inspectBefore({ type: 'battle.updateToken', id: 'gob' }, s);
  const show = op({ type: 'battle.updateToken', id: 'gob', patch: { hidden: false } });
  applyOp(s, show);
  const shown = playerMessages(show, b2, s)[0].op;
  assert.equal(shown.type, 'battle.setTokens');
  assert.equal(shown.tokens.gob.hp, undefined);
  // State JSON never contains the DM note after redaction
  assert.ok(!JSON.stringify(redactState(s)).includes('is a dragon'));
});

test('hex travel reveals and logs', () => {
  const s = initialState();
  applyOp(s, op({ type: 'hex.moveParty', to: [2, 2], dist: 0 }));
  applyOp(s, op({ type: 'hex.moveParty', to: [4, 2], dist: 2, terrainLabel: 'forest' }));
  assert.equal(s.stats.party.hexes, 2);
  assert.ok(s.hex.hexes['4,2'].revealed);
  assert.ok(s.adventure.some(e => e.text.includes('12 mi')));
});

test('caravan: DM places, moves and removes it; players see it only on revealed hexes', () => {
  const s = initialState();   // fog on
  const move = to => op({ type: 'hex.moveCaravan', to });
  assert.equal(canApply(move([1, 1]), PLAYER, s), 'Only the DM can do that');
  assert.equal(canApply(move([1, 1]), DM, s), true);
  applyOp(s, move([3, 3]));
  assert.deepEqual(s.hex.caravan, [3, 3]);
  assert.equal(redactState(s).hex.caravan, null, 'hidden under fog');
  const sent = playerMessages(move([3, 3]), {}, s)[0].op;
  assert.equal(sent.caravan, null, 'the move does not leak a fogged position');
  // Revealing the hex shows it, through the same hex update players get
  const reveal = op({ type: 'hex.paint', hexes: [{ k: '3,3', patch: { revealed: true } }] });
  applyOp(s, reveal);
  assert.deepEqual(redactState(s).hex.caravan, [3, 3]);
  const p = initialState();
  applyOp(p, playerMessages(reveal, {}, s)[0].op);
  assert.deepEqual(p.hex.caravan, [3, 3]);
  applyOp(s, move(null));
  assert.equal(s.hex.caravan, null);
});

test('resolveAction sends raw dice; the reducer decides hits against the real AC', () => {
  const actor = { id: 'pc', name: 'A' };
  // A player's view of a monster has no AC or saves — resolveAction must not need them
  const blind = { id: 'gob', name: 'Goblin', redacted: true };
  const atk = resolveAction(actor, { name: 'Bow', kind: 'ranged', bonus: 30, damage: '1d6+2' }, [blind]);
  assert.equal(atk.results[0].hit, undefined);
  assert.ok(atk.results[0].dmgRoll >= 3);
  const s = withParty();
  applyOp(s, op(atk));
  const r = atk.results[0];
  assert.equal(r.ac, 15);
  assert.equal(r.hit, r.attack.value !== 1);
  const fb = resolveAction(actor, { name: 'Fireball', kind: 'save', dc: 99, save: 'dex', damage: '8d6', radius: 20 }, [blind, { ...blind, id: 'gob2' }], { point: [3, 3] });
  assert.equal(fb.results[0].dmgRoll, fb.results[1].dmgRoll, 'AoE shares one damage roll');
  applyOp(s, op(fb));
  assert.equal(fb.results[0].save.success, false);
  assert.ok(fb.results[0].damage >= 8);
});

// A trimmed D&D Beyond v5 payload with the fields the importer reads
const DDB = {
  success: true,
  data: {
    id: 123456, name: 'Thalia', currentXp: 900, baseHitPoints: 20, bonusHitPoints: 0, removedHitPoints: 5, temporaryHitPoints: 3,
    inspiration: true, decorations: { avatarUrl: 'https://example.com/a.png' },
    race: { fullName: 'Hill Dwarf', weightSpeeds: { normal: { walk: 25 } } },
    stats: [1, 2, 3, 4, 5, 6].map(id => ({ id, value: [10, 14, 14, 10, 15, 12][id - 1] })),
    bonusStats: [], overrideStats: [],
    classes: [{ id: 77, level: 3, definition: { name: 'Cleric', spellCastingAbilityId: 5, canCastSpells: true, spellRules: { multiClassSpellSlotDivisor: 1, levelSpellSlots: [[], [2], [3], [4, 2]] } }, subclassDefinition: { name: 'Life Domain' } }],
    modifiers: {
      race: [{ type: 'bonus', subType: 'constitution-score', value: 2 }, { type: 'bonus', subType: 'wisdom-score', value: 1 }, { type: 'bonus', subType: 'hit-points-per-level', value: 1 }],
      class: [{ type: 'proficiency', subType: 'wisdom-saving-throws' }, { type: 'proficiency', subType: 'charisma-saving-throws' }, { type: 'proficiency', subType: 'perception' }],
      item: [{ type: 'bonus', subType: 'armor-class', value: 1, componentId: 900 }, { type: 'bonus', subType: 'armor-class', value: 5, componentId: 901 }],
      background: [], feat: [],
    },
    inventory: [
      { equipped: true, definition: { id: 1, name: 'Chain Mail', armorTypeId: 3, armorClass: 16 } },
      { equipped: true, definition: { id: 2, name: 'Shield', armorTypeId: 4, armorClass: 2 } },
      { equipped: true, isAttuned: true, definition: { id: 900, name: 'Ring of Protection', canAttune: true } },
      { equipped: false, definition: { id: 901, name: 'Unequipped Thing' } },
      { equipped: true, definition: { id: 3, name: 'Mace', attackType: 1, damage: { diceString: '1d6' }, damageType: 'Bludgeoning', range: 5, properties: [] } },
    ],
    spellSlots: [{ level: 1, used: 1, available: 0 }, { level: 2, used: 0, available: 0 }],
    pactMagic: [],
    classSpells: [{ characterClassId: 77, spells: [
      { prepared: true, definition: { name: 'Guiding Bolt', level: 1, requiresAttackRoll: true, range: { origin: 'Ranged', rangeValue: 120 }, modifiers: [{ type: 'damage', subType: 'radiant', die: { diceCount: 4, diceValue: 6 } }], activation: { activationType: 1 } } },
      { prepared: true, definition: { name: 'Cure Wounds', level: 1, range: { origin: 'Touch' }, modifiers: [{ type: 'bonus', subType: 'hit-points', usePrimaryStat: true, die: { diceCount: 1, diceValue: 8 } }], activation: { activationType: 1 } } },
      { prepared: false, definition: { name: 'Inflict Wounds', level: 1, requiresAttackRoll: true, range: { origin: 'Touch' }, modifiers: [{ type: 'damage', subType: 'necrotic', die: { diceCount: 3, diceValue: 10 } }] } },
      { definition: { name: 'Sacred Flame', level: 0, requiresSavingThrow: true, saveDcAbilityId: 2, range: { origin: 'Ranged', rangeValue: 60 }, modifiers: [{ type: 'damage', subType: 'radiant', die: { diceCount: 1, diceValue: 8 } }] } },
    ] }],
    spells: {}, conditions: [{ id: 11, level: null }], deathSaves: { failCount: 0, successCount: 0 }, currencies: { gp: 15, sp: 5, pp: 1 },
  },
};

test('D&D Beyond import derives the numbers a sheet shows', () => {
  const ch = parseDdbCharacter(DDB);
  assert.equal(ch.name, 'Thalia');
  assert.equal(ch.level, 3);
  assert.equal(ch.abilities.con, 16);
  assert.equal(ch.abilities.wis, 16);
  assert.equal(ch.maxHp, 20 + 3 * 3 + 3, 'base + CON×lvl + dwarven toughness');
  assert.equal(ch.hp, ch.maxHp - 5);
  assert.equal(ch.tempHp, 3);
  assert.equal(ch.ac, 16 + 2 + 1, 'heavy armor + shield + attuned ring; unequipped item ignored');
  assert.equal(ch.speed, 25);
  assert.equal(ch.saves.wis, 3 + 2);
  assert.equal(ch.passivePerception, 10 + 3 + 2);
  assert.deepEqual(ch.slots, [{ level: 1, max: 4, used: 1 }, { level: 2, max: 2, used: 0 }]);
  assert.equal(ch.spellDc, 13);
  assert.equal(ch.spellAttack, 5);
  assert.deepEqual(ch.conditions, ['poisoned']);
  assert.equal(ch.gold, 26);
  const names = ch.actions.map(a => a.name);
  assert.ok(names.includes('Mace') && names.includes('Guiding Bolt') && names.includes('Cure Wounds') && names.includes('Sacred Flame'));
  assert.ok(!names.includes('Inflict Wounds'), 'unprepared spells skipped for prepared casters');
  const mace = ch.actions.find(a => a.name === 'Mace');
  assert.equal(mace.bonus, 2); assert.equal(mace.damage, '1d6');
  const cure = ch.actions.find(a => a.name === 'Cure Wounds');
  assert.equal(cure.kind, 'heal'); assert.equal(cure.damage, '1d8+3'); assert.equal(cure.slot, 1);
  const flame = ch.actions.find(a => a.name === 'Sacred Flame');
  assert.equal(flame.kind, 'save'); assert.equal(flame.save, 'dex'); assert.equal(flame.dc, 13); assert.equal(flame.half, false);
  assert.equal(extractDdbId('https://www.dndbeyond.com/characters/98765432/abc'), '98765432');
  assert.throws(() => parseDdbCharacter({ hello: 1 }));
});

test('D&D Beyond import reads multi-target spells from their description', () => {
  const raw = structuredClone(DDB);
  raw.data.spells.race = [{ definition: { name: 'Comet Shards', level: 1, requiresAttackRoll: true, range: { origin: 'Ranged', rangeValue: 90 },
    description: '<p>You hurl three blazing comet shards at creatures you can see within range.</p><p><strong><em>At Higher Levels.</em></strong> When you cast this spell using a spell slot of 2nd level or higher, you create one more comet for each slot level above 1st.</p>',
    modifiers: [{ type: 'damage', subType: 'fire', die: { diceCount: 2, diceValue: 6 } }], activation: { activationType: 1 } } }];
  const comet = parseDdbCharacter(raw).actions.find(a => a.name === 'Comet Shards');
  assert.deepEqual([comet.kind, comet.targets, comet.upcast], ['spell', 3, { targets: 1 }]);
  assert.equal(upcastAction(comet, 3).targets, 5, 'two more comets from a 3rd-level slot');

  assert.deepEqual(targetsFromDescription('You create three glowing darts of magical force. ... the spell creates one more dart for each slot level above 1st.'), { targets: 3, upcast: { targets: 1 } });
  assert.deepEqual(targetsFromDescription('You create three rays of fire. ... you create one additional ray for each slot level above 2nd.'), { targets: 3, upcast: { targets: 1 } });
  assert.deepEqual(targetsFromDescription('A bolt strikes a creature. You can target one additional creature for each spell slot level above 1st.'), { targets: 1, upcast: { targets: 1 } });
  assert.equal(targetsFromDescription('The damage increases by 1d6 for each slot level above 3rd.'), null);
  assert.equal(targetsFromDescription(undefined), null);
});

test('inventory: add, use, give, stash and permissions', () => {
  const s = withParty();
  const EVE = { name: 'Eve', role: 'player' };
  const potion = { id: 'p1', name: 'Potion of Healing', cat: 'consumable', qty: 3 };
  assert.equal(canApply(op({ type: 'party.item', owner: 'c1', item: potion }), PLAYER, s), true);
  assert.notEqual(canApply(op({ type: 'party.item', owner: 'c1', item: potion }), EVE, s), true);
  assert.equal(canApply(op({ type: 'party.item', owner: 'party', item: potion }), EVE, s), true, 'anyone can use the party stash');
  assert.equal(canApply(op({ type: 'party.itemMove', from: 'party', to: 'c1', itemId: 'x' }), EVE, s), true);
  assert.notEqual(canApply(op({ type: 'party.itemMove', from: 'c1', to: 'party', itemId: 'p1' }), EVE, s), true);

  applyOp(s, op({ type: 'party.item', owner: 'c1', item: potion }));
  applyOp(s, op({ type: 'party.item', owner: 'c1', item: { ...potion, qty: 2 } }));
  assert.deepEqual(s.party.chars.c1.inventory.map(i => [i.id, i.qty]), [['p1', 2]], 'upsert by id');

  // Splitting a stack into the stash, then merging into a matching stack
  applyOp(s, op({ type: 'party.itemMove', from: 'c1', to: 'party', itemId: 'p1', qty: 1 }));
  assert.equal(s.party.chars.c1.inventory[0].qty, 1);
  assert.equal(s.party.items.length, 1);
  assert.equal(s.party.items[0].cat, 'consumable', 'category survives the move');
  applyOp(s, op({ type: 'party.itemMove', from: 'c1', to: 'party', itemId: 'p1' }));
  assert.equal(s.party.chars.c1.inventory.length, 0);
  assert.deepEqual(s.party.items.map(i => i.qty), [2]);

  applyOp(s, op({ type: 'party.itemRemove', owner: 'party', itemId: s.party.items[0].id }));
  assert.equal(s.party.items.length, 0);

  // Rooms saved before inventories existed have no party.items
  delete s.party.items;
  applyOp(s, op({ type: 'party.item', owner: 'party', item: { id: 'k', name: 'Crypt key', cat: 'quest', qty: 1 } }));
  assert.equal(s.party.items[0].name, 'Crypt key');
});

test('D&D Beyond inventory import is categorized and re-sync keeps table-added items', () => {
  const ch = parseDdbCharacter(DDB);
  const cat = name => ch.inventory.find(i => i.name === name)?.cat;
  assert.equal(cat('Chain Mail'), 'armor');
  assert.equal(cat('Shield'), 'armor');
  assert.equal(cat('Mace'), 'weapon');
  assert.equal(cat('Ring of Protection'), 'gear');
  assert.ok(ch.inventory.find(i => i.name === 'Chain Mail').equipped);

  const s = initialState();
  applyOp(s, op({ type: 'party.upsertChar', char: ch }));
  applyOp(s, op({ type: 'party.item', owner: ch.id, item: { id: 'mine', name: 'Strange idol', cat: 'quest', qty: 1 } }));
  applyOp(s, op({ type: 'party.upsertChar', char: parseDdbCharacter(DDB), keepLive: true }));
  const inv = s.party.chars[ch.id].inventory;
  assert.equal(inv.filter(i => i.name === 'Mace').length, 1, 'imported gear replaced, not duplicated');
  assert.ok(inv.some(i => i.id === 'mine'));

  // Saving from the sheet editor (no inventory field) keeps the bag
  const { inventory, ...rest } = s.party.chars[ch.id];
  applyOp(s, op({ type: 'party.upsertChar', char: { ...rest, ac: 20 } }));
  assert.equal(s.party.chars[ch.id].inventory.length, inv.length);
});

test('turn order skips the dead', () => {
  const s = withParty();
  applyOp(s, op({ type: 'battle.addToken', token: { id: 'gob2', name: 'Goblin 2', col: 3, row: 1, hp: 7, maxHp: 7, conditions: [] } }));
  applyOp(s, op({ type: 'battle.combatStart', encId: 'e', order: [{ id: 'pc', init: 20 }, { id: 'gob', init: 15 }, { id: 'gob2', init: 10 }] }));
  applyOp(s, op({ type: 'battle.action', actorId: 'pc', action: { name: 'Stab', kind: 'melee' }, results: [{ targetId: 'gob', hit: true, damage: 20 }] }));
  applyOp(s, op({ type: 'battle.combatNext' }));
  assert.equal(s.battle.combat.order[s.battle.combat.turn].id, 'gob2');
  applyOp(s, op({ type: 'battle.combatNext' }));
  assert.equal(s.battle.combat.order[s.battle.combat.turn].id, 'pc');
  assert.equal(s.battle.combat.round, 2);
});

import { computeCover, withManualCover } from '../public/js/core/cover.js';
import { makeCells } from '../public/js/core/ops.js';
import { reachable, buildPath, cellKey } from '../public/js/views/pathing.js';

function coverMap(features = {}, walls = []) {
  const map = { width: 12, height: 8, cells: makeCells(12, 8) };
  for (const [k, f] of Object.entries(features)) { const [c, r] = k.split(',').map(Number); map.cells[r][c].feature = f; }
  for (const [c, r] of walls) map.cells[r][c].elevation = 4;
  return map;
}
const A = { id: 'a', col: 1, row: 3, size: 1 };
const T = { id: 't', col: 6, row: 3, size: 1 };

test('cover: open ground, obstacles, walls and creatures', () => {
  assert.equal(computeCover(coverMap(), { from: A, target: T }), 'none');
  assert.equal(computeCover(coverMap({ '5,3': 'crate' }), { from: A, target: T }), 'half', 'crate caps at half');
  assert.equal(computeCover(coverMap({ '5,3': 'pillar' }), { from: A, target: T }), 'three', 'pillar directly between');
  assert.equal(computeCover(coverMap({}, [[4, 2], [4, 3], [4, 4]]), { from: A, target: T }), 'total', 'wall blocks sight');
  assert.equal(computeCover(coverMap({ '4,3': 'door' }), { from: A, target: T }), 'total', 'closed door in the same row blocks every line');
  assert.equal(computeCover(coverMap({ '4,3': 'doorOpen' }), { from: A, target: T }), 'none', 'open door does not');
  assert.equal(computeCover(coverMap({}, [[4, 3]]), { from: { id: 'a', col: 1, row: 1 }, target: T }), 'half', 'a lone wall square seen at an angle');
  assert.equal(computeCover(coverMap({}), { from: A, target: T, others: [{ id: 'x', col: 4, row: 3 }] }), 'half', 'creature in the way');
  assert.equal(computeCover(coverMap({ '5,1': 'pillar' }), { from: A, target: T }), 'none', 'obstacle off the line');
  // The attacker's own square never counts
  assert.equal(computeCover(coverMap({ '1,3': 'crate' }), { from: A, target: T }), 'none');
  // AoE from a point: walls between point and target shield it
  assert.equal(computeCover(coverMap({}, [[4, 2], [4, 3], [4, 4]]), { from: { id: 'o', col: 2, row: 3 }, point: [2.5, 3.5], target: T }), 'total');
  assert.equal(withManualCover('none', ['half cover']), 'half');
  assert.equal(withManualCover('half', ['three-quarters cover']), 'three');
  assert.equal(withManualCover('three', ['half cover']), 'three');
});

test('cover raises AC and DEX saves when the reducer resolves an action', () => {
  const s = withParty();
  s.battle.tokens.gob.saves = { dex: 1, wis: 1 };
  s.battle.tokens.gob.hp = 999; s.battle.tokens.gob.maxHp = 999;
  const atk = op({ type: 'battle.action', actorId: 'pc', action: { name: 'Bow', kind: 'ranged' }, results: [{ targetId: 'gob', cover: 'three', attack: { rolls: [10], value: 10, bonus: 9, total: 19 }, dmgRoll: 4 }] });
  applyOp(s, atk);
  assert.equal(atk.results[0].ac, 20);
  assert.equal(atk.results[0].hit, false, '19 misses AC 15 + 5');
  const fb = op({ type: 'battle.action', actorId: 'pc', action: { name: 'Fireball', kind: 'save', half: true }, results: [{ targetId: 'gob', cover: 'half', save: { ability: 'dex', dc: 15, d20: 11 }, dmgRoll: 20 }] });
  applyOp(s, fb);
  assert.equal(fb.results[0].save.bonus, 3);
  assert.equal(fb.results[0].save.success, false);
  assert.equal(fb.results[0].damage, 20);
  const r = resolveAction({ id: 'pc' }, { name: 'Fear', kind: 'save', save: 'wis', dc: 15, damage: '' }, [{ id: 'gob', name: 'G', cover: 'half' }]);
  assert.equal(r.results[0].cover, undefined, 'cover only helps DEX saves');
});

test('players never receive monster HP, AC or saves', () => {
  const s = withParty();
  s.battle.tokens.gob.saves = { dex: 2 };
  // Initial sync
  const view = redactSection('battle', s.battle, s);
  assert.deepEqual(Object.keys(view.tokens.gob).filter(k => ['hp', 'maxHp', 'ac', 'saves', 'actions'].includes(k)), []);
  assert.equal(view.tokens.gob.health, 'unhurt');
  assert.equal(view.tokens.pc.charId, 'c1', 'PC tokens untouched');
  // An attack on the goblin
  const atk = op({ type: 'battle.action', actorId: 'pc', action: { name: 'Bow', kind: 'ranged' }, results: [{ targetId: 'gob', attack: { rolls: [12], value: 12, bonus: 5, total: 17 }, dmgRoll: 4 }] }, 'Pat');
  applyOp(s, atk);
  const msgs = playerMessages(atk, {}, s);
  assert.equal(msgs[0].op.fx, true);
  assert.equal(msgs[0].op.results[0].ac, undefined);
  assert.equal(msgs[0].op.results[0].hit, true);
  assert.equal(msgs[1].type, 'patch');
  assert.equal(msgs[1].tokens.gob.hp, undefined);
  assert.equal(msgs[1].tokens.gob.health, 'bloodied');
  assert.ok(!msgs[1].log[0].text.includes('AC'), 'log omits monster AC: ' + msgs[1].log[0].text);
  // DM edits a monster's HP: players get a stat-free token
  const edit = op({ type: 'battle.updateToken', id: 'gob', patch: { hp: 1 } });
  const before = inspectBefore(edit, s);
  applyOp(s, edit);
  const m = playerMessages(edit, before, s)[0].op;
  assert.equal(m.type, 'battle.setTokens');
  assert.equal(m.tokens.gob.hp, undefined);
  assert.equal(m.tokens.gob.health, 'critical');
  // Attacks on a PC still show AC to everyone
  const hitPc = op({ type: 'battle.action', actorId: 'gob', action: { name: 'Scimitar', kind: 'melee' }, results: [{ targetId: 'pc', attack: { rolls: [15], value: 15, bonus: 4, total: 19 }, dmgRoll: 3 }] });
  applyOp(s, hitPc);
  assert.ok(s.log.at(-1).text.includes('vs AC 15'));
  // fx copies change nothing when applied
  const before2 = JSON.stringify(s);
  applyOp(s, { ...msgs[0].op, id: 'fx1' });
  assert.equal(JSON.stringify(s), before2);
});

test('blocking obstacles stop movement; low ones are difficult terrain', () => {
  const map = coverMap({ '2,3': 'pillar', '2,4': 'crate' });
  const { dist } = reachable(map, [1, 3], 100, new Map());
  assert.equal(dist.get(cellKey(2, 3)), undefined);
  assert.equal(dist.get(cellKey(2, 4)), 10);
});

test('room answers hit / miss for a player roll without revealing AC', () => {
  const s = withParty();  // goblin AC 15
  const at = (value, total, cover) => checkAttack(s, { targetId: 'gob', cover, attack: { value, total } });
  assert.deepEqual(at(10, 15), { hit: true, crit: false });
  assert.deepEqual(at(10, 14), { hit: false, crit: false });
  assert.deepEqual(at(10, 16, 'half'), { hit: false, crit: false }, 'half cover: +2 AC');
  assert.deepEqual(at(20, 21), { hit: true, crit: true });
  assert.deepEqual(at(1, 40), { hit: false, crit: false });
});

test('paths on open ground run straight, not off at an angle', () => {
  const map = coverMap();
  const go = (from, to) => buildPath(reachable(map, from, 1000, new Map()), from, to);
  assert.deepEqual(go([1, 3], [6, 3]), [[1, 3], [2, 3], [3, 3], [4, 3], [5, 3], [6, 3]]);
  assert.deepEqual(go([2, 1], [2, 6]).map(p => p[0]), [2, 2, 2, 2, 2, 2]);
  assert.deepEqual(go([0, 0], [4, 4]), [[0, 0], [1, 1], [2, 2], [3, 3], [4, 4]]);
  // Shallow line: one diagonal somewhere, never drifting more than half a square
  const p = go([0, 0], [6, 2]);
  assert.equal(p.length, 7, 'still the cheapest route (30 ft)');
  for (const [c, r] of p) assert.ok(Math.abs(r - c / 3) <= 0.67, `(${c},${r}) hugs the line`);
  // Obstacles still force a detour
  const walled = coverMap({}, [[3, 2], [3, 3], [3, 4]]);
  const detour = buildPath(reachable(walled, [1, 3], 1000, new Map()), [1, 3], [5, 3]);
  assert.ok(detour.every(([c, r]) => !(c === 3 && r >= 2 && r <= 4)));
});

import { monsterArt, monsterArtUrl } from '../public/js/constants.js';

test('monster portraits match token names, with overrides', () => {
  assert.equal(monsterArtUrl({ name: 'Goblin' }), 'img/monsters/goblin.jpg');
  assert.equal(monsterArtUrl({ name: 'Goblin 3' }), 'img/monsters/goblin.jpg', 'numbered copies share art');
  assert.equal(monsterArtUrl({ name: 'Vampire Spawn 2' }), 'img/monsters/vampire-spawn.jpg');
  assert.equal(monsterArtUrl({ name: 'Owlbear' }), null);
  assert.equal(monsterArtUrl({ name: 'Strahd', art: 'vampire' }), 'img/monsters/vampire.jpg');
  assert.equal(monsterArtUrl({ name: 'Lich', art: 'none' }), null);
  assert.equal(monsterArtUrl({ name: 'Goblin', charId: 'c1' }), null, 'player characters never get monster art');
  assert.equal(monsterArt({ name: 'Skeleton Archer 2' }).scene, true);
  assert.equal(monsterArt({ name: 'Skeleton' }).scene, false);
});

test('hiding and revealing a monster updates what players receive', () => {
  const s = withParty();
  const send = patch => {
    const o = op({ type: 'battle.updateToken', id: 'gob', patch });
    const before = inspectBefore(o, s);
    applyOp(s, o);
    return playerMessages(o, before, s);
  };
  assert.equal(send({ hidden: true })[0].op.type, 'battle.removeToken', 'players lose the hidden token');
  assert.ok(!redactState(s).battle.tokens.gob);
  const reveal = send({ hidden: false })[0].op;
  assert.equal(reveal.type, 'battle.setTokens', 'players get the revealed token back');
  assert.equal(reveal.tokens.gob.redacted, true, 'still without its stat block');
});

test('players see "Something attacks …" when a hidden creature acts', () => {
  const s = withParty();
  applyOp(s, op({ type: 'battle.updateToken', id: 'gob', patch: { hidden: true } }));
  const o = op({ type: 'battle.action', actorId: 'gob', action: { name: 'Scimitar', kind: 'melee', dmgType: 'slashing' },
    results: [{ targetId: 'pc', hit: true, ac: 15, attack: { rolls: [14], value: 14, bonus: 4, total: 18 }, damage: 25 }] });
  applyOp(s, o);

  const dmLine = s.log.find(l => l.kind === 'attack');
  assert.match(dmLine.text, /^Goblin uses Scimitar: Aria/, 'the DM still sees who attacked');

  const patch = playerMessages(o, {}, s).find(m => m.type === 'patch');
  const texts = patch.log.map(l => l.text).join('\n');
  assert.match(texts, /^Something attacks Aria \(18 vs AC 15: hit\) — 25 slashing — DOWNED/m);
  assert.ok(!texts.includes('Goblin'), 'live update never names the hidden attacker');
  assert.ok(!JSON.stringify(redactState(s).log).includes('Goblin'), 'nor does a fresh sync');
  assert.ok(!JSON.stringify(patch.log).includes('playerText'));

  // Once revealed, new attacks name it again
  applyOp(s, op({ type: 'battle.updateToken', id: 'gob', patch: { hidden: false } }));
  const o2 = op({ type: 'battle.action', actorId: 'gob', action: { name: 'Scimitar', kind: 'melee' }, results: [{ targetId: 'pc', hit: false }] });
  applyOp(s, o2);
  assert.match(playerMessages(o2, {}, s).find(m => m.type === 'patch').log[0].text, /^Goblin uses Scimitar/);
});

test('a hidden creature acting only on hidden creatures leaves no trace for players', () => {
  const s = withParty();
  applyOp(s, op({ type: 'battle.addToken', token: { id: 'sham', name: 'Goblin Shaman', col: 5, row: 5, hp: 9, maxHp: 9, conditions: [], hidden: true } }));
  applyOp(s, op({ type: 'battle.updateToken', id: 'gob', patch: { hidden: true, hp: 2 } }));
  const o = op({ type: 'battle.action', actorId: 'sham', action: { name: 'Cure Wounds', kind: 'heal' }, results: [{ targetId: 'gob', heal: 5 }] });
  applyOp(s, o);
  assert.ok(s.log.at(-1).text.startsWith('Goblin Shaman heals with Cure Wounds'));
  assert.deepEqual(playerMessages(o, {}, s).find(m => m.type === 'patch').log, []);
  assert.ok(!JSON.stringify(redactState(s).log).includes('Shaman'));
});

import { areaOf, aimedFromSelf, creaturesInArea } from '../public/js/core/aoe.js';
import { computeVision, lightSources, canSee } from '../public/js/core/vision.js';
import { addDice, upcastAction, damageText, npcToken } from '../public/js/core/actions.js';

test('cone, line and cube areas follow the 5e grid rules', () => {
  const caster = { col: 2, row: 5, size: 1 };
  const cone = areaOf({ radius: 15, shape: 'cone' }, caster, [8, 5]);
  assert.ok(cone.test(3, 5) && cone.test(5, 4) && cone.test(5, 6), 'widens with distance');
  assert.ok(!cone.test(3, 4), 'not wider than it is long');
  assert.ok(!cone.test(6, 5), 'stops at 15 ft');
  assert.ok(!cone.test(2, 5) && !cone.test(1, 5), "not the caster's own space or behind it");

  const line = areaOf({ radius: 30, shape: 'line' }, caster, [9, 5]);
  assert.deepEqual([3, 4, 5, 6, 7, 8, 9].map(c => line.test(c, 5)), [true, true, true, true, true, true, false]);
  assert.ok(!line.test(4, 4), '5 ft wide');

  const cube = areaOf({ radius: 15, shape: 'cube', range: 15 }, caster, [8, 5]);
  const cells = [];
  for (let r = 0; r < 11; r++) for (let c = 0; c < 12; c++) if (cube.test(c, r)) cells.push(`${c},${r}`);
  assert.deepEqual(cells, ['3,4', '4,4', '5,4', '3,5', '4,5', '5,5', '3,6', '4,6', '5,6'], 'flush against the caster');

  assert.equal(aimedFromSelf({ shape: 'cone' }), true);
  assert.equal(aimedFromSelf({ shape: 'cube', range: 60, radius: 10 }), false);
  const big = { id: 'ogre', col: 4, row: 6, size: 2 };
  assert.deepEqual(creaturesInArea(cone, [big, { id: 'far', col: 10, row: 5 }]).map(t => t.id), ['ogre'], 'any cell of a large creature counts');
  assert.ok(areaOf({ radius: 20 }, caster, [5, 5]).test(5, 9) && !areaOf({ radius: 20 }, caster, [5, 5]).test(5, 10), 'circles unchanged');
});

test('line of sight and lighting', () => {
  const map = { width: 12, height: 7, cells: makeCells(12, 7), vision: { mode: 'los' } };
  for (let r = 0; r < 7; r++) map.cells[r][6].elevation = 4;   // a wall down column 6…
  map.cells[3][6] = { terrain: 'stone', elevation: 0, feature: 'door' };   // …with a closed door in a gap
  const at = (vis, c, r) => vis[r * 12 + c];
  let vis = computeVision(map, [{ x: 2.5, y: 3.5 }], []);
  assert.equal(at(vis, 6, 2), 2, 'you can see the wall itself');
  assert.equal(at(vis, 8, 3), 0, 'but not past a closed door');
  map.cells[3][6].feature = 'doorOpen';
  vis = computeVision(map, [{ x: 2.5, y: 3.5 }], []);
  assert.equal(at(vis, 8, 3), 2, 'an open door lets sight through');
  assert.equal(at(vis, 8, 0), 0, 'only through the gap');

  map.vision = { mode: 'light', ambient: 'dark' };
  map.cells[3][10].feature = 'torch';
  const lights = lightSources(map, []);
  vis = computeVision(map, [{ x: 2.5, y: 3.5 }], lights);
  assert.equal(at(vis, 9, 3), 2, 'torchlight is bright within 20 ft');
  assert.equal(at(vis, 3, 3), 1, 'dim light spills 40 ft through the open door');
  assert.equal(at(vis, 1, 1), 0, 'darkness hides even nearby cells');
  vis = computeVision(map, [{ x: 2.5, y: 3.5, darkvision: 60 }], lights);
  assert.equal(at(vis, 1, 1), 1, 'darkvision sees darkness as dim');
  assert.equal(at(vis, 3, 3), 2, '…and dim light as bright');
  map.cells[3][3].feature = 'darkness';
  vis = computeVision(map, [{ x: 2.5, y: 3.5, darkvision: 60 }], lights);
  assert.equal(at(vis, 3, 3), 0, 'but not magical darkness');
  assert.equal(at(vis, 9, 3), 0, 'which also blocks sight past it');
  assert.equal(canSee(map, 2.5, 3.5, 2, 3), true);

  map.vision = { mode: 'off' };
  assert.ok(computeVision(map, [], []).every(v => v === 2), 'off: everything visible');
  map.vision = { mode: 'los' };
  assert.ok(computeVision(map, [], []).every(v => v === 0), 'no one on the map sees nothing');
});

test('upcasting adds dice and targets per slot level', () => {
  assert.equal(addDice('8d6', '1d6', 2), '10d6');
  assert.equal(addDice('3d8+3', '1d8', 1), '4d8+3');
  assert.equal(addDice('1d4+1', '1d6', 1), '1d4+1+1d6');
  const fb = parseActionLine('Fireball | save:dex | 15 | 8d6 fire | 150 | 20 | slot:3, up:1d6');
  const at5 = upcastAction(fb, 5);
  assert.equal(at5.damage, '10d6'); assert.equal(at5.slot, 5); assert.equal(at5.name, 'Fireball (5th)');
  assert.equal(upcastAction(fb, 3), fb, 'base level is unchanged');
  const mm = parseActionLine('Magic Missile | auto | 0 | 1d4+1 force | 120 | | slot:1, targets:3, up:target');
  assert.equal(upcastAction(mm, 3).targets, 5);
  const line = parseActionLine('Breath | save:dex | 13 | 6d6 fire | 30 | 15 cone | conc');
  assert.equal(line.shape, 'cone'); assert.equal(line.conc, true);
  assert.equal(actionToLine(line), 'Breath | save:dex | 13 | 6d6 fire | 30 | 15 cone | conc');

  // The reducer spends the chosen slot
  const s = withParty();
  applyOp(s, op({ type: 'battle.action', actorId: 'pc', action: { name: 'Burning Hands (2nd)', kind: 'save', slot: 2 }, results: [] }));
  assert.equal(s.party.chars.c1.slots[0].used, 0, 'no 2nd-level slot to spend on this sheet');
  s.party.chars.c1.slots.push({ level: 2, max: 1, used: 0 });
  applyOp(s, op({ type: 'battle.action', actorId: 'pc', action: { name: 'Burning Hands (2nd)', kind: 'save', slot: 2 }, results: [] }));
  assert.equal(s.party.chars.c1.slots[1].used, 1);
});

test('concentration: casting, damage checks, saves and dropping', () => {
  const s = withParty();
  const cast = name => applyOp(s, op({ type: 'battle.action', actorId: 'pc', action: { name, kind: 'save', conc: name }, results: [] }, 'Pat'));
  cast('Hold Person');
  const aria = s.party.chars.c1;
  aria.hp = aria.maxHp = 60;
  assert.ok(aria.conditions.includes('concentrating'));
  assert.equal(aria.concentration, 'Hold Person');

  cast('Moonbeam');
  assert.equal(aria.concentration, 'Moonbeam');
  assert.ok(s.log.some(l => l.text === 'Aria stops concentrating on Hold Person.'), 'a new concentration spell ends the old one');

  applyOp(s, op({ type: 'battle.action', actorId: 'gob', action: { name: 'Scimitar', kind: 'melee' }, results: [{ targetId: 'pc', hit: true, damage: 4 }] }));
  applyOp(s, op({ type: 'party.hp', id: 'c1', mode: 'damage', amount: 24 }));
  assert.ok(aria.hp > 0);
  assert.deepEqual(aria.concChecks, [10, 12], 'DC is 10 or half the damage, one check per hit');
  assert.ok(s.log.some(l => l.kind === 'conc' && l.text.includes('DC 12 Constitution save to keep concentrating on Moonbeam')));

  const check = (d20, bonus = 2) => op({ type: 'battle.concentration', tokenId: 'pc', d20, bonus }, 'Pat');
  assert.equal(canApply(check(10), PLAYER, s), true);
  assert.notEqual(canApply(check(10), { name: 'Eve', role: 'player' }, s), true);
  applyOp(s, check(9));
  assert.deepEqual(aria.concChecks, [12], '11 beats DC 10');
  applyOp(s, check(5));
  assert.ok(!aria.conditions.includes('concentrating'), '7 fails DC 12');
  assert.equal(aria.concentration, null);
  assert.ok(s.stats.dice.Pat.d20s >= 2, 'concentration saves count toward dice stats');

  cast('Bless');
  applyOp(s, op({ type: 'battle.concentration', charId: 'c1', drop: true }, 'Pat'));
  assert.ok(!aria.conditions.includes('concentrating'));

  cast('Bless');
  applyOp(s, op({ type: 'party.hp', id: 'c1', mode: 'damage', amount: 999 }));
  assert.ok(!aria.conditions.includes('concentrating'), 'dropping to 0 HP ends concentration');
  assert.ok(s.log.some(l => l.text === 'Aria loses concentration on Bless.'));
});

test('a hidden caster keeps its concentration out of the players\' log', () => {
  const s = withParty();
  applyOp(s, op({ type: 'battle.updateToken', id: 'gob', patch: { hidden: true } }));
  applyOp(s, op({ type: 'battle.action', actorId: 'gob', action: { name: 'Hex', kind: 'auto', conc: 'Hex' }, results: [] }));
  applyOp(s, op({ type: 'battle.action', actorId: 'gob', action: { name: 'Web', kind: 'auto', conc: 'Web' }, results: [] }));
  applyOp(s, op({ type: 'battle.concentration', tokenId: 'gob', drop: true }));
  assert.ok(s.log.some(l => l.text.includes('Goblin stops concentrating')));
  assert.ok(!JSON.stringify(redactState(s).log).includes('Goblin'));
});

test('DM sets vision per map; it survives a resize and is saved with the map', () => {
  const s = initialState();
  const set = op({ type: 'battle.setVision', vision: { mode: 'light', ambient: 'dim' } });
  assert.notEqual(canApply(set, PLAYER, s), true);
  applyOp(s, set);
  applyOp(s, op({ type: 'battle.setMap', map: { width: 30, height: 20, cells: [] } }));
  assert.deepEqual(s.map.vision, { mode: 'light', ambient: 'dim' });
  applyOp(s, op({ type: 'battle.saveMap', name: 'Crypt' }));
  applyOp(s, op({ type: 'battle.setVision', vision: { mode: 'off' } }));
  applyOp(s, op({ type: 'battle.loadMap', name: 'Crypt' }));
  assert.equal(s.map.vision.mode, 'light');
});

test('cond: flags apply conditions on a failed save or a hit', () => {
  const s = withParty();
  const blind = parseActionLine('Blindness/Deafness | save:con | 13 | | 30 | | slot:2, up:target, cond:blinded');
  assert.deepEqual(blind.conds, ['blinded']);
  assert.equal(actionToLine(blind), 'Blindness/Deafness | save:con | 13 | | 30 | | slot:2, up:target, cond:blinded');
  const fire = parseActionLine('Faerie Fire | save:dex | 13 | | 60 | 20 cube | slot:1, conc, cond:outlined');
  assert.equal(fire.shape, 'cube'); assert.equal(fire.conc, true); assert.deepEqual(fire.conds, ['outlined']);

  const cast = (action, results) => applyOp(s, op({ type: 'battle.action', actorId: 'pc', action, results }, 'Pat'));
  const opOf = a => ({ name: a.name, kind: a.kind, conds: a.conds });
  // Goblin has no CON save bonus: 5 fails DC 13, 15 saves
  cast(opOf(blind), [{ targetId: 'gob', save: { ability: 'con', dc: 13, d20: 15 } }]);
  assert.ok(!s.battle.tokens.gob.conditions.includes('blinded'), 'a successful save avoids it');
  cast(opOf(blind), [{ targetId: 'gob', save: { ability: 'con', dc: 13, d20: 5 } }]);
  assert.ok(s.battle.tokens.gob.conditions.includes('blinded'));
  assert.match(s.log.at(-1).text, /Goblin \(CON save 5 vs DC 13: failed\) — blinded/);

  // Attacks apply it on a hit only, alongside damage
  const trip = parseActionLine('Trip Attack | melee | 5 | 1d8+3 slashing | 5 | | cond:prone');
  cast(opOf(trip), [{ targetId: 'gob', ac: 15, attack: { rolls: [3], value: 3, bonus: 5, total: 8 }, dmgRoll: 6 }]);
  assert.ok(!s.battle.tokens.gob.conditions.includes('prone'), 'a miss does nothing');
  cast(opOf(trip), [{ targetId: 'gob', ac: 15, attack: { rolls: [14], value: 14, bonus: 5, total: 19 }, dmgRoll: 2 }]);
  assert.ok(s.battle.tokens.gob.conditions.includes('prone'));

  // A hidden target's condition stays out of players' log like its name
  applyOp(s, op({ type: 'battle.updateToken', id: 'gob', patch: { hidden: true } }));
  cast(opOf(fire), [{ targetId: 'gob', save: { ability: 'dex', dc: 13, d20: 2 } }]);
  assert.ok(s.battle.tokens.gob.conditions.includes('outlined'));
  assert.ok(!JSON.stringify(redactState(s).log).includes('outlined'));
});

import { hexLine } from '../public/js/core/hexmath.js';
import { linkPatches, unlinkPatches, travelRoute, travelDays, pathLinks } from '../public/js/core/hexPaths.js';

test('hex paths: laying, removing, and 25% faster travel along them', () => {
  for (const o of ['flat', 'pointy']) {
    const line = hexLine([1, 1], [7, 4], o);
    assert.equal(line.length, hexDistance([1, 1], [7, 4], o) + 1);
    for (let i = 1; i < line.length; i++) assert.equal(hexDistance(line[i - 1], line[i], o), 1, 'a line has no gaps');
  }

  const s = initialState();
  const hex = s.hex;   // 18 × 12, flat, 6 mi per hex
  hex.hexes['3,0'] = { terrain: 'forest', icon: 'inn' };
  const paint = patches => applyOp(s, op({ type: 'hex.paint', hexes: patches }));

  // A road along row 0 from col 0 to col 10
  paint(linkPatches(hex, hexLine([0, 0], [10, 0], 'flat')));
  assert.deepEqual(hex.hexes['3,0'], { terrain: 'forest', icon: 'inn', path: ['2,0', '4,0'] }, 'terrain and icons are kept');
  assert.deepEqual(pathLinks(hex, '0,0'), ['1,0']);
  paint(linkPatches(hex, hexLine([5, 0], [5, 3], 'flat')));
  assert.equal(pathLinks(hex, '5,0').length, 3, 'a junction');

  // Off-road, row 6: straight across, 10 steps. Row 1 hops onto the road.
  const wild = travelRoute(hex, [0, 6], [10, 6]);
  assert.deepEqual([wild.steps, wild.roadSteps, wild.cost], [10, 0, 10]);
  const road = travelRoute(hex, [0, 0], [10, 0]);
  assert.deepEqual([road.steps, road.roadSteps, road.cost], [10, 10, 8], 'path steps cost 0.8');
  assert.equal(travelDays(hex, road), 2, '60 mi at 1.25 × 24 mi/day');
  assert.equal(travelDays(hex, wild), 2.5);
  const near = travelRoute(hex, [0, 1], [10, 1]);
  assert.ok(near.roadSteps > 0 && near.cost < 10, 'routes onto a nearby road when that is quicker');

  // The travel log says how much was by road
  applyOp(s, op({ type: 'hex.moveParty', to: [0, 0], dist: 0 }));
  applyOp(s, op({ type: 'hex.moveParty', to: [10, 0], dist: road.steps, road: road.roadSteps }));
  assert.match(s.adventure.at(-1).text, /travels 10 hexes \(60 mi\) to the wilds, all of them along the road\./);

  // Tearing up a hex removes both halves of each link
  paint(unlinkPatches(hex, '5,0'));
  assert.equal(hex.hexes['5,0']?.path, undefined);
  assert.deepEqual(hex.hexes['4,0'].path, ['3,0']);
  assert.deepEqual(hex.hexes['5,1'].path, ['5,2'], 'the rest of that branch stays');
  paint(unlinkPatches(hex, '1,0'));
  assert.equal(hex.hexes['0,0'].path, undefined, 'a road end left with no links drops its path');

  // Players never get paths in fogged hexes
  hex.fog = true;
  hex.hexes['3,0'].revealed = true;
  const seen = redactState(s).hex.hexes;
  assert.deepEqual(seen['3,0'].path, ['2,0', '4,0']);
  assert.equal(seen['2,0'], undefined);
});

import { MONSTER_TOKENS } from '../public/js/constants.js';

test('Jackal template (MM / SRD stat block)', () => {
  const j = MONSTER_TOKENS.find(m => m.type === 'jackal');
  assert.deepEqual([j.label, j.hp, j.ac, j.speed, j.initBonus, j.saves.dex], ['Jackal', 3, 12, 40, 2, 2]);
  const [bite] = parseActionText(j.actions);
  assert.deepEqual([bite.name, bite.kind, bite.bonus, bite.damage, bite.dmgType, bite.range], ['Bite', 'melee', 1, '1d4-1', 'piercing', 5]);
  assert.equal(new Set(MONSTER_TOKENS.map(m => m.type)).size, MONSTER_TOKENS.length, 'template types are unique');
});

import { PRESET_MAPS, presetMapOp } from '../public/js/maps/presets.js';

test("built-in map: Owlbears' Lair is a playable cave", () => {
  const preset = PRESET_MAPS.find(p => p.name === "Owlbears' Lair");
  const { map, tokens } = preset.build();
  assert.ok(map.cells.every(row => row.length === map.width) && map.cells.length === map.height);
  const cells = map.cells.flat();
  assert.ok(cells.some(c => c.terrain === 'lava'), 'a lava pool');
  assert.ok(new Set(cells.filter(c => c.elevation < 4).map(c => c.elevation)).size >= 3, 'varying height');

  const owlbears = tokens.filter(t => t.name.startsWith('Owlbear'));
  assert.equal(owlbears.length, 2);
  const taken = new Set();
  for (const t of owlbears) {
    assert.deepEqual([t.size, t.hp, t.ac, t.speed], [2, 59, 13, 40]);
    for (let dr = 0; dr < 2; dr++) for (let dc = 0; dc < 2; dc++) {
      const k = `${t.col + dc},${t.row + dr}`;
      const cell = map.cells[t.row + dr][t.col + dc];
      assert.ok(cell.elevation < 4 && !['boulder', 'pillar'].includes(cell.feature) && cell.terrain !== 'lava', `${t.name} stands on open floor`);
      assert.ok(!taken.has(k), 'owlbears do not overlap');
      taken.add(k);
    }
  }

  // The party can walk from the entrance to each owlbear
  for (const [c, r] of preset.start) assert.equal(map.cells[r][c].elevation, 0);
  const { dist } = reachable(map, preset.start[0], 9999, new Map(), 1);
  for (const t of owlbears) {
    const near = [[t.col - 1, t.row], [t.col + 2, t.row], [t.col, t.row - 1], [t.col, t.row + 2], [t.col - 1, t.row + 1], [t.col + 2, t.row + 1]];
    assert.ok(near.some(([c, r]) => dist.has(cellKey(c, r))), `${t.name} is reachable`);
  }

  // Loading moves PCs to the entrance and replaces the old monsters
  const s = withParty();
  const load = presetMapOp(preset, s.battle.tokens);
  applyOp(s, op(load));
  assert.equal(s.map.width, map.width);
  assert.deepEqual([s.battle.tokens.pc.col, s.battle.tokens.pc.row], preset.start[0]);
  assert.ok(!s.battle.tokens.gob, 'old monsters are gone');
  assert.equal(Object.values(s.battle.tokens).filter(t => t.name?.startsWith('Owlbear')).length, 2);
});

test('Extra Attack: a level 5 paladin attacks twice before the action is spent', () => {
  const s = initialState();
  applyOp(s, op({ type: 'party.upsertChar', char: { id: 'p', name: 'Galen', player: 'Pat', hp: 44, maxHp: 44, ac: 18, level: 5, classes: [{ name: 'Paladin', level: 5 }], conditions: [] } }));
  applyOp(s, op({ type: 'battle.addToken', token: { id: 'pal', charId: 'p', col: 1, row: 1 } }));
  applyOp(s, op({ type: 'battle.addToken', token: { id: 'gob', name: 'Goblin', col: 2, row: 1, hp: 30, maxHp: 30, ac: 5, conditions: [] } }));
  applyOp(s, op({ type: 'battle.combatStart', encId: 'e1', order: [{ id: 'pal', init: 15 }, { id: 'gob', init: 3 }] }));
  assert.equal(tokenView(s, s.battle.tokens.pal).attacksPerAction, 2);
  const swing = () => applyOp(s, op({ type: 'battle.action', actorId: 'pal', action: { name: 'Longsword', kind: 'melee', cost: 'action' },
    results: [{ targetId: 'gob', attack: { rolls: [10], value: 10, total: 15 }, dmgRoll: 1 }] }, 'Pat'));
  swing();
  assert.equal(s.battle.combat.turnState.pal.attacks, 1);
  assert.ok(!s.battle.combat.turnState.pal.action, 'one attack left');
  swing();
  assert.ok(s.battle.combat.turnState.pal.action, 'second attack spends the action');

  // A spell is a whole action; level 4 paladins and monsters default to one attack
  applyOp(s, op({ type: 'battle.updateToken', id: 'gob', patch: { attacksPerAction: 3 } }));
  assert.equal(tokenView(s, s.battle.tokens.gob).attacksPerAction, 3);
  assert.equal(redactSection('battle', s.battle, s).tokens.gob.attacksPerAction, undefined, 'multiattack stays secret');
  s.party.chars.p.classes = [{ name: 'Paladin', level: 4 }];
  assert.equal(tokenView(s, s.battle.tokens.pal).attacksPerAction, 1);
  s.party.chars.p.classes = [{ name: 'Fighter', level: 11 }];
  assert.equal(tokenView(s, s.battle.tokens.pal).attacksPerAction, 3);
});

test('Lay on Hands heals from a 5 × level pool that a long rest refills', () => {
  const s = initialState();
  applyOp(s, op({ type: 'party.upsertChar', char: { id: 'p', name: 'Galen', player: 'Pat', hp: 30, maxHp: 30, level: 3, classes: [{ name: 'Paladin', level: 3 }], conditions: [] } }));
  applyOp(s, op({ type: 'party.upsertChar', char: { id: 'r', name: 'Aria', player: 'Pat', hp: 2, maxHp: 40, level: 3, classes: [{ name: 'Rogue', level: 3 }], conditions: [] } }));
  applyOp(s, op({ type: 'battle.addToken', token: { id: 'pal', charId: 'p', col: 1, row: 1 } }));
  applyOp(s, op({ type: 'battle.addToken', token: { id: 'rog', charId: 'r', col: 2, row: 1 } }));
  const loh = n => applyOp(s, op({ type: 'battle.action', actorId: 'pal', action: { name: 'Lay on Hands', kind: 'heal', loh: true }, results: [{ targetId: 'rog', heal: n }] }, 'Pat'));
  loh(10);
  assert.equal(s.party.chars.r.hp, 12);
  assert.deepEqual(s.party.chars.p.layOnHands, { max: 15, used: 10 });
  loh(9);
  assert.equal(s.party.chars.r.hp, 17, 'only the 5 left in the pool heal');
  assert.equal(s.party.chars.p.layOnHands.used, 15);
  applyOp(s, op({ type: 'party.rest', id: 'all', kind: 'long' }));
  assert.equal(s.party.chars.p.layOnHands.used, 0);
  const line = parseActionLine('Lay on Hands | heal | 0 | | 5 | | loh, bonus');
  assert.equal(line.loh, true); assert.equal(line.cost, 'bonus');
  assert.equal(actionToLine(line), 'Lay on Hands | heal | 0 | healing | 5 | | bonus, loh');
});

test('rests: hit dice heal on a short rest, a long rest restores HP and half the dice and ends concentration', () => {
  const s = withParty();
  const aria = s.party.chars.c1;
  aria.abilities = { con: 14 };
  aria.hp = 5;
  applyOp(s, op({ type: 'party.rest', id: 'c1', kind: 'short', hitDice: { c1: [{ die: 8, value: 6 }, { die: 8, value: 1 }] } }, 'Pat'));
  assert.equal(aria.hp, 5 + (6 + 2) + (1 + 2), 'each die + CON mod');
  assert.deepEqual(aria.hitDice, [{ die: 8, max: 3, used: 2 }]);
  assert.ok(s.log.at(-1).text.includes('+11 HP'), s.log.at(-1).text);
  applyOp(s, op({ type: 'party.rest', id: 'c1', kind: 'short', hitDice: { c1: [{ die: 8, value: 8 }, { die: 8, value: 8 }] } }, 'Pat'));
  assert.equal(aria.hitDice[0].used, 3, 'cannot spend dice that are gone');
  assert.equal(aria.hp, 20);

  // Concentration on both a PC and a monster ends with a party long rest
  applyOp(s, op({ type: 'battle.action', actorId: 'pc', action: { name: 'Bless', kind: 'auto', conc: 'Bless' }, results: [] }, 'Pat'));
  applyOp(s, op({ type: 'battle.action', actorId: 'gob', action: { name: 'Hex', kind: 'auto', conc: 'Hex' }, results: [] }));
  aria.hp = 3;
  applyOp(s, op({ type: 'party.rest', id: 'all', kind: 'long' }));
  assert.equal(aria.hp, 20);
  assert.equal(aria.hitDice[0].used, 2, 'half of 3 dice (1) comes back');
  assert.ok(!aria.conditions.includes('concentrating'));
  assert.equal(aria.concentration, null);
  assert.ok(!s.battle.tokens.gob.conditions.includes('concentrating'));
  assert.equal(s.battle.tokens.gob.concentration, null);
});

test('hexcrawl travel vote: the party moves only when every player agrees', () => {
  const s = initialState();
  const char = (id, player) => applyOp(s, op({ type: 'party.upsertChar', char: { id, name: id, player, hp: 10, maxHp: 10, conditions: [] } }));
  char('a', 'Pat'); char('b', 'Sam'); char('c', 'Sam');
  applyOp(s, op({ type: 'hex.moveParty', to: [1, 1] }));
  s.hex.hexes['4,1'] = { terrain: 'forest', label: 'Old Wood', dmNote: 'wolves' };
  const SAM = { name: 'Sam', role: 'player' };

  assert.equal(canApply(op({ type: 'hex.vote', to: [4, 1] }, 'Kim'), { name: 'Kim', role: 'player' }, s), 'Only players with a character in the party can vote');
  const propose = op({ type: 'hex.vote', to: [4, 1] }, 'Pat');
  assert.equal(canApply(propose, PLAYER, s), true);
  const before = inspectBefore(propose, s);
  applyOp(s, propose);
  assert.deepEqual(s.hex.party, [1, 1], 'Sam has not agreed yet');
  assert.deepEqual(s.hex.vote.votes, { Pat: true });
  const msgs = playerMessages(propose, before, s);
  assert.deepEqual(msgs.map(m => m.key), ['hex']);
  assert.equal(JSON.stringify(msgs).includes('wolves'), false);

  assert.notEqual(canApply(op({ type: 'hex.vote', voteId: s.hex.vote.id, cancel: true }, 'Sam'), SAM, s), true, 'only the proposer withdraws');
  applyOp(s, op({ type: 'hex.vote', voteId: s.hex.vote.id, agree: false }, 'Sam'));
  assert.deepEqual(s.hex.party, [1, 1]);
  applyOp(s, op({ type: 'hex.vote', voteId: 'stale', agree: true }, 'Sam'));
  assert.deepEqual(s.hex.party, [1, 1], 'votes on an old proposal are ignored');

  const agree = op({ type: 'hex.vote', voteId: s.hex.vote.id, agree: true }, 'Sam');
  const b2 = inspectBefore(agree, s);
  applyOp(s, agree);
  assert.deepEqual(s.hex.party, [4, 1]);
  assert.equal(s.hex.vote, null);
  assert.equal(s.stats.party.hexes, 3, 'the room works out the route');
  assert.ok(s.adventure.at(-1).text.includes('3 hexes') && s.adventure.at(-1).text.includes('Old Wood'), s.adventure.at(-1).text);
  assert.deepEqual(playerMessages(agree, b2, s).map(m => m.key), ['hex', 'adventure', 'stats']);

  // A DM move clears any open vote; the DM can call one off too
  applyOp(s, op({ type: 'hex.vote', to: [2, 2] }, 'Pat'));
  applyOp(s, op({ type: 'hex.moveParty', to: [0, 0] }));
  assert.equal(s.hex.vote, null);
  applyOp(s, op({ type: 'hex.vote', to: [2, 2] }, 'Pat'));
  applyOp(s, op({ type: 'hex.vote', voteId: s.hex.vote.id, cancel: true }));
  assert.equal(s.hex.vote, null);
});

test('Wyvern template (SRD stat block) and portraits', async () => {
  const { monsterArt } = await import('../public/js/constants.js');
  const w = MONSTER_TOKENS.find(m => m.type === 'wyvern');
  assert.deepEqual([w.label, w.hp, w.ac, w.size, w.darkvision, w.attacksPerAction, w.saves.con], ['Wyvern', 110, 13, 2, 60, 2, 3]);
  const [bite, stinger, claws, venom] = parseActionText(w.actions);
  assert.deepEqual([bite.bonus, bite.damage, bite.range], [7, '2d6+4', 10]);
  assert.deepEqual([stinger.range, claws.damage, claws.dmgType], [10, '2d8+4', 'slashing']);
  assert.deepEqual([venom.kind, venom.save, venom.dc, venom.damage, venom.dmgType, venom.half, venom.cost], ['save', 'con', 15, '7d6', 'poison', true, 'bonus']);
  assert.equal(monsterArt({ name: 'Wyvern 2' }).url, 'img/monsters/wyvern.jpg');
});

test('Basilisk template (SRD stat block)', async () => {
  const { monsterArt } = await import('../public/js/constants.js');
  const b = MONSTER_TOKENS.find(m => m.type === 'basilisk');
  assert.deepEqual([b.label, b.hp, b.ac, b.speed, b.size, b.darkvision, b.initBonus], ['Basilisk', 52, 15, 20, 1, 60, -1]);
  const [bite, gaze] = parseActionText(b.actions);
  assert.deepEqual([bite.kind, bite.bonus, bite.damage, bite.range], ['melee', 5, '4d6+3', 5]);
  assert.deepEqual([gaze.kind, gaze.save, gaze.dc, gaze.damage, gaze.range, gaze.cost, gaze.conds], ['save', 'con', 12, '', 30, 'bonus', ['restrained']]);
  assert.equal(monsterArt({ name: 'Basilisk 2' }).url, 'img/monsters/basilisk.jpg');
});

test('Sandworm template (homebrew stat block)', async () => {
  const { monsterArt } = await import('../public/js/constants.js');
  const w = MONSTER_TOKENS.find(m => m.type === 'sandworm');
  assert.deepEqual([w.label, w.hp, w.ac, w.speed, w.size, w.initBonus, w.attacksPerAction, w.saves.str, w.saves.con], ['Sandworm', 149, 18, 40, 3, 2, 2, 9, 9]);
  const [bite, slam, knock] = parseActionText(w.actions);
  assert.deepEqual([bite.bonus, bite.damage, bite.dmgType, bite.range], [9, '2d10+5', 'piercing', 15]);
  assert.deepEqual([slam.bonus, slam.damage, slam.dmgType, slam.range], [9, '3d8+5', 'bludgeoning', 30]);
  assert.deepEqual([knock.save, knock.dc, knock.cost, knock.half, knock.conds], ['str', 15, 'bonus', false, ['prone']]);
  assert.equal(monsterArt({ name: 'Sandworm 2' }).url, 'img/monsters/sandworm.jpg');
});

test('Young Basilisk template (OotA stat block) shares the Basilisk portrait', async () => {
  const { monsterArt } = await import('../public/js/constants.js');
  const y = MONSTER_TOKENS.find(m => m.type === 'young-basilisk');
  assert.deepEqual([y.label, y.hp, y.ac, y.speed, y.size, y.darkvision, y.initBonus, y.saves.con], ['Young Basilisk', 22, 13, 15, 1, 60, -1, 2]);
  const [bite, gaze] = parseActionText(y.actions);
  assert.deepEqual([bite.bonus, bite.damage, bite.range], [3, '2d4+1', 5]);
  assert.deepEqual([gaze.save, gaze.dc, gaze.range, gaze.cost, gaze.conds], ['con', 12, 15, 'bonus', ['restrained']]);
  assert.equal(monsterArt({ name: 'Young Basilisk 2', art: y.art }).url, 'img/monsters/basilisk.jpg');
});

test('Skeleton Archer template (Monstershuffler stat block) uses its portrait', async () => {
  const { monsterArt } = await import('../public/js/constants.js');
  const a = MONSTER_TOKENS.find(m => m.type === 'skeleton-archer');
  assert.deepEqual([a.label, a.hp, a.ac, a.speed, a.darkvision, a.initBonus, a.attacksPerAction, a.saves.dex], ['Skeleton Archer', 19, 15, 30, 60, 3, 2, 3]);
  const [bow, sword] = parseActionText(a.actions);
  assert.deepEqual([bow.kind, bow.bonus, bow.damage, bow.dmgType, bow.range], ['ranged', 5, '1d8+3', 'piercing', 150]);
  assert.deepEqual([sword.kind, sword.bonus, sword.damage, sword.range], ['melee', 5, '1d6+3', 5]);
  assert.deepEqual(monsterArt({ name: 'Skeleton Archer 3' }), { url: 'img/monsters/skeleton-archer.jpg', scene: true });
});

test('Bugbear, Spectator and Hellhound templates (2014 MM stat blocks)', () => {
  const get = type => MONSTER_TOKENS.find(m => m.type === type);
  const [star, jav] = parseActionText(get('bugbear').actions);
  assert.deepEqual([star.name, star.kind, star.bonus, star.damage, star.dmgType], ['Morningstar', 'melee', 4, '2d8+2', 'piercing']);
  assert.deepEqual([jav.kind, jav.damage, jav.range], ['ranged', '1d6+2', 30]);
  const [bite, confusion, paralyzing, fear, wounding] = parseActionText(get('spectator').actions);
  assert.deepEqual([bite.damage, bite.dmgType], ['1d6-1', 'piercing']);
  for (const r of [confusion, paralyzing, fear, wounding]) assert.deepEqual([r.kind, r.dc, r.range], ['save', 13, 90]);
  assert.deepEqual([paralyzing.conds, fear.conds], [['paralyzed'], ['frightened']]);
  assert.deepEqual([wounding.damage, wounding.dmgType, wounding.half], ['3d10', 'necrotic', true]);
  const [hbite, breath] = parseActionText(get('hellhound').actions);
  assert.deepEqual(hbite.dmgParts, [{ damage: '1d8+3', type: 'piercing' }, { damage: '2d6', type: 'fire' }]);
  assert.deepEqual([breath.kind, breath.save, breath.dc, breath.damage, breath.dmgType, breath.radius, breath.shape, breath.half],
    ['save', 'dex', 12, '6d6', 'fire', 15, 'cone', true]);
});

test('Zombie, Death Dog, hags, vampires and Lich templates (2014 MM stat blocks)', () => {
  // type: [hp, ac, speed, darkvision, initiative, attacks, [saves]]
  const expect = {
    'zombie': [22, 8, 20, 60, -2, 1, [1, -2, 3, -4, 0, -3]],
    'death-dog': [39, 12, 40, 120, 2, 2, [2, 2, 2, -4, 1, -2]],
    'green-hag': [82, 17, 30, 60, 1, 1, [4, 1, 3, 1, 2, 2]],
    'night-hag': [112, 17, 30, 120, 2, 1, [4, 2, 3, 3, 2, 3]],
    'vampire-spawn': [82, 15, 30, 60, 3, 2, [3, 6, 3, 0, 3, 1]],
    'vampire': [144, 16, 30, 120, 4, 2, [4, 9, 4, 3, 7, 9]],
    'lich': [135, 17, 30, 120, 3, 1, [0, 3, 10, 12, 9, 3]],
  };
  for (const [type, want] of Object.entries(expect)) {
    const m = MONSTER_TOKENS.find(x => x.type === type);
    assert.deepEqual([m.hp, m.ac, m.speed, m.darkvision, m.initBonus, m.attacksPerAction || 1, ['str', 'dex', 'con', 'int', 'wis', 'cha'].map(k => m.saves[k])], want, type);
    assert.equal(monsterArtUrl({ name: `${m.label} 2` }), `img/monsters/${type}.jpg`);
    // Every line survives the token editor
    for (const line of m.actions.split('\n')) assert.equal(actionToLine(parseActionLine(line)), line);
  }
  const acts = type => Object.fromEntries(parseActionText(MONSTER_TOKENS.find(m => m.type === type).actions).map(a => [a.name, a]));
  assert.deepEqual(acts('vampire').Bite.dmgParts, [{ damage: '1d6+4', type: 'piercing' }, { damage: '3d6', type: 'necrotic' }]);
  assert.deepEqual(acts('vampire-spawn').Bite.dmgParts, [{ damage: '1d6+3', type: 'piercing' }, { damage: '2d6', type: 'necrotic' }]);
  const lich = acts('lich');
  assert.deepEqual([lich.Disintegrate.damage, lich.Disintegrate.half, lich.Fireball.radius], ['10d6+40', false, 20]);
  assert.deepEqual([lich['Disrupt Life'].dc, lich['Disrupt Life'].half, lich['Disrupt Life'].targets, lich['Disrupt Life'].cost], [18, true, 10, 'bonus']);
});

test('Giant Frog template (2014 MM stat block)', () => {
  const f = MONSTER_TOKENS.find(m => m.type === 'giant-frog');
  assert.deepEqual([f.label, f.hp, f.ac, f.speed, f.size, f.darkvision, f.initBonus, f.saves], ['Giant Frog', 18, 11, 30, 1, 30, 1, { str: 1, dex: 1, con: 0, int: -4, wis: 0, cha: -4 }]);
  assert.equal(monsterArtUrl({ name: 'Giant Frog 2' }), 'img/monsters/giant-frog.jpg');
  const [bite, swallow, acid] = parseActionText(f.actions);
  assert.deepEqual([bite.bonus, bite.damage, bite.dmgType, bite.range, bite.conds], [3, '1d6+1', 'piercing', 5, ['grappled', 'restrained']]);
  assert.deepEqual([swallow.bonus, swallow.damage, swallow.conds], [3, '1d6+1', ['blinded', 'restrained']]);
  assert.deepEqual([acid.kind, acid.damage, acid.dmgType, acid.cost], ['auto', '2d4', 'acid', 'bonus']);
  for (const line of f.actions.split('\n')) assert.equal(actionToLine(parseActionLine(line)), line);
});

test('every monster portrait has its .jpg file', async () => {
  const { existsSync } = await import('node:fs');
  const { MONSTER_ART } = await import('../public/js/constants.js');
  for (const [slug, name] of Object.entries(MONSTER_ART)) {
    const { url } = monsterArt({ name });
    assert.equal(url, `img/monsters/${slug}.jpg`);
    assert.ok(existsSync(new URL(`../public/${url}`, import.meta.url)), `${url} exists`);
  }
});

test('attacks can deal several types of damage at once', () => {
  const a = parseActionLine('Bite | melee | 5 | 1d8+3 piercing, 2d6 fire | 5');
  assert.deepEqual(a.dmgParts, [{ damage: '1d8+3', type: 'piercing' }, { damage: '2d6', type: 'fire' }]);
  assert.deepEqual([a.damage, a.dmgType], ['1d8+3+2d6', 'piercing']);
  assert.equal(actionToLine(a), 'Bite | melee | 5 | 1d8+3 piercing, 2d6 fire | 5');
  for (const sep of [' + ', ' and ', ' plus ']) assert.deepEqual(parseActionLine(`Bite | melee | 5 | 1d8+3 piercing${sep}2d6 fire | 5`).dmgParts, a.dmgParts, sep);
  assert.equal(parseActionLine('Bite | melee | 5 | 1d8+2d6+3 piercing | 5').dmgParts, undefined, 'one type stays as it was');

  // The parts rolled add up to the total, crits included
  for (let i = 0; i < 100; i++) {
    const [r] = resolveAction({ id: 'gob' }, a, [{ id: 'pc' }]).results;
    assert.equal(r.dmgParts[0].amount + r.dmgParts[1].amount, r.dmgRoll);
    assert.deepEqual(r.dmgParts.map(p => p.type), ['piercing', 'fire']);
    if (r.attack.value === 20) assert.ok(r.dmgRoll >= 2 + 3 + 4);
  }

  // Extra dice from a higher slot join the damage that rolls the same die
  const ice = parseActionLine('Ice Storm | save:dex | 15 | 2d8 bludgeoning, 4d6 cold | 300 | 20 | slot:4, up:1d8');
  assert.equal(damageText(upcastAction(ice, 6)), '4d8 bludgeoning, 4d6 cold');
  assert.equal(upcastAction(ice, 6).damage, '4d8+4d6');
});

test('damage of several types is applied whole and logged by type', () => {
  const s = withParty();
  const bite = { name: 'Bite', kind: 'melee', dmgType: 'piercing' };
  applyOp(s, op({ type: 'battle.action', actorId: 'gob', action: bite, results: [{ targetId: 'pc',
    attack: { rolls: [15], value: 15, bonus: 5, total: 20 }, dmgRoll: 12, dmgParts: [{ amount: 8, type: 'piercing' }, { amount: 4, type: 'fire' }] }] }));
  assert.equal(s.party.chars.c1.hp, 8);
  assert.match(s.log.at(-1).text, /12 \(8 piercing \+ 4 fire\)/);
  // Half on a save: rounded down once, and the parts still add up
  applyOp(s, op({ type: 'battle.action', actorId: 'gob', action: { name: 'Storm', kind: 'save', half: true }, results: [{ targetId: 'pc',
    save: { ability: 'dex', dc: 10, d20: 19 }, dmgRoll: 10, dmgParts: [{ amount: 5, type: 'bludgeoning' }, { amount: 5, type: 'cold' }] }] }));
  assert.equal(s.party.chars.c1.hp, 3);
  assert.match(s.log.at(-1).text, /5 \(2 bludgeoning \+ 3 cold\)/);
});

test('custom monsters: saved, edited and removed by the DM; players never get them', () => {
  const s = initialState();
  const add = op({ type: 'monster.upsert', monster: { id: 'mon-1', name: ' Mire Hag ', type: 'npc', hp: 40, ac: 13, actions: 'Claw | melee | 5 | 1d6+3 slashing, 1d6 poison | 5' } });
  assert.notEqual(canApply(add, PLAYER, s), true);
  assert.equal(canApply(add, DM, s), true);
  assert.deepEqual(applyOp(s, add), ['monsters']);
  assert.equal(s.monsters['mon-1'].name, 'Mire Hag');
  assert.deepEqual(playerMessages(add, {}, s), []);
  assert.deepEqual(redactState(s).monsters, {});
  applyOp(s, op({ type: 'monster.upsert', monster: { ...s.monsters['mon-1'], hp: 55 } }));
  assert.deepEqual([Object.keys(s.monsters).length, s.monsters['mon-1'].hp], [1, 55]);
  applyOp(s, op({ type: 'monster.upsert', monster: { id: 'mon-2', name: '  ' } }));
  assert.equal(s.monsters['mon-2'], undefined, 'a monster needs a name');
  applyOp(s, op({ type: 'monster.remove', id: 'mon-1' }));
  assert.deepEqual(s.monsters, {});
});

test('Gelatinous Cube template (2014 Basic Rules stat block)', () => {
  const g = MONSTER_TOKENS.find(m => m.type === 'gelatinous-cube');
  assert.deepEqual([g.label, g.hp, g.ac, g.speed, g.size, g.initBonus, g.saves.con], ['Gelatinous Cube', 84, 6, 15, 2, -4, 5]);
  const [pod, engulf, digest] = parseActionText(g.actions);
  assert.deepEqual([pod.bonus, pod.damage, pod.dmgType, pod.range], [4, '3d6', 'acid', 5]);
  assert.deepEqual([engulf.save, engulf.dc, engulf.damage, engulf.half, engulf.conds], ['dex', 12, '3d6', false, ['restrained']]);
  assert.deepEqual([digest.kind, digest.damage, digest.cost], ['auto', '6d6', 'bonus']);
});

test('built-in maps: Basilisk Oasis (desert) and Wyvern\'s Perch (badlands) are playable', () => {
  const BLOCKING = ['boulder', 'pillar', 'tree', 'statue'];
  const check = (name, expect) => {
    const preset = PRESET_MAPS.find(p => p.name === name);
    const { map, tokens } = preset.build();
    assert.ok(map.cells.every(row => row.length === map.width) && map.cells.length === map.height);
    assert.equal(map.vision.ambient, 'bright', 'open sky');
    assert.deepEqual(tokens.map(t => t.name).sort(), expect);
    const taken = new Set();
    const { dist } = reachable(map, preset.start[0], 9999, new Map(), 1);
    for (const t of tokens) {
      const n = t.size || 1;
      for (let dr = 0; dr < n; dr++) for (let dc = 0; dc < n; dc++) {
        const cell = map.cells[t.row + dr][t.col + dc];
        assert.ok(cell.elevation < 4 && !BLOCKING.includes(cell.feature) && cell.terrain !== 'water', `${t.name} stands on open ground`);
        const k = `${t.col + dc},${t.row + dr}`;
        assert.ok(!taken.has(k), 'monsters do not overlap');
        taken.add(k);
      }
      const ring = [];
      for (let c = t.col - 1; c <= t.col + n; c++) for (let r = t.row - 1; r <= t.row + n; r++) ring.push([c, r]);
      assert.ok(ring.some(([c, r]) => dist.has(cellKey(c, r))), `${t.name} is reachable`);
    }
    for (const [c, r] of preset.start) {
      const cell = map.cells[r][c];
      assert.ok(cell.elevation === 0 && !cell.feature, 'start cells are clear');
    }
    return { map, tokens };
  };

  const oasis = check('Basilisk Oasis', ['Basilisk', 'Basilisk 2', 'Young Basilisk']);
  const cells = oasis.map.cells.flat();
  assert.ok(cells.filter(c => c.terrain === 'sand').length > cells.length / 2, 'mostly sand');
  assert.ok(cells.some(c => c.terrain === 'water') && cells.some(c => c.feature === 'statue'), 'an oasis and petrified victims');
  assert.equal(oasis.tokens.find(t => t.name === 'Young Basilisk').art, 'basilisk');

  const perch = check("Wyvern's Perch", ['Wyvern']);
  const wyvern = perch.tokens[0];
  assert.equal(wyvern.attacksPerAction, 2);
  assert.equal(perch.map.cells[wyvern.row][wyvern.col].elevation, 3, 'the wyvern sits atop the mesa');
  assert.ok(perch.map.cells.flat().some(c => c.feature === 'ravine'), 'a ravine');
});

test('gold: add, spend (never below 0) and give, by the DM or the character\'s player', () => {
  const s = withParty();
  applyOp(s, op({ type: 'party.upsertChar', char: { id: 'c2', name: 'Bram', player: 'Sam', hp: 10, maxHp: 10, conditions: [], gold: 5 } }));
  const aria = s.party.chars.c1;
  const add = op({ type: 'party.gold', owner: 'c1', amount: 50, note: 'goblin loot' }, 'Pat');
  assert.equal(canApply(add, PLAYER, s), true);
  assert.equal(canApply(op({ type: 'party.gold', owner: 'c2', amount: 50 }, 'Pat'), PLAYER, s), 'Not your character');
  assert.equal(canApply(op({ type: 'party.gold', owner: 'party', amount: 5 }, 'Pat'), PLAYER, s), true, 'the party purse is open to all');
  assert.equal(canApply(op({ type: 'party.gold', owner: 'c2', amount: 9 }), DM, s), true);
  applyOp(s, add);
  assert.equal(aria.gold, 50);
  assert.equal(s.log.at(-1).text, 'Aria gains 50 gp (goblin loot). Now 50 gp.');
  applyOp(s, op({ type: 'party.gold', owner: 'c1', amount: -80 }, 'Pat'));
  assert.equal(aria.gold, 0, 'cannot spend below zero');
  applyOp(s, op({ type: 'party.gold', owner: 'c2', amount: 20 }));
  applyOp(s, op({ type: 'party.gold', owner: 'c2', amount: 100, to: 'c1' }, 'Sam'));
  assert.deepEqual([aria.gold, s.party.chars.c2.gold], [25, 0], 'gives only what Bram has');
  assert.equal(s.log.at(-1).text, 'Bram gives 25 gp to Aria.');
  applyOp(s, op({ type: 'party.gold', owner: 'c1', amount: 10, to: 'party' }, 'Pat'));
  assert.equal(s.party.gold, 10);

  // A D&D Beyond re-sync keeps the table's count once gold changed here
  const { inventory, ...sheet } = aria;
  applyOp(s, op({ type: 'party.upsertChar', char: { ...sheet, gold: 999, goldTracked: undefined }, keepLive: true }));
  assert.equal(s.party.chars.c1.gold, 15);
  applyOp(s, op({ type: 'party.upsertChar', char: { id: 'c3', name: 'Cy', hp: 5, maxHp: 5, gold: 7 } }));
  applyOp(s, op({ type: 'party.upsertChar', char: { id: 'c3', name: 'Cy', hp: 5, maxHp: 5, gold: 12 }, keepLive: true }));
  assert.equal(s.party.chars.c3.gold, 12, 'untouched gold follows the sheet');
});

test('thrown weapons: a melee action that can also be thrown', async () => {
  const { withThrown, asThrown, thrownRange } = await import('../public/js/core/actions.js');
  const jav = parseActionLine('Javelin | melee | 6 | 2d6+4 piercing | 5 | | thrown:30');
  assert.equal(jav.thrown, 30);
  assert.equal(actionToLine(jav), 'Javelin | melee | 6 | 2d6+4 piercing | 5 | | thrown:30');
  const t = asThrown(jav);
  assert.deepEqual([t.kind, t.range, t.name, t.damage, t.bonus], ['ranged', 30, 'Javelin (thrown)', '2d6+4', 6]);
  assert.equal(parseActionLine('Dagger | melee | 4 | 1d4+2 piercing | 5 | | thrown').thrown, 20, 'bare flag uses the weapon\'s range');
  assert.equal(withThrown({ name: 'Handaxe', kind: 'melee' }).thrown, 20, 'known thrown weapons need no flag');
  assert.equal(withThrown({ name: 'Longsword', kind: 'melee' }).thrown, undefined);
  assert.equal(withThrown({ name: 'Javelin', kind: 'ranged' }).thrown, undefined);
  assert.equal(thrownRange('+1 Javelins'), 30);
  const ogre = parseActionText(MONSTER_TOKENS.find(m => m.label === 'Ogre').actions).find(a => a.name === 'Javelin');
  assert.deepEqual([ogre.kind, ogre.range, ogre.thrown], ['melee', 5, 30]);

  const raw = structuredClone(DDB);
  raw.data.inventory.push({ equipped: true, definition: { id: 4, name: 'Javelin', attackType: 1, damage: { diceString: '1d6' }, damageType: 'Piercing', range: 30, longRange: 120, properties: [{ name: 'Thrown' }] } });
  const ch = parseDdbCharacter(raw);
  assert.equal(ch.actions.find(a => a.name === 'Javelin').thrown, 30);
  assert.equal(ch.actions.find(a => a.name === 'Mace').thrown, undefined);
});

test('checks: ability checks, saves and skills add the sheet\'s bonuses', async () => {
  const { skillBonus, abilityCheckBonus, saveBonus, parseSkillProfs, skillProfsToText } = await import('../public/js/core/checks.js');
  const ch = { level: 5, profBonus: 3, abilities: { str: 8, dex: 16, con: 12, int: 10, wis: 14, cha: 10 }, saves: { dex: 6 },
    skillProfs: { stealth: 2, perception: 1 } };
  assert.equal(skillBonus(ch, 'stealth'), 3 + 6, 'expertise doubles proficiency');
  assert.equal(skillBonus(ch, 'perception'), 2 + 3);
  assert.equal(skillBonus(ch, 'athletics'), -1);
  assert.equal(abilityCheckBonus(ch, 'dex'), 3);
  assert.equal(saveBonus(ch, 'dex'), 6);
  assert.equal(saveBonus(ch, 'str'), -1, 'falls back to the modifier');
  assert.equal(skillBonus({ ...ch, jack: true }, 'athletics'), -1 + 1, 'Jack of All Trades adds half proficiency');
  assert.deepEqual(parseSkillProfs('Perception, Stealth (expertise), sleight of hand*, nonsense'), { perception: 1, stealth: 2, 'sleight-of-hand': 2 });
  assert.equal(skillProfsToText({ perception: 1, stealth: 2 }), 'Perception, Stealth (expertise)');

  const raw = structuredClone(DDB);
  raw.data.modifiers.class.push({ type: 'expertise', subType: 'stealth' }, { type: 'half-proficiency', subType: 'ability-checks' });
  const th = parseDdbCharacter(raw);
  assert.deepEqual(th.skillProfs, { perception: 1, stealth: 2 });
  assert.equal(th.jack, true);
  assert.equal(skillBonus(th, 'perception'), 3 + 2, 'Thalia: WIS 16, proficient');
  assert.equal(skillBonus(th, 'stealth'), 2 + 4);
  assert.equal(skillBonus(th, 'arcana'), 0 + 1);
});

// ------------------------------------------------------------
// Dungeon crawl
// ------------------------------------------------------------

function dungeonParty() {
  const s = initialState();
  applyOp(s, op({ type: 'party.upsertChar', char: { id: 'c1', name: 'Aria', player: 'Pat', hp: 20, maxHp: 20, conditions: [], darkvision: 0, inventory: [{ id: 'i1', name: 'Torch', qty: 2, cat: 'consumable' }] } }));
  applyOp(s, op({ type: 'party.upsertChar', char: { id: 'c2', name: 'Bram', player: 'Sam', hp: 20, maxHp: 20, conditions: [], darkvision: 60, inventory: [] } }));
  return s;
}
const seenCount = loc => [...loc.seen].filter(x => x === '1').length;

test('dungeon: the first room has an exit out, holds the party, and only darkvision sees in the dark', () => {
  const s = dungeonParty();
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Gatehouse', kind: 'room', width: 10, height: 8 } }));
  const d = s.dungeon;
  const r1 = d.locations.r1;
  assert.equal(d.current, 'r1');
  assert.deepEqual(r1.exits, { s: { pos: 4, to: null } });
  assert.equal(r1.cells[7][4].elevation, 0, 'the doorway is open');
  assert.equal(r1.cells[7][3].elevation, 4, 'the rest of the ring is wall');
  assert.deepEqual(d.pos.c1, [4, 7]);
  assert.notDeepEqual(d.pos.c1, d.pos.c2, 'party members get their own cells');
  // Bram's 60 ft darkvision sees the whole 50 × 40 ft room (all but the far
  // ends of the wall the party stands in)
  for (let r = 1; r < 7; r++) for (let c = 1; c < 9; c++) assert.equal(r1.seen[r * 10 + c], '1', `cell ${c},${r}`);
  assert.ok(seenCount(r1) >= 70);
  // Without Bram's eyes, nobody sees a thing in the dark
  const t = dungeonParty();
  t.party.chars.c2.darkvision = 0;
  applyOp(t, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Gatehouse', width: 30, height: 8 } }));
  assert.equal(seenCount(t.dungeon.locations.r1), 0);
});

test('dungeon: torches come out of the pack, light 20/40 ft and burn out after six turns', () => {
  const s = dungeonParty();
  s.party.chars.c2.darkvision = 0;
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Long Hall', kind: 'hall', width: 30, height: 4 }, outside: 'w' }));
  const r1 = s.dungeon.locations.r1;
  applyOp(s, op({ type: 'dungeon.torch', charId: 'c1', lit: true }, 'Pat'));
  assert.deepEqual(s.dungeon.torches.c1, { lit: true, left: 60 });
  assert.equal(s.party.chars.c1.inventory[0].qty, 1);
  // From the west doorway: bright to 20 ft, dim to 40 ft, dark past that
  const [px] = s.dungeon.pos.c1;
  const lit = [...Array(30).keys()].filter(c => r1.seen[1 * 30 + c] === '1');
  assert.ok(Math.max(...lit) - px <= 8 && Math.max(...lit) - px >= 7, 'sight ends about 40 ft away');
  const before = r1.seen;
  for (let i = 0; i < 5; i++) applyOp(s, op({ type: 'dungeon.advance', n: 1 }));
  assert.deepEqual(s.dungeon.torches.c1, { lit: true, left: 10 });
  applyOp(s, op({ type: 'dungeon.advance', n: 1 }));
  assert.deepEqual(s.dungeon.torches.c1, { lit: false, left: 0 });
  assert.equal(s.dungeon.turn, 6);
  assert.match(s.log.at(-2).text, /Aria's torch burns out/);
  assert.equal(r1.seen, before, 'the map remembers what the torch showed');
  // Last torch; then the pack is empty and only the DM can hand one out
  applyOp(s, op({ type: 'dungeon.torch', charId: 'c1', lit: true }, 'Pat'));
  assert.equal(s.party.chars.c1.inventory.length, 0);
  applyOp(s, op({ type: 'dungeon.torch', charId: 'c1', lit: false }, 'Pat'));
  applyOp(s, op({ type: 'dungeon.advance', n: 6 }));
  assert.equal(s.dungeon.torches.c1.left, 60, 'a snuffed torch does not burn');
  applyOp(s, op({ type: 'dungeon.torch', charId: 'c2', lit: true }, 'Sam'));
  assert.equal(s.dungeon.torches.c2.lit, false, 'no torch in the pack');
  assert.notEqual(canApply({ type: 'dungeon.torch', charId: 'c2', lit: true, free: true }, { name: 'Sam', role: 'player' }, s), true);
  applyOp(s, op({ type: 'dungeon.torch', charId: 'c2', lit: true, free: true }));
  assert.equal(s.dungeon.torches.c2.lit, true);
});

test('dungeon: linked locations line up, travel moves the party and takes a turn', () => {
  const s = dungeonParty();
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Gatehouse', width: 10, height: 8 } }));
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'h1', name: 'Corridor', kind: 'hall', width: 4, height: 12 }, from: { loc: 'r1', dir: 'n', pos: 6 } }));
  const { r1, h1 } = s.dungeon.locations;
  assert.deepEqual(r1.exits.n, { pos: 6, to: 'h1' });
  assert.deepEqual(h1.exits.s, { pos: 1, to: 'r1' });
  // The corridor's south doorway sits directly above the gatehouse's north one
  assert.equal(h1.gx + 1, r1.gx + 6);
  assert.equal(h1.gy + h1.height, r1.gy);
  assert.equal(s.dungeon.current, 'r1', 'adding a location does not move the party');

  applyOp(s, op({ type: 'dungeon.travel', dir: 'n' }, 'Pat'));
  assert.equal(s.dungeon.current, 'h1');
  assert.equal(s.dungeon.turn, 1);
  assert.deepEqual(s.dungeon.pos.c1, [1, 11]);
  assert.ok(h1.visited);
  assert.match(s.log.at(-1).text, /heads north into Corridor/);
  // No exit that way: nothing happens
  applyOp(s, op({ type: 'dungeon.travel', dir: 'e' }, 'Pat'));
  assert.equal(s.dungeon.current, 'h1');
  // Back out the way they came, and out of the dungeon, and back in
  applyOp(s, op({ type: 'dungeon.travel', dir: 's' }, 'Pat'));
  applyOp(s, op({ type: 'dungeon.travel', dir: 's' }, 'Pat'));
  assert.equal(s.dungeon.current, null);
  assert.match(s.adventure.at(-1).title, /Out of the dungeon/);
  applyOp(s, op({ type: 'dungeon.travel' }, 'Pat'));
  assert.equal(s.dungeon.current, 'r1');
  assert.notEqual(canApply({ type: 'dungeon.travel', dir: 'n' }, { name: 'Lurker', role: 'player' }, s), true, 'needs a character in the party');
  // A doorway the party hasn't seen can't be used
  const dark = dungeonParty();
  dark.party.chars.c2.darkvision = 0;
  applyOp(dark, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'A', width: 30, height: 5 }, outside: 'w' }));
  applyOp(dark, op({ type: 'dungeon.addLocation', loc: { id: 'r2', name: 'B', width: 6, height: 6 }, from: { loc: 'r1', dir: 'e' } }));
  assert.match(canApply({ type: 'dungeon.vote', dir: 'e' }, PLAYER, dark), /found a way/);
  applyOp(dark, op({ type: 'dungeon.reveal', loc: 'r1', all: true }));
  assert.equal(canApply({ type: 'dungeon.vote', dir: 'e' }, PLAYER, dark), true);
});

test('dungeon: leaving, or heading somewhere new, takes a party vote; the DM just goes', () => {
  const s = dungeonParty();
  const pat = { name: 'Pat', role: 'player' }, sam = { name: 'Sam', role: 'player' }, dm = { name: 'Dee', role: 'dm' };
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Gatehouse', width: 10, height: 8 } }));
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'h1', name: 'Corridor', kind: 'hall', width: 4, height: 12 }, from: { loc: 'r1', dir: 'n', pos: 4 } }));
  applyOp(s, op({ type: 'dungeon.reveal', loc: 'r1', all: true }));
  // Unexplored corridor, and the way out: players can't just go
  assert.match(canApply({ type: 'dungeon.travel', dir: 'n' }, pat, s), /vote/);
  assert.match(canApply({ type: 'dungeon.travel', dir: 's' }, pat, s), /vote/);
  assert.equal(canApply({ type: 'dungeon.travel', dir: 'n' }, dm, s), true, 'the DM overrides');
  assert.notEqual(canApply({ type: 'dungeon.vote', dir: 'n' }, { name: 'Lurker', role: 'player' }, s), true);

  // Pat proposes (and agrees); Sam says not yet, then agrees: off they go
  const propose = op({ type: 'dungeon.vote', dir: 'n' }, 'Pat');
  assert.equal(canApply(propose, pat, s), true);
  applyOp(s, propose);
  assert.deepEqual(s.dungeon.vote.votes, { Pat: true });
  assert.equal(s.dungeon.vote.kind, 'new');
  assert.equal(redactState(s).dungeon.vote.id, propose.id, 'players see the vote');
  assert.equal(playerMessages(propose, {}, s)[0].key, 'dungeon');
  assert.notEqual(canApply({ type: 'dungeon.vote', cancel: true }, sam, s), true, 'only the proposer withdraws');
  applyOp(s, op({ type: 'dungeon.vote', voteId: propose.id, agree: false }, 'Sam'));
  assert.equal(s.dungeon.current, 'r1');
  applyOp(s, op({ type: 'dungeon.vote', voteId: 'stale', agree: true }, 'Sam'));
  assert.equal(s.dungeon.current, 'r1', 'a vote on an old proposal counts for nothing');
  applyOp(s, op({ type: 'dungeon.vote', voteId: propose.id, agree: true }, 'Sam'));
  assert.equal(s.dungeon.current, 'h1');
  assert.equal(s.dungeon.turn, 1);
  assert.equal(s.dungeon.vote, null);
  assert.match(s.log.at(-1).text, /heads north into Corridor/);

  // Back through the explored doorway: no vote needed
  assert.equal(canApply({ type: 'dungeon.travel', dir: 's' }, pat, s), true);
  applyOp(s, op({ type: 'dungeon.travel', dir: 's' }, 'Pat'));
  assert.equal(s.dungeon.current, 'r1');

  // Proposing to leave; the DM moving the party anyway drops the vote
  applyOp(s, op({ type: 'dungeon.vote', dir: 's' }, 'Sam'));
  assert.equal(s.dungeon.vote.kind, 'out');
  applyOp(s, op({ type: 'dungeon.travel', dir: 'n' }, 'Dee'));
  assert.equal(s.dungeon.vote, null);
  // A proposal for an explored doorway isn't a vote at all
  applyOp(s, op({ type: 'dungeon.vote', dir: 's' }, 'Pat'));
  assert.equal(s.dungeon.vote, null);
  // A lone player's proposal carries at once
  delete s.party.chars.c2;
  applyOp(s, op({ type: 'dungeon.travel', dir: 's' }, 'Pat'));
  assert.equal(s.dungeon.current, 'r1');
  applyOp(s, op({ type: 'dungeon.vote', dir: 's' }, 'Pat'));
  assert.equal(s.dungeon.current, null);
  assert.match(s.adventure.at(-1).title, /Out of the dungeon/);
});

test('dungeon: every location keeps an exit; exits come in pairs', () => {
  const s = dungeonParty();
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'A', width: 10, height: 8 } }));
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r2', name: 'B', width: 10, height: 8 }, from: { loc: 'r1', dir: 'e', pos: 3 } }));
  // B's only exit is back to A: closing it (from either side) is refused
  applyOp(s, op({ type: 'dungeon.setExit', loc: 'r2', dir: 'w', remove: true }));
  applyOp(s, op({ type: 'dungeon.setExit', loc: 'r1', dir: 'e', remove: true }));
  assert.ok(s.dungeon.locations.r1.exits.e && s.dungeon.locations.r2.exits.w);
  // Removing B would leave nobody exitless (A still has the way out) → allowed
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r3', name: 'C', width: 6, height: 6 }, from: { loc: 'r2', dir: 'n' } }));
  applyOp(s, op({ type: 'dungeon.removeLocation', loc: 'r2' }));
  assert.ok(s.dungeon.locations.r2, 'C would have no exit left');
  // Link C straight to A's west wall; now B can go
  applyOp(s, op({ type: 'dungeon.setExit', loc: 'r1', dir: 'w', to: 'r3', pos: 2 }));
  assert.deepEqual(s.dungeon.locations.r3.exits.e, { pos: 2, to: 'r1' });
  applyOp(s, op({ type: 'dungeon.setExit', loc: 'r3', dir: 's', remove: true }));
  assert.equal(s.dungeon.locations.r2.exits.n, undefined, 'the other side closes too');
  assert.equal(s.dungeon.locations.r2.cells[0][s.dungeon.locations.r3.exits.e ? 4 : 0].elevation, 4);
  applyOp(s, op({ type: 'dungeon.removeLocation', loc: 'r2' }));
  assert.equal(s.dungeon.locations.r2, undefined);
  assert.equal(s.dungeon.locations.r1.exits.e, undefined);
  assert.equal(s.dungeon.locations.r1.cells[3][9].elevation, 4, 'its doorway is walled up');
  // Moving a doorway along the wall
  applyOp(s, op({ type: 'dungeon.setExit', loc: 'r1', dir: 'w', pos: 99 }));
  assert.equal(s.dungeon.locations.r1.exits.w.pos, 6, 'never into a corner');
});

test('dungeon: moves stop at walls; players move only their own characters', () => {
  const s = dungeonParty();
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'A', width: 10, height: 8 } }));
  s.dungeon.pos.c1 = [2, 2];
  applyOp(s, op({ type: 'dungeon.move', charId: 'c1', path: [[2, 2], [2, 1], [2, 0], [2, -1]] }, 'Pat'));
  assert.deepEqual(s.dungeon.pos.c1, [2, 1]);
  applyOp(s, op({ type: 'dungeon.move', charId: 'c1', path: [[2, 1], [5, 5]] }, 'Pat'));
  assert.deepEqual(s.dungeon.pos.c1, [2, 1], 'no teleporting');
  assert.equal(canApply({ type: 'dungeon.move', charId: 'c1', path: [] }, PLAYER, s), true);
  assert.notEqual(canApply({ type: 'dungeon.move', charId: 'c2', path: [] }, PLAYER, s), true);
  assert.notEqual(canApply({ type: 'dungeon.move', tokenId: 'm1', path: [] }, PLAYER, s), true);
  assert.notEqual(canApply({ type: 'dungeon.addLocation', loc: { id: 'x' } }, PLAYER, s), true);
});

test('dungeon: players see only what the party has seen, and monsters only while in sight', () => {
  const s = dungeonParty();
  s.party.chars.c2.darkvision = 0;
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Hall', width: 30, height: 5 }, outside: 'w' }));
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r2', name: 'Secret Vault', width: 6, height: 6 }, from: { loc: 'r1', dir: 'e' } }));
  applyOp(s, op({ type: 'dungeon.updateLocation', loc: 'r1', patch: { notes: 'Trap at the far end' } }));
  applyOp(s, op({ type: 'dungeon.addToken', token: { id: 'near', loc: 'r1', name: 'Goblin', col: 4, row: 2, hp: 7, maxHp: 7, ac: 15 } }));
  applyOp(s, op({ type: 'dungeon.addToken', token: { id: 'far', loc: 'r1', name: 'Ogre', col: 26, row: 2, hp: 59, maxHp: 59, ac: 11 } }));
  applyOp(s, op({ type: 'dungeon.addToken', token: { id: 'sneak', loc: 'r1', name: 'Assassin', col: 3, row: 3, hidden: true } }));
  applyOp(s, op({ type: 'dungeon.torch', charId: 'c1', lit: true }, 'Pat'));

  const red = redactState(s).dungeon;
  assert.deepEqual(Object.keys(red.locations), ['r1'], 'the vault is unknown');
  const r1 = red.locations.r1;
  assert.equal(r1.notes, undefined);
  assert.equal(r1.cells[2][27].terrain, 'void', 'unseen cells are blank');
  assert.equal(r1.cells[2][2].terrain, 'stone');
  assert.deepEqual(Object.keys(r1.exits), ['w'], 'the east doorway has not been seen');
  assert.deepEqual(Object.keys(red.tokens), ['near']);
  assert.equal(red.tokens.near.ac, undefined, 'monster stats stay secret');
  assert.equal(red.vis.length, 150);

  // A move sends the player a sync (never the op), with the move to animate
  const msgs = playerMessages(op({ type: 'dungeon.move', charId: 'c1', path: [[0, 2], [1, 2]] }, 'Pat'), {}, s);
  assert.equal(msgs[0].op.type, 'dungeon.sync');
  const p = redactState(s);
  applyOp(p, msgs[0].op);
  assert.equal(p.dungeon.locations.r1.redacted, true);
  // Players' copies never reveal cells themselves (they lack the real walls)
  const local = redactState(s);
  const seenBefore = local.dungeon.locations.r1.seen;
  applyOp(local, op({ type: 'dungeon.move', charId: 'c1', path: [local.dungeon.pos.c1, [local.dungeon.pos.c1[0] + 1, 2]] }, 'Pat'));
  assert.equal(local.dungeon.locations.r1.seen, seenBefore);
});

test('dungeon traps: hidden, freeze the party, and a save spots or springs them', () => {
  const s = dungeonParty();
  const pat = { name: 'Pat', role: 'player' }, sam = { name: 'Sam', role: 'player' };
  s.party.chars.c1.saves = { dex: 3 };
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Hall', width: 12, height: 6 }, outside: 'w' }));
  applyOp(s, op({ type: 'dungeon.reveal', loc: 'r1', all: true }));
  applyOp(s, op({ type: 'dungeon.addTrap', trap: { id: 'tp', loc: 'r1', col: 4, row: 2, name: 'Pit', save: 'dex', dc: 14 } }));
  assert.notEqual(canApply({ type: 'dungeon.addTrap', trap: {} }, pat, s), true, 'only the DM places traps');
  assert.deepEqual(redactState(s).dungeon.traps, {}, 'armed traps are secret');

  // Aria walks across it: she stops on the trap and the party freezes
  s.dungeon.pos.c1 = [1, 2];
  const walk = op({ type: 'dungeon.move', charId: 'c1', path: [[1, 2], [2, 2], [3, 2], [4, 2], [5, 2], [6, 2]] }, 'Pat');
  applyOp(s, walk);
  assert.deepEqual(s.dungeon.pos.c1, [4, 2]);
  assert.deepEqual(walk.path.at(-1), [4, 2]);
  assert.deepEqual(s.dungeon.pending.from, [3, 2]);
  const red = redactState(s).dungeon;
  assert.equal(red.pending.charId, 'c1');
  assert.equal(red.pending.dc, undefined);
  assert.deepEqual(red.traps, {}, 'still secret while the save is pending');
  assert.match(canApply({ type: 'dungeon.move', charId: 'c2', path: [] }, sam, s), /frozen/);
  assert.match(canApply({ type: 'dungeon.travel', dir: 'w' }, sam, s), /frozen/);
  const before = s.dungeon.pos.c2;
  applyOp(s, op({ type: 'dungeon.move', charId: 'c2', path: [before, [before[0], before[1] + 1]] }, 'Dee'));
  assert.deepEqual(s.dungeon.pos.c2, before, 'not even the DM moves the party while frozen');
  assert.notEqual(canApply({ type: 'dungeon.trapSave', d20: 15 }, sam, s), true, 'only Aria\'s player rolls');
  assert.notEqual(canApply({ type: 'dungeon.trapSave', result: 'pass' }, pat, s), true, 'only the DM decides outright');
  assert.equal(canApply({ type: 'dungeon.trapSave', d20: 15 }, pat, s), true);

  // 11 + 3 = 14 vs DC 14: spotted, and she steps back
  const save = op({ type: 'dungeon.trapSave', d20: 11 }, 'Pat');
  applyOp(s, save);
  assert.equal(s.dungeon.pending, null);
  assert.deepEqual(s.dungeon.pos.c1, [3, 2]);
  assert.equal(s.dungeon.traps.tp.state, 'found');
  assert.equal(s.dungeon.notice.text, 'Aria noticed a trap!');
  assert.match(s.log.at(-1).text, /DEX save 14 vs DC 14/);
  assert.deepEqual(Object.keys(redactState(s).dungeon.traps), ['tp'], 'a found trap shows');
  assert.equal(playerMessages(save, {}, s)[0].key, 'dungeon');
  // A found trap doesn't go off again
  applyOp(s, op({ type: 'dungeon.move', charId: 'c1', path: [[3, 2], [4, 2], [5, 2]] }, 'Pat'));
  assert.deepEqual(s.dungeon.pos.c1, [5, 2]);
  assert.equal(s.dungeon.pending, null);

  // Re-armed, and Bram fails
  applyOp(s, op({ type: 'dungeon.updateTrap', id: 'tp', patch: { state: 'armed' } }));
  s.dungeon.pos.c2 = [4, 3];
  applyOp(s, op({ type: 'dungeon.move', charId: 'c2', path: [[4, 3], [4, 2], [4, 1]] }, 'Sam'));
  assert.deepEqual(s.dungeon.pos.c2, [4, 2]);
  applyOp(s, op({ type: 'dungeon.trapSave', d20: 2 }, 'Sam'));
  assert.deepEqual(s.dungeon.pos.c2, [4, 2], 'a failed save leaves them on it');
  assert.equal(s.dungeon.traps.tp.state, 'sprung');
  assert.equal(s.dungeon.notice.text, 'Bram has triggered a trap. Nice going!');
  // The DM can rule on it too
  applyOp(s, op({ type: 'dungeon.updateTrap', id: 'tp', patch: { state: 'armed' } }));
  applyOp(s, op({ type: 'dungeon.move', charId: 'c1', path: [[5, 2], [4, 2]] }, 'Pat'));
  applyOp(s, op({ type: 'dungeon.trapSave', result: 'pass' }));
  assert.deepEqual(s.dungeon.pos.c1, [5, 2]);
  assert.match(s.log.at(-1).text, /the DM rules/);
});

test('dungeon traps: a failed save deals the trap\'s damage, rolled with the op\'s random numbers', () => {
  const s = dungeonParty();
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Hall', width: 12, height: 6 }, outside: 'w' }));
  applyOp(s, op({ type: 'dungeon.addTrap', trap: { id: 'tp', loc: 'r1', col: 4, row: 2, name: 'Spikes', save: 'dex', dc: 30, damage: '2d10+1', dmgType: 'piercing' } }));
  applyOp(s, op({ type: 'dungeon.addTrap', trap: { id: 'bad', loc: 'r1', col: 6, row: 2, damage: 'lots', dmgType: 'banana' } }));
  assert.deepEqual([s.dungeon.traps.bad.damage, s.dungeon.traps.bad.dmgType], ['', 'piercing'], 'nonsense damage is dropped');
  applyOp(s, op({ type: 'dungeon.updateTrap', id: 'bad', patch: { damage: '50d6' } }));
  assert.equal(s.dungeon.traps.bad.damage, '', 'too many dice');
  applyOp(s, op({ type: 'dungeon.updateTrap', id: 'bad', patch: { damage: '1D6 + 2', dmgType: 'fire' } }));
  assert.deepEqual([s.dungeon.traps.bad.damage, s.dungeon.traps.bad.dmgType], ['1d6+2', 'fire']);

  s.dungeon.pos.c1 = [3, 2];
  applyOp(s, op({ type: 'dungeon.move', charId: 'c1', path: [[3, 2], [4, 2]] }, 'Pat'));
  // d10s of 0.35 → 4 and 0.85 → 9: 4 + 9 + 1 = 14
  const save = op({ type: 'dungeon.trapSave', d20: 20, rand: [0.35, 0.85, 0.1] }, 'Pat');
  applyOp(s, save);
  assert.equal(s.party.chars.c1.hp, 6);
  assert.deepEqual(s.dungeon.notice.damage, { amount: 14, type: 'piercing', downed: false, killed: false });
  assert.match(s.log.at(-1).text, /Aria takes 14 piercing damage\./);
  assert.ok(playerMessages(save, {}, s).some(m => m.key === 'party'), 'players get the new HP');
  assert.equal(redactState(s).dungeon.traps.tp.damage, undefined, 'players never learn the dice');

  // The DM rules a fail: it can knock a character out
  applyOp(s, op({ type: 'dungeon.updateTrap', id: 'tp', patch: { state: 'armed' } }));
  applyOp(s, op({ type: 'dungeon.move', charId: 'c1', path: [[4, 2], [5, 2]] }, 'Pat'));
  applyOp(s, op({ type: 'dungeon.move', charId: 'c1', path: [[5, 2], [4, 2]] }, 'Pat'));
  applyOp(s, op({ type: 'dungeon.trapSave', result: 'fail', rand: [0.99, 0.99] }));
  assert.equal(s.party.chars.c1.hp, 0);
  assert.ok(s.party.chars.c1.conditions.includes('unconscious'));
  assert.match(s.log.at(-1).text, /falls unconscious/);
  // A pass deals nothing
  s.party.chars.c2.hp = 20;
  applyOp(s, op({ type: 'dungeon.updateTrap', id: 'tp', patch: { state: 'armed', dc: 1 } }));
  s.dungeon.pos.c2 = [4, 3];
  applyOp(s, op({ type: 'dungeon.move', charId: 'c2', path: [[4, 3], [4, 2]] }, 'Sam'));
  applyOp(s, op({ type: 'dungeon.trapSave', d20: 10, rand: [0.99, 0.99] }, 'Sam'));
  assert.equal(s.party.chars.c2.hp, 20);
  assert.equal(s.dungeon.notice.damage, undefined);
});

test('dungeon: forgetting makes locations unexplored again and wipes them from players\' map', () => {
  const s = dungeonParty();
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Gatehouse', width: 10, height: 8 } }));
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'h1', name: 'Corridor', kind: 'hall', width: 4, height: 12 }, from: { loc: 'r1', dir: 'n', pos: 4 } }));
  applyOp(s, op({ type: 'dungeon.travel', dir: 'n' }));
  applyOp(s, op({ type: 'dungeon.travel', dir: 's' }));
  assert.ok(s.dungeon.locations.h1.visited);
  assert.deepEqual(Object.keys(redactState(s).dungeon.locations).sort(), ['h1', 'r1']);
  const forget = op({ type: 'dungeon.reveal', all: false });
  assert.notEqual(canApply(forget, { name: 'Pat', role: 'player' }, s), true);
  applyOp(s, forget);
  const { r1, h1 } = s.dungeon.locations;
  assert.equal(h1.visited, false);
  assert.equal(seenCount(h1), 0);
  assert.ok(seenCount(r1) > 0, 'what Bram sees right now stays seen');
  // Players get the whole section, so the corridor leaves their map
  const msg = playerMessages(forget, {}, s)[0];
  assert.equal(msg.type, 'section');
  assert.deepEqual(Object.keys(msg.value.locations), ['r1']);
  assert.equal(travelNeedsVote(s.dungeon, 'n'), 'new', 'heading back in needs a vote again');
});

test('dungeon: saved dungeons load fresh, with traps re-armed, and stay with the DM', () => {
  const s = dungeonParty();
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Gatehouse', width: 10, height: 8 } }));
  applyOp(s, op({ type: 'dungeon.addToken', token: { id: 'g', loc: 'r1', name: 'Goblin', col: 5, row: 3, hp: 7, maxHp: 7, ac: 15 } }));
  applyOp(s, op({ type: 'dungeon.addTrap', trap: { id: 'tp', loc: 'r1', col: 4, row: 2, save: 'wis', dc: 12 } }));
  applyOp(s, op({ type: 'dungeon.updateTrap', id: 'tp', patch: { state: 'sprung' } }));
  const save = op({ type: 'dungeon.save', name: 'Gate' });
  assert.notEqual(canApply(save, { name: 'Pat', role: 'player' }, s), true);
  applyOp(s, save);
  assert.deepEqual(playerMessages(save, {}, s), []);
  assert.deepEqual(redactState(s).dungeons, {}, 'players never get saved dungeons');
  applyOp(s, op({ type: 'dungeon.advance', n: 3 }));
  applyOp(s, op({ type: 'dungeon.removeToken', id: 'g' }));
  applyOp(s, op({ type: 'dungeon.loadSave', name: 'Gate' }));
  const d = s.dungeon;
  assert.equal(d.turn, 0);
  assert.equal(d.current, 'r1');
  assert.ok(d.tokens.g, 'monsters come back');
  assert.equal(d.traps.tp.state, 'armed');
  assert.equal(s.dungeons.Gate.locations.r1.visited, true, 'the save itself is untouched');
  applyOp(s, op({ type: 'dungeon.deleteSave', name: 'Gate' }));
  assert.deepEqual(s.dungeons, {});
});

test('built-in dungeon: The Sunken Crypt loads, links up, and can be walked end to end', async () => {
  const { PRESET_DUNGEONS, presetDungeonOp } = await import('../public/js/maps/dungeons.js');
  const s = dungeonParty();
  const load = presetDungeonOp(PRESET_DUNGEONS[0]);
  assert.notEqual(canApply(load, PLAYER, s), true, 'only the DM loads dungeons');
  applyOp(s, op(load));
  const d = s.dungeon;
  const locs = Object.values(d.locations);
  assert.equal(locs.length, 7);
  assert.equal(d.current, 'stairs');
  assert.equal(d.turn, 0);
  assert.ok(d.locations.stairs.exits.s.to === null, 'a way in from outside');
  assert.match(d.locations.guard.notes, /goblins/);
  assert.equal(redactState(s).dungeon.locations.stairs.notes, undefined);
  // Every location has 1–4 exits; each pairs up with the other side; none overlap on the map
  for (const loc of locs) {
    const exits = Object.entries(loc.exits);
    assert.ok(exits.length >= 1 && exits.length <= 4, loc.name);
    for (const [dir, ex] of exits) {
      if (ex.to === null) continue;
      const back = { n: 's', s: 'n', e: 'w', w: 'e' }[dir];
      assert.equal(d.locations[ex.to].exits[back].to, loc.id, `${loc.name} ${dir}`);
    }
  }
  for (const a of locs) for (const b of locs) {
    if (a === b) continue;
    const apart = a.gx + a.width <= b.gx || b.gx + b.width <= a.gx || a.gy + a.height <= b.gy || b.gy + b.height <= a.gy;
    assert.ok(apart, `${a.name} overlaps ${b.name}`);
  }
  assert.equal(Object.values(d.tokens).length, 9);
  assert.ok(Object.values(d.tokens).every(t => d.locations[t.loc]));
  // Walk it: stairs → hall → corridor → shrine, and back out to the flooded chamber
  for (const [dir, where] of [['n', 'hall'], ['n', 'corridor'], ['n', 'shrine'], ['s', 'corridor'], ['s', 'hall'], ['e', 'passage'], ['e', 'flooded'], ['w', 'passage'], ['w', 'hall'], ['w', 'guard']]) {
    applyOp(s, op({ type: 'dungeon.travel', dir }, 'Pat'));
    assert.equal(s.dungeon.current, where, `${dir} → ${where}`);
  }
  assert.equal(s.dungeon.turn, 10);
  // The guard room's sconces light it: seen as soon as the party walks in
  assert.ok([...s.dungeon.locations.guard.seen].filter(x => x === '1').length > 30);
  assert.equal(redactState(s).dungeon.tokens['pre-guard-3'], undefined, 'the hidden goblin boss stays hidden');
});

test('Journal NPCs can stand in a dungeon; players see them only in sight, without their stats', () => {
  const s = dungeonParty();
  s.party.chars.c2.darkvision = 0;
  applyOp(s, op({ type: 'dungeon.addLocation', loc: { id: 'r1', name: 'Hall', width: 30, height: 5 }, outside: 'w' }));
  applyOp(s, op({ type: 'dungeon.torch', charId: 'c1', lit: true }, 'Pat'));
  const npc = { id: 'n1', name: 'Sildar', attitude: 'ally', maxHp: 27, ac: 16, portraitId: 'abc', dmNotes: 'secret', actions: 'Longsword | melee | 3 | 1d8+1 slashing | 5' };
  const place = (id, extra) => op({ type: 'dungeon.addToken', token: { ...npcToken(npc, { id, col: 4, row: 2, ...extra }), loc: 'r1' } });
  assert.notEqual(canApply(place('x'), PLAYER, s), true);
  applyOp(s, place('seen'));
  applyOp(s, place('hid', { hidden: true }));
  applyOp(s, place('far', { col: 26 }));
  const t = s.dungeon.tokens.seen;
  assert.deepEqual([t.npcId, t.side, t.hp, t.ac, t.avatarFile, t.actions[0].name, t.dmNotes], ['n1', 'party', 27, 16, 'abc', 'Longsword', undefined]);
  const seen = redactState(s).dungeon.tokens;
  assert.deepEqual(Object.keys(seen), ['seen']);
  assert.deepEqual([seen.seen.name, seen.seen.hp, seen.seen.ac, seen.seen.actions], ['Sildar', undefined, undefined, undefined]);
});

const hitOp = (dmg, extra = {}) => op({ type: 'battle.action', actorId: 'pc', action: { name: 'Rapier', kind: 'melee', dmgType: 'piercing' },
  results: [{ targetId: 'gob', targetName: 'Goblin', attack: { rolls: [15], value: 15, bonus: 5, total: 20 }, dmgRoll: dmg }], ...extra }, 'Pat');
const removeHit = (s, o) => applyOp(s, op({ type: 'log.remove', entry: s.log.find(e => e.id.startsWith(o.id + ':') && e.kind !== 'death').id }));

test('removing a hit takes it, and the death it caused, out of the log, stats and encounter', () => {
  const s = withParty();
  applyOp(s, op({ type: 'battle.combatStart', order: [{ id: 'pc', init: 10 }, { id: 'gob', init: 5 }], encId: 'e1', name: 'Fight' }));
  const before = JSON.parse(JSON.stringify([s.stats, s.log, s.encounters]));
  const kill = hitOp(9);
  applyOp(s, kill);
  assert.equal(s.stats.actors['pc:c1'].kills, 1);
  assert.equal(s.encounters[0].kills.length, 1);
  const rm = op({ type: 'log.remove', entry: s.log.at(-1).id });
  assert.notEqual(canApply(rm, PLAYER, s), true, 'only the DM');
  removeHit(s, kill);
  assert.deepEqual([s.stats, s.log, s.encounters], before, 'as if it never happened');
  assert.equal(s.battle.tokens.gob.hp, 0, 'HP stays');
  assert.deepEqual(playerMessages(rm, {}, s).map(m => m.key), ['log', 'stats', 'encounters']);
});

test('removing hits in any order leaves the right totals and biggest hit', () => {
  const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const dmg of [[3, 5, 4], [5, 3, 4], [4, 4, 6]]) for (const order of orders) {
    const s = withParty();
    s.battle.tokens.gob.hp = s.battle.tokens.gob.maxHp = 99;
    s.stats.actors['pc:c1'] = { name: 'Aria', isPC: true, attacks: 1, hits: 1, crits: 0, fumbles: 0, dmgDealt: 2, dmgTaken: 0, healing: 0, kills: 0, downs: 0, spells: 0, maxHit: 2, maxHitDesc: 'old' };
    const ops = dmg.map(d => hitOp(d));
    ops.forEach(o => applyOp(s, o));
    const left = [...dmg];
    for (const i of order) {
      removeHit(s, ops[i]);
      left[i] = 0;
      const a = s.stats.actors['pc:c1'];
      assert.deepEqual([a.dmgDealt, a.maxHit], [2 + left.reduce((x, y) => x + y), Math.max(2, ...left)], `${dmg} removing ${order}`);
    }
    assert.equal(s.stats.actors['pc:c1'].maxHitDesc, 'old');
  }
});

test('players never receive what a log entry would undo; old entries still come out of the log', () => {
  const s = withParty();
  const o = hitOp(3);
  applyOp(s, o);
  assert.ok(s.log.at(-1).undo);
  assert.ok(!JSON.stringify([redactState(s), playerMessages(o, {}, s)]).includes('"undo"'));
  delete s.log.at(-1).undo;                       // logged before this existed
  const dealt = s.stats.actors['pc:c1'].dmgDealt;
  removeHit(s, o);
  assert.deepEqual([s.log.length, s.stats.actors['pc:c1'].dmgDealt], [0, dealt]);
  applyOp(s, op({ type: 'log.add', text: 'A note' }));
  applyOp(s, op({ type: 'log.remove', entry: s.log[0].id }));
  assert.equal(s.log.length, 1, 'only attacks and heals can be removed');
});

test('test mode: the Battle tab works on a copy that is never sent', async () => {
  const st = await import('../public/js/store.js');
  const { store } = st;
  const sent = [];
  st.setSender(o => sent.push(o.type));
  store.me = DM;
  const room = store.state = withParty();
  const before = JSON.stringify(room);
  st.startTest();
  assert.ok(st.inTest() && store.state !== room);
  st.dispatch({ type: 'battle.paint', cells: [{ r: 0, c: 0, terrain: 'lava' }] });
  st.dispatch(hitOp(9));
  assert.deepEqual([store.state.map.cells[0][0].terrain, store.state.battle.tokens.gob.hp, store.state.log.length > 0], ['lava', 0, true]);
  assert.deepEqual([sent, JSON.stringify(room)], [[], before], 'the room is untouched');
  // Players carry on meanwhile; custom monsters are for keeps
  st.receiveRemoteOp(op({ type: 'log.add', text: 'hello' }, 'Pat'));
  assert.equal(room.log.length, 1);
  st.dispatch({ type: 'monster.upsert', monster: { id: 'm', name: 'Blob' } });
  assert.deepEqual([sent, room.monsters.m.name, store.state.monsters.m.name], [['monster.upsert'], 'Blob', 'Blob']);
  // Other tabs are the real room
  st.showTest(false);
  assert.equal(store.state, room);
  st.dispatch({ type: 'log.add', text: 'real' });
  assert.deepEqual([sent.length, room.log.length], [2, 2]);
  st.showTest(true);
  assert.equal(store.state.map.cells[0][0].terrain, 'lava', 'the test is still there');
  // A reconnect replaces the room's state, not the test
  const fresh = withParty();
  st.receiveState(fresh);
  assert.equal(store.state.map.cells[0][0].terrain, 'lava');
  st.endTest();
  assert.ok(store.state === fresh && !st.testing());
});

test('clearing stats: a hero, a creature or a player\'s dice, without removing old hits taking them out twice', () => {
  const s = withParty();
  const kill = hitOp(9);
  applyOp(s, kill);
  const clear = what => op({ type: 'stats.clear', ...what });
  assert.notEqual(canApply(clear({ actor: 'pc:c1' }), PLAYER, s), true);
  assert.deepEqual(playerMessages(clear({ actor: 'x' }), {}, s).map(m => m.key), ['stats']);
  applyOp(s, clear({ actor: 'pc:c1' }));
  assert.equal(s.stats.actors['pc:c1'], undefined);
  assert.equal(s.stats.party.kills, 0);
  assert.equal(s.stats.actors['npc:goblin'].dmgTaken, 7, 'others keep theirs');
  applyOp(s, clear({ dice: 'Pat' }));
  assert.equal(s.stats.dice.Pat, undefined);

  // New numbers, then the old hit is removed: only what is left of it goes
  Object.assign(s.battle.tokens.gob, { hp: 7, conditions: [] });
  applyOp(s, hitOp(8));
  const now = JSON.parse(JSON.stringify(s.stats));
  removeHit(s, kill);
  assert.deepEqual([s.stats.actors['pc:c1'], s.stats.dice, s.stats.party], [now.actors['pc:c1'], now.dice, now.party]);
  assert.equal(s.stats.actors['npc:goblin'].dmgTaken, 7);

  // A creature's kills aren't foes slain; a hero going down is on the hero
  applyOp(s, op({ type: 'battle.action', actorId: 'gob', action: { name: 'Bite', kind: 'melee' }, results: [{ targetId: 'pc', attack: { rolls: [15], value: 15, bonus: 5, total: 20 }, dmgRoll: 20 }] }));
  assert.equal(s.stats.party.downs, 1);
  applyOp(s, clear({ actor: 'npc:goblin' }));
  assert.deepEqual([s.stats.actors['npc:goblin'], s.stats.party.downs, s.stats.party.kills], [undefined, 1, 1]);
  applyOp(s, clear({ actor: 'pc:c1' }));
  assert.deepEqual([s.stats.party.downs, s.stats.party.kills], [0, 0]);
  applyOp(s, clear({ actor: 'toString' }));
});

test('creatures with the same name keep separate stats per encounter', () => {
  const s = withParty();
  const bite = () => op({ type: 'battle.action', actorId: 'gob', action: { name: 'Bite', kind: 'melee' }, results: [{ targetId: 'pc', attack: { rolls: [15], value: 15, bonus: 5, total: 20 }, dmgRoll: 2 }] });
  const fight = (encId, name) => applyOp(s, op({ type: 'battle.combatStart', order: [{ id: 'gob', init: 5 }], encId, name }));
  applyOp(s, bite());
  fight('e1', 'Ambush');
  const first = bite();
  applyOp(s, first);
  applyOp(s, op({ type: 'battle.combatEnd' }));
  fight('e2', 'Hideout');
  applyOp(s, bite()); applyOp(s, bite());
  applyOp(s, hitOp(3));
  const a = s.stats.actors;
  assert.deepEqual(Object.keys(a).sort(), ['npc:e1:goblin', 'npc:e2:goblin', 'npc:goblin', 'pc:c1']);
  assert.deepEqual(['npc:goblin', 'npc:e1:goblin', 'npc:e2:goblin'].map(k => [a[k].name, a[k].enc?.name, a[k].dmgDealt, a[k].dmgTaken]),
    [['Goblin', undefined, 2, 0], ['Goblin', 'Ambush', 2, 0], ['Goblin', 'Hideout', 4, 3]]);
  assert.equal(a['pc:c1'].dmgTaken, 8, 'heroes stay in one row');
  removeHit(s, first);
  assert.deepEqual([a['npc:e1:goblin'], a['npc:e2:goblin'].dmgDealt], [undefined, 4], 'removing a hit reaches its own encounter');
  applyOp(s, op({ type: 'stats.clear', actor: 'npc:e2:goblin' }));
  assert.deepEqual(Object.keys(a).sort(), ['npc:goblin', 'pc:c1']);
});
