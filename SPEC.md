# D&D Table — Specification

All-in-one virtual tabletop for a home D&D group: tactical battle map, dungeon crawl, hexcrawl
overland map, party sheets imported from D&D Beyond, a campaign journal and fun stats.
Runs on Cloudflare Workers + one Durable Object per room.

## Running

```
npm install
npm run dev      # wrangler dev → http://localhost:8787
npm run check    # unit tests for the shared reducer, dice, hex math, DDB import
npm run deploy   # wrangler deploy
```

## Architecture

| Piece | Where | Notes |
|---|---|---|
| Worker router | `src/index.ts` | `/api/rooms/*` → room Durable Object, everything else → static `public/` |
| Room Durable Object | `src/index.ts` (`BattleMapDO`) | SQLite tables: `kv` (state sections), `sessions`, `files` + `file_chunks` (images, 1 MB chunks, 12 MB max) |
| Shared reducer | `public/js/core/ops.js` | Imported by **both** the Worker and the browser. Every change is an *op*; `applyOp` is deterministic (dice are rolled client-side and travel inside the op). Also holds permissions (`canApply`) and player redaction. |
| Client | `public/js/` | Plain ES modules, no build step. `store.js` (state + pub/sub), `net.js` (API + WebSocket), `views/*` |

### Sync model
Clients apply their own ops optimistically and send them; the room validates
(`canApply`), applies, persists the touched sections, acks the sender and fans the op
out. Players receive a redacted stream (`playerMessages`): hidden tokens, hidden NPCs,
DM notes and fogged hexes never reach a player socket.

Players only get exact HP / AC / saves for player characters and tokens a player
controls; every other creature reaches them as a rough `health` state (unhurt, wounded,
bloodied, near death, down). Because of that, attacks carry only raw dice
(`resolveAction`) and the reducer decides hits and saves against the real numbers.
The DM's actions apply instantly; a player's actions round-trip through the room, which
answers with an animation-only copy of the op plus a redacted `patch` (tokens,
characters, combat, stats, new log entries). The log never records a monster's AC.

### Room gate
Create a room → 6-character code, DM password (required) and player password
(optional). Joining with the DM password grants DM; with the player password grants
player. Passwords are PBKDF2-SHA256 hashed; sessions are random tokens. Failed joins
are throttled (8 per minute per room).

## Features

**Battle map** — terrain / elevation / walls / feature painting, background image
upload with grid fitting, saved map library, built-in maps any DM can load
(`maps/presets.js`, drawn as text; loading moves the party to the entrance), PNG and
JSON export, v1 JSON import. The DM's *Clear the whole map* sets every square to Clear
(terrain `none`, flat, no feature) and removes all tokens and the background image, ending
any combat in progress; the map keeps its size and lighting settings.
BG3-style play: select a token, hover to preview a 5e-costed path (difficult terrain,
walls and enemies block), click to move (animated). The hotbar shows HP, AC, speed
left, action/bonus pips, spell slots and actions (hotkeys 1–9). Pick an action → range
box, attack bonus or save DC on hover, area preview for area spells (circles, cones,
lines and cubes — `core/aoe.js`; cones/lines/self-cubes are aimed by direction from the
caster) → dice resolve and animate for everyone (slash, arrow, spell orb, explosion, heal sparkles, floating
numbers, crits, shake). Initiative bar, rounds, dead combatants skipped, End Turn (E),
advantage/disadvantage, Dash, conditions, hidden tokens, Alt-click ping. Levelled
spells can be cast from a higher slot (slot picker on the hotbar); `up:` flags add dice
or targets per level.

**Concentration** — casting a `conc` spell makes the caster concentrate on it (ending
any earlier one). Damage queues a CON save at DC max(10, half the damage); the hotbar and
party card show a "Roll CON save" button, and the room resolves it (`battle.concentration`).
Dropping to 0 HP or a long rest ends concentration (a party-wide long rest also ends it
for monsters and other tokens).

**Extra Attack** (`core/classes.js`) — weapon and unarmed attacks are part of the Attack
action: the action pip stays lit (with "N atk" left) until every attack is made. PCs get
their count from class levels (Barbarian, Fighter, Monk, Paladin, Ranger 5 → 2; Fighter 11 →
3, 20 → 4; Valor/Swords bards and Bladesingers 6 → 2), overridable in the character editor;
monsters and NPCs set "Attacks per Attack action" in the token editor. A spell or other
action after the first attack is not available that turn.

**Thrown weapons** — melee weapons that can be thrown (javelin, handaxe, dagger, spear,
light hammer, trident, or any action with `thrown:N`) get a ⚔ melee / 🎯 throw switch under
their hotbar button. Thrown, the attack becomes ranged out to the thrown range and the log says
"Javelin (thrown)". Clicking a target out of reach but within throwing range throws it once.
D&D Beyond imports flag thrown weapons; older characters pick them up by name.

**Lay on Hands** — paladins get a ✋ Lay on Hands hotbar action (touch, Action) healing from a
pool of 5 × paladin level: pick the HP to spend, then the creature. The room never heals
more than is left in the pool; a long rest refills it. To make it a bonus action (2024
rules) add your own line with the `loh` flag: `Lay on Hands | heal | 0 | | 5 | | loh, bonus`.

**Vision & light** (`core/vision.js`, per map, DM sets it in Build) — *Line of sight*:
walls, closed doors, Fog and Dark block the party's sight. *Dynamic lighting*: cells must
also be lit — ambient (daylight / dim / darkness), Torch / Fire / Light features, tokens
carrying light, darkvision (darkness → dim, dim → bright). The party shares vision
(every PC plus tokens a player controls). Players don't see, hover, list or target
creatures in unseen cells; area spells still hit them. The DM sees everything with the
party's view shaded in, or "Preview as players". Vision is client-side: unseen tokens'
positions still reach players' browsers (hidden tokens never do).

**Cover** (`core/cover.js`, DMG grid variant) — lines run from the attacker's best corner
to every corner of the target's space: 1–2 blocked → half cover (+2 AC / DEX saves),
3–4 → three-quarters (+5), all blocked by walls → total (can't be targeted). Walls and
closed doors block fully; obstacles cap at their own level (crate, barrel, table, low
wall → half and difficult terrain; boulder, pillar, tree, statue → three-quarters and
impassable); other creatures give half. Area effects measure cover from their origin
point. While aiming, targets show a ½ / ¾ / ✕ shield and a coloured line of sight,
and the tooltip notes the cover bonus. DMs can add `half cover` /
`three-quarters cover` conditions for cover the map doesn't show.

**Player rolls** (`ui/rollWindow.js`) — when a player confirms targets, a roll window
opens: roll to hit (two d20s with advantage/disadvantage), the room answers HIT / MISS /
CRITICAL without revealing AC (`check` message → `checkAttack`), then roll damage for
the hits (crits double the dice) and Strike. Save spells, auto-hit spells and heals are
a single damage/healing roll; targets' saves are rolled for them. The window can be
cancelled only before the first die is rolled. The DM's rolls stay instant.

**Action line format** (tokens, NPCs, manual characters):
`Name | melee/ranged/spell/save:dex/heal/auto | to-hit or DC | dice type | range ft | area | flags`
where dice type may list several damages in one hit (`1d8+3 piercing, 2d6 fire`: rolled and logged
by type, applied as one amount), area is a radius (`20`) or size and shape (`15 cone`, `100 line`, `10 cube`), and
flags are `bonus`, `slot:N`, `pact`, `targets:N`, `nohalf`, `conc`, `up:1d6` (extra dice
per slot level above the spell's), `up:target` (extra target per level), `thrown:N` (a melee weapon that can also be thrown
N ft), `cond:<name>`
(applies that condition on a hit, a failed save, or to every target of an `auto`
effect; repeatable, any name — e.g. `cond:prone`, `cond:outlined`), `loh` (heals from the
Lay on Hands pool; the amount is chosen when used). D&D Beyond
imports fill in shapes, concentration, upcasting and darkvision. Spells with several
shots (darts, rays, comets…) get their count and `up:target` from the description
("three … comets", "one more comet for each slot level above 1st").

**Test mode** (DM, Battle tab, `store.js`) — 🧪 Test swaps the Battle tab onto a throwaway copy of the
room: terrain, tokens, fights, dice rolls, log and stats all work, but no op is sent, players see
nothing, and End test (or a reload) discards it. Other tabs keep showing and changing the real room,
which goes on receiving everyone's ops in the background. Custom monsters and room settings are
kept for real; saved maps can't be changed from a test. *Fight here* ends the test.

**Removing hits** — the DM can remove an attack, spell or heal from the log (✕, Battle and Journal
tabs; `log.remove`), with the deaths and concentration checks it logged. Its log entry keeps what it
added to the stats, dice luck and encounter (`undo`, never sent to players), which is taken back
out, the biggest hit included. HP, conditions and the adventure log are left alone.

**Custom monsters** (section `monsters`, DM only, never sent to players) — ＋ Custom on the Battle
or Dungeon tab makes a stat block, optionally starting from another monster. It joins the monster
list on both tabs (`monster.upsert`), where its ✎ edits or deletes it. Tokens are copies: later
changes to the list leave placed ones alone. Players who may edit the map can place a custom
monster but don't keep a list.

**Hexcrawl** — flat/pointy hex grid, terrain + icon + label painting, per-hex public
and DM notes, map-image upload with size/offset/scale alignment, fog of war, party
marker travel (distance in hexes and miles, auto-reveal, logged to the adventure log),
day counter. *Travel votes*: players propose a destination (Travel tab → Propose travel,
or a hex's "Propose travel here"); the proposer agrees automatically and the party sets off
once every player with a living character agrees. The room works out the route on the
unfogged map. The DM can travel immediately, cancel the vote, or put a hex to a vote; a
DM move clears any open vote. DM-placed paths (`core/hexPaths.js`): drag across hexes to lay roads and
trails (right-drag removes); each hex's `path` lists the neighbors it connects to. They
draw over terrain and under icons, never replacing either. The party takes the quickest
route, and steps along a path are 25% faster (cost 0.8), which the route preview,
distance/days tooltip and travel log reflect.
*Caravan*: one DM-placed 🐪 marker (`hex.caravan`, op `hex.moveCaravan`, `to: null`
removes it), placed or moved with the Caravan tool, a hex's "Caravan here" or by dragging it
in Inspect mode. It does not travel with the party or reveal fog. Players see it only while
its hex is revealed.

**Dungeon** (`core/dungeon.js`, `views/dungeon.js`, state section `dungeon`) — one room or
hallway at a time, on a battle-map grid whose outer ring is wall. Each location has one to four
exits, at most one per wall (north, east, south, west); an exit opens one ring cell and leads to
another location, or out of the dungeon (`to: null`). Exits come in pairs (A's north exit to B is
B's south exit to A); the reducer never removes a location's last exit, nor a location whose
removal would leave a neighbour without one. A red arrow just past each doorway leads the party
on; players see only doorways they've seen and can only travel through those.
*Movement*: inside a location each player walks their own character (click it, then a square:
pathing as on the battle map; walls the player hasn't seen stop the walk in the reducer). The
whole party goes through a doorway together, which takes one 10-minute exploration turn
(`dungeon.turn`). Through a doorway into a location the party has already
been in, any player with a living character just leads the way. Leaving the dungeon, or heading
into a location none of them has entered, is put to a vote instead (`dungeon.vote`, state
`dungeon.vote`): the proposer agrees, and the party goes once every player with a living
character agrees, as with Hexcrawl travel. The vote shows in the map's top-right corner and on its
arrow; it lapses when the party moves anyway. The DM never votes: their arrow clicks move the
party at once, and "Go now" skips a vote in progress. The DM can pass turns (+10 min, +1 hour) and move the party anywhere.
*Light*: locations are dark (or dim / bright, per location). Torches (🔥 button, or `T`) shed
bright light 20 ft and dim light 20 ft more, burn 60 minutes (six turns) and come out of the
character's pack (an inventory item named Torch); a torch put out keeps its minutes. The DM can
hand out a torch when the pack is empty. Darkvision works as on the battle map; Torch / Fire /
Light features in a location light it too. Cells the party sees are remembered (`loc.seen`).
*Map* (🗺 button, or `M`): a round map of every remembered cell, laid out where each location sits
(`gx`, `gy`; a location created off a doorway is placed against it); unexplored is black.
*What players get* (`redactDungeon`): only locations they've been in or seen into; unseen cells
blank; no DM notes; monsters only while the party can see their square (hidden ones never);
and the party's current vision (`vis`), since they can't work it out without the unseen map.
Dungeon ops reach players as the room's redacted result (`dungeon.sync` or the section), never
as the op itself. Remembered cells show the room as last seen, without its creatures.
*Build* (DM): new entrance rooms, exits (new room / hallway, an existing location with a free
opposite wall, or out of the dungeon), doorway positions, walls / terrain / features, light,
notes, map position, reveal / forget, and monsters (the battle map's whole monster list,
`MONSTER_TOKENS`, and the DM's custom monsters) and the Journal's NPCs. Double-clicking a monster or NPC, or ✎ in the monster
list (Build and Explore), opens the battle map's token editor on it; hovering shows its HP, AC,
conditions and portrait (an NPC's uploaded one, on both maps). *Forget all* (one location) or *Forget the whole dungeon* (`dungeon.reveal`, `all: false`)
makes locations unexplored again: dark, off the players' dungeon map (they get the whole section),
and heading back in needs a vote; what the party sees right now stays seen.
*Hidden traps* (`dungeon.traps`, DM-placed with a name, save ability, DC, and optional damage
dice and type, editable later): players never get an
armed trap. A party character whose walk crosses one stops on it and the party freezes
(`dungeon.pending`: no moves or travel, the DM's included) until the save is settled
(`dungeon.trapSave`): the character's player rolls (d20 + the sheet's save bonus, worked out by the
reducer), or the DM rolls for them or rules pass / fail. A pass: "<Name> noticed a trap!", the
character steps back to the square they came from and the trap is *found*. A fail: "<Name> has
triggered a trap. Nice going!", they stay on it, it is *sprung*, and it deals its damage to the
character (temp HP first; it can knock them out). The damage dice are rolled in the reducer
with `op.rand`, random numbers the sender rolled, since players never see a trap's dice. Everyone gets the notice
(`dungeon.notice`) as a toast; found and sprung traps show to players. Only armed traps go off;
the DM can re-arm one. *Saved dungeons* (section `dungeons`, DM only, never sent to players):
the layout, monsters and traps under a name; loading one starts it fresh (unexplored, traps
armed, the party at the way in, the clock at 0).
*Fight here* copies the current location,
the party (lit torches as 20 ft light) and its monsters onto the Battle tab with dynamic lighting.
*Built-in dungeons* (`maps/dungeons.js`, drawn as text and built by running the dungeon ops):
The Sunken Crypt, seven locations with traps, lit and magically dark areas, water, and hidden
and visible monsters. Loading one (`dungeon.load`, DM only) replaces the dungeon, restarts the
clock and puts the party at its entrance; characters keep their torches.

**Party** — import from D&D Beyond by character link (fetched through the room; the
sheet must be Public) or by uploading/pasting the v5 character JSON; re-sync keeps
live HP and conditions. Cards: HP (damage/heal/temp), AC, speed, initiative, passive
perception, ability scores, clickable spell & pact slots, conditions, death saves,
inspiration, hit dice, Lay on Hands pool, short/long rest, player claiming.
*Short rest*: spend hit dice (each rolls the die + CON modifier, at least 1) — from a
character's card or, for the DM, for the whole party at once; warlocks regain pact slots.
*Long rest*: full HP, half the total hit dice back (min 1), spell slots, Lay on Hands,
death saves reset, concentration ends. Hit dice come from class levels (D&D Beyond imports
carry the dice already spent).

**Journal** — adventure log (session recaps, notes, and automatic events: travel,
days, level-ups, deaths, NPCs met, encounters ended), searchable/filterable combat
log, encounter history (rounds, participants, damage dealt, kills, DM notes), NPC
registry (attitude, location, portrait, secrets, stat block; placed from the Battle tab's Tokens panel or the Dungeon tab's Build panel).

**Stats** — sessions, encounters, rounds, kills, downs, miles, days, dice rolled;
awards (Butcher, Biggest Hit, Field Medic, Grim Reaper, Sharpshooter, Blessed/Cursed
Dice, Nemesis…); leaderboards; a full numbers table; per-player dice luck.

*Clearing* (DM, ✕ on a row; `stats.clear`): wipes a hero's or creature's combat numbers, or a
player's dice luck. The party totals lose its downs and, for a hero, kills; the log and encounters
stay. The Creatures table is shown to the DM only, with a row per
creature per encounter ("Goblin 2" is another goblin in the next fight); hits outside combat are kept
by name alone. It shows 25 rows a page, latest encounter first. Most dangerous foes and Nemesis add up creatures with the same name.

**Dice tray** — build any pool; rolls broadcast to the table and feed the dice-luck
stats; the DM can roll secretly. The *Checks* tab rolls ability checks, saving throws,
skills and initiative for your character (the DM picks any character) with advantage or
disadvantage, adding the sheet's bonuses: skill proficiency and expertise, Jack of All
Trades and flat bonuses come from D&D Beyond imports, or the editor's "Skill proficiencies"
field (characters without them use the ability modifier).

**Gold** — the Inventory shows each character's gold and a party purse. The DM and a
character's player can add, spend (never below 0) or give gold to another character or the
purse; anyone can use the purse. Changes are logged. A character's gold follows its D&D
Beyond sheet until it is changed at the table; after that, re-syncs keep the table's count.
