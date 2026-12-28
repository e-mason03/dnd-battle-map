// ============================================================
// Dungeon view — one room or hallway at a time, lit by the party's
// torches and darkvision. Red arrows over doorways lead on; the 🗺
// button opens a round map of what the party has explored, and the
// 🔥 button lights or puts out your torch. The DM builds the dungeon
// in the Build tab (rooms, hallways, exits, walls, monsters).
// ============================================================

import { store, subscribe, onOp, dispatch, isDM, avatarOf, endTest } from '../store.js';
import { tokenView, travelVoters } from '../core/ops.js';
import {
  DIRS, OPPOSITE, DIR_NAME, STEP, LOCATION_KINDS, DUNGEON_AMBIENT, TORCH_MINUTES,
  exitCell, wallLength, defaultSize, locMap, partyIds, partyPos, dungeonVision, torchOf, torchesCarried, fmtDungeonTime, travelNeedsVote, TRAP_STATES, TRAP_DAMAGE_TYPES, TRAP_MAX_DICE, trapDamage,
} from '../core/dungeon.js';
import { ABILITY_NAMES, saveBonus } from '../core/checks.js';
import { rollD20 } from '../core/dice.js';
import { seenLevel } from '../core/vision.js';
import { parseActionText, npcToken } from '../core/actions.js';
import { TERRAINS, FEATURES, MONSTER_TOKENS, PLAYER_TOKENS } from '../constants.js';
import { uid, escapeHtml } from '../core/util.js';
import { h, $, toast, openModal, confirmDialog, promptDialog, field } from '../ui/dom.js';
import { drawScene, colLabel } from './battleRender.js';
import { reachable, buildPath, cellKey } from './pathing.js';
import { logLine, openCustomMonster, customMonsterTiles, npcRows, openTokenEditor } from './battlePanels.js';
import { createArtCard, tokenTipHtml } from './tokenInfo.js';
import * as fx from './fx.js';
import { PRESET_DUNGEONS, presetDungeonOp } from '../maps/dungeons.js';

const BASE_CELL = 44;
const MAP_SIZE = 230;               // the round dungeon map, px

const ui = {
  cam: { x: 0, y: 0, s: BASE_CELL }, zoom: 1,
  visible: false,
  selected: null,                   // drawn token id: 'd:<charId>' or a monster id
  hover: null,                      // { c, r, x, y, arrow }
  drag: null,
  tool: { mode: 'select' },         // select | paint { cat, value } | place { monster }
  placeHidden: false,
  trap: { name: 'Trap', save: 'dex', dc: 13, damage: '2d10', dmgType: 'piercing' },   // the next hidden trap to place
  viewLoc: null,                    // DM: a location other than the party's, being looked at / built
  preview: false,                   // DM: see it as the players do
  mapOpen: false, mapZoom: 5,
  torchMenu: false,
  panel: null,
};

let canvas, ctx, wrap, tip, artCard, hint, hud, info, voteEl, trapEl, mapEl, mapCanvas, mapCtx, torchMenu, emptyEl, sideEl;
let dirty = true;
let rev = 0;                        // bumps on every dungeon change (ground cache key)
let centeredOn = null;              // location the camera was last fitted to
let view = null;                    // cached vision for the shown location
let reachCache = null;
let sidePending = false;

// ------------------------------------------------------------
// Mount
// ------------------------------------------------------------

export function mountDungeon(root) {
  canvas = h('canvas', { class: 'battle-canvas' });
  ctx = canvas.getContext('2d');
  tip = h('div', { class: 'map-tip' });
  artCard = createArtCard();
  hint = h('div', { class: 'map-hint' });
  hud = h('div', { class: 'dungeon-hud' });
  info = h('div', { class: 'dungeon-info' });
  voteEl = h('div', { class: 'vote-card dungeon-vote', hidden: true });
  trapEl = h('div', { class: 'trap-card', hidden: true });
  mapCanvas = h('canvas', { width: MAP_SIZE, height: MAP_SIZE });
  mapCtx = mapCanvas.getContext('2d');
  mapEl = h('div', { class: 'dmap', hidden: true }, mapCanvas);
  torchMenu = h('div', { class: 'torch-menu', hidden: true });
  emptyEl = h('div', { class: 'dungeon-empty', hidden: true });
  wrap = h('div', { class: 'battle-stage dungeon-stage' }, canvas, hud, info, voteEl, trapEl, mapEl, torchMenu, emptyEl, tip, artCard.el, hint);
  sideEl = h('aside', { class: 'side-panel' });
  root.append(h('div', { class: 'battle-layout' }, wrap, sideEl));

  new ResizeObserver(resize).observe(wrap);
  bindInput();
  sideEl.addEventListener('focusout', () => setTimeout(() => { if (sidePending) buildSide(); }, 0));

  subscribe(changed => {
    if (!store.state || !store.state.dungeon) return;
    if (changed.has('*') || changed.has('dungeon') || changed.has('party')) {
      rev++;
      view = null;
      reachCache = null;
      if (ui.viewLoc && !store.state.dungeon.locations[ui.viewLoc]) ui.viewLoc = null;
      if (ui.selected && !drawTokens(shownLoc()).some(t => t.id === ui.selected)) ui.selected = null;
      fitIfMoved();
      renderHud();
      noticeVote();
      noticeTrap();
      dirty = true;
    }
    if (changed.has('*') || changed.has('dungeon') || changed.has('party') || changed.has('log') || changed.has('meta') || changed.has('monsters') || changed.has('npcs')) buildSide();
  });

  onOp((op, { local }) => {
    if (op.type === 'dungeon.move' && op.path?.length > 1) fx.animateMove(op.charId ? 'd:' + op.charId : op.tokenId, op.path);
    // Other players' moves reach a player as a sync carrying the path
    if (op.type === 'dungeon.sync' && op.move && op.by !== store.me?.name) fx.animateMove(op.move.id, op.move.path);
    if (op.type === 'dungeon.travel' || op.type === 'dungeon.setCurrent' || op.type === 'dungeon.vote') { ui.viewLoc = null; ui.selected = null; }
    dirty = true;
  });

  requestAnimationFrame(loop);
}

export function showDungeon(v) {
  ui.visible = v;
  if (v) { resize(); renderHud(); buildSide(); }
}

let lastFrame = 0;

function loop(t) {
  // Arrows pulse, so redraw ~30 fps while a location is shown; tokens glide at full rate
  const due = dirty || fx.isAnimating() || (shownLoc() && t - lastFrame > 33);
  if (ui.visible && store.state?.dungeon && due) {
    dirty = false;
    lastFrame = t;
    draw();
  }
  requestAnimationFrame(loop);
}

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const w = wrap.clientWidth, hh = wrap.clientHeight;
  if (!w || !hh) return;
  canvas.width = w * dpr;
  canvas.height = hh * dpr;
  canvas.style.width = w + 'px';
  canvas.style.height = hh + 'px';
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  centeredOn = null;
  fitIfMoved();
  dirty = true;
}

// Fit the camera whenever a different location comes into view
function fitIfMoved() {
  const loc = shownLoc();
  if (!loc || !wrap?.clientWidth || centeredOn === loc.id) return;
  centeredOn = loc.id;
  fitView(loc);
}

function fitView(loc = shownLoc()) {
  if (!loc) return;
  const fit = Math.min((wrap.clientWidth - 120) / (loc.width * BASE_CELL), (wrap.clientHeight - 140) / (loc.height * BASE_CELL), 1.4);
  ui.zoom = Math.max(0.25, fit);
  ui.cam.s = BASE_CELL * ui.zoom;
  ui.cam.x = (wrap.clientWidth - loc.width * ui.cam.s) / 2;
  ui.cam.y = (wrap.clientHeight - loc.height * ui.cam.s) / 2 + 20;
  dirty = true;
}

// ------------------------------------------------------------
// What's on screen
// ------------------------------------------------------------

const dungeon = () => store.state.dungeon;
const currentLoc = () => dungeon().locations[dungeon().current] || null;

function shownLoc() {
  if (!store.state?.dungeon) return null;
  const d = dungeon();
  if (isDM() && ui.viewLoc && d.locations[ui.viewLoc]) return d.locations[ui.viewLoc];
  return currentLoc();
}

const isCurrent = loc => !!loc && loc.id === dungeon().current;
const asPlayer = () => !isDM() || ui.preview;
const inLoc = (loc, c, r) => c >= 0 && r >= 0 && c < loc.width && r < loc.height;
const W = () => wrap.clientWidth, H = () => wrap.clientHeight;

const myChars = () => Object.values(store.state.party.chars)
  .filter(ch => isDM() || ch.player === store.me?.name)
  .sort((a, b) => a.name.localeCompare(b.name));
const controls = charId => isDM() || store.state.party.chars[charId]?.player === store.me?.name;

function classType(ch) {
  const cls = (ch?.classes?.[0]?.name || '').toLowerCase();
  return PLAYER_TOKENS.find(p => p.type === cls)?.type || 'fighter';
}

// Tokens to draw in a location: the party (if it's here) and its monsters
function drawTokens(loc) {
  if (!loc) return [];
  const s = store.state;
  const out = [];
  if (isCurrent(loc)) {
    for (const id of partyIds(s)) {
      const p = partyPos(s, id);
      if (p) out.push({ id: 'd:' + id, charId: id, type: classType(s.party.chars[id]), col: p[0], row: p[1], size: 1, side: 'party' });
    }
  }
  for (const t of Object.values(dungeon().tokens)) if (t.loc === loc.id) out.push({ conditions: [], ...t });
  return out;
}

// Per-cell shade level: 0 unexplored, 1 remembered, 2 dim, 3 bright.
// The DM works vision out from the whole map; players get it from the room.
function visionOf(loc) {
  if (view?.loc === loc.id) return view;
  const n = loc.width * loc.height;
  let vis = null;
  if (isCurrent(loc)) {
    if (isDM()) vis = dungeonVision(store.state, loc);
    else if (dungeon().vis?.length === n) vis = Uint8Array.from(dungeon().vis, ch => +ch);
  }
  const levels = new Uint8Array(n);
  for (let i = 0; i < n; i++) levels[i] = vis?.[i] === 2 ? 3 : vis?.[i] === 1 ? 2 : loc.seen[i] === '1' ? 1 : 0;
  view = { loc: loc.id, vis, levels };
  return view;
}

// Can the user see this token now? (party always; monsters only in sight)
function tokenSeen(loc, t) {
  if (t.charId) return true;
  if (!asPlayer()) return true;
  const v = visionOf(loc);
  return !!v.vis && seenLevel(v.vis, loc, t) > 0;
}

// ------------------------------------------------------------
// Drawing
// ------------------------------------------------------------

function draw() {
  const loc = shownLoc();
  ctx.clearRect(0, 0, W(), H());
  ctx.fillStyle = '#05050a';
  ctx.fillRect(0, 0, W(), H());
  if (!loc) { drawMinimap(); return; }

  const toks = drawTokens(loc);
  const tokens = Object.fromEntries(toks.map(t => [t.id, t]));
  const scene = { map: { width: loc.width, height: loc.height, cells: loc.cells, bg: null }, battle: { tokens }, party: store.state.party };
  const v = visionOf(loc);
  const ov = { selectedId: ui.selected };
  addPathPreview(loc, ov);

  drawScene(ctx, W(), H(), {
    state: scene, cam: ui.cam, isDM: isDM(), overlays: ov, settings: { grid: true }, onImage: () => { dirty = true; },
    mapRev: `d${rev}:${loc.id}`,
    vision: { vis: v.levels, alpha: asPlayer() ? [1, 0.8, 0.45] : [0.55, 0.42, 0.2] },
    seen: t => tokenSeen(loc, t),
  });

  if (ui.tool.mode !== 'select' && ui.hover && inLoc(loc, ui.hover.c, ui.hover.r)) {
    ctx.strokeStyle = '#f5a623';
    ctx.lineWidth = 2;
    ctx.strokeRect(ui.hover.c * ui.cam.s + ui.cam.x + 1, ui.hover.r * ui.cam.s + ui.cam.y + 1, ui.cam.s - 2, ui.cam.s - 2);
  }
  drawTraps(loc);
  drawArrows(loc);
  drawMinimap();
}

function addPathPreview(loc, ov) {
  const sel = selectedToken(loc);
  const hv = ui.hover;
  if (!sel?.charId || dungeon().pending || !isCurrent(loc) || !controls(sel.charId) || ui.tool.mode !== 'select' || !hv || hv.arrow || ui.drag?.kind === 'pan') return;
  if (!inLoc(loc, hv.c, hv.r) || (hv.c === sel.col && hv.r === sel.row)) return;
  const rc = reachFor(loc, sel);
  const cost = rc.dist.get(cellKey(hv.c, hv.r));
  ov.pathEnd = [hv.c, hv.r];
  if (cost === undefined) {
    ov.path = [[sel.col, sel.row], [hv.c, hv.r]];
    ov.pathOk = false;
    ov.pathLabel = "Can't get there";
  } else {
    ov.path = buildPath(rc, [sel.col, sel.row], [hv.c, hv.r]);
    ov.pathOk = true;
    ov.pathLabel = `${cost} ft`;
  }
}

// Doorways: a red arrow just past each one, pointing the way on. Players
// only see doorways they've seen. The DM's arrows in a location the party
// isn't in are grey and just show the next location.
function arrowAt(loc, dir) {
  const ex = loc.exits[dir];
  const [c, r] = exitCell(loc, dir, ex.pos);
  const [dx, dy] = STEP[dir];
  return { x: (c + 0.5 + dx * 0.95) * ui.cam.s + ui.cam.x, y: (r + 0.5 + dy * 0.95) * ui.cam.s + ui.cam.y, dx, dy };
}

function arrowHit(loc, mx, my) {
  if (!loc) return null;
  for (const dir of DIRS) {
    if (!loc.exits[dir]) continue;
    const a = arrowAt(loc, dir);
    if (Math.hypot(mx - a.x, my - a.y) <= Math.max(16, ui.cam.s * 0.55)) return dir;
  }
  return null;
}

// Traps: the DM sees every one (armed ones dashed red); players only those
// found or sprung, which their copy carries
function drawTraps(loc) {
  const s = ui.cam.s;
  for (const t of Object.values(dungeon().traps || {})) {
    if (t.loc !== loc.id || (t.state === 'armed' && asPlayer())) continue;
    const x = t.col * s + ui.cam.x, y = t.row * s + ui.cam.y;
    const armed = t.state === 'armed';
    ctx.save();
    ctx.strokeStyle = armed ? 'rgba(255,60,60,0.9)' : 'rgba(255,170,40,0.9)';
    ctx.lineWidth = 2;
    if (armed) ctx.setLineDash([5, 4]);
    ctx.strokeRect(x + 3, y + 3, s - 6, s - 6);
    ctx.setLineDash([]);
    ctx.globalAlpha = armed ? 0.9 : 0.75;
    ctx.fillStyle = '#fff';
    ctx.font = `${Math.round(s * 0.45)}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(t.state === 'sprung' ? '💥' : '⚠️', x + s / 2, y + s / 2);
    ctx.restore();
  }
}

function drawArrows(loc) {
  const live = isCurrent(loc);
  const t = performance.now();
  for (const dir of DIRS) {
    if (!loc.exits[dir]) continue;
    const a = arrowAt(loc, dir);
    const bob = Math.sin(t / 260) * ui.cam.s * 0.08;
    const L = Math.max(16, ui.cam.s * 0.42);
    const hot = ui.hover?.arrow === dir;
    ctx.save();
    ctx.translate(a.x + a.dx * bob, a.y + a.dy * bob);
    ctx.rotate(Math.atan2(a.dy, a.dx));
    ctx.beginPath();
    ctx.moveTo(L, 0);
    ctx.lineTo(-L * 0.1, -L * 0.85);
    ctx.lineTo(-L * 0.1, -L * 0.35);
    ctx.lineTo(-L, -L * 0.35);
    ctx.lineTo(-L, L * 0.35);
    ctx.lineTo(-L * 0.1, L * 0.35);
    ctx.lineTo(-L * 0.1, L * 0.85);
    ctx.closePath();
    ctx.shadowColor = live ? 'rgba(255,40,40,0.9)' : 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = hot ? 22 : 12;
    ctx.fillStyle = live ? (hot ? '#ff4d4d' : '#d62828') : 'rgba(150,150,160,0.8)';
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.lineWidth = 2;
    ctx.strokeStyle = live ? '#ffd6d6' : '#ddd';
    ctx.stroke();
    ctx.restore();
    const v = dungeon().vote;
    if (live && v && v.loc === loc.id && v.dir === dir) {
      ctx.save();
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#fff';
      ctx.font = `${Math.round(L * 0.9)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('🗳', a.x - a.dy * L * 1.5, a.y + a.dx * L * 1.5);   // beside the arrow
      ctx.restore();
    }
  }
}

// ------------------------------------------------------------
// The round dungeon map: every cell the party has seen, laid out where
// it sits in the dungeon. Unexplored is black (the DM sees it faintly).
// ------------------------------------------------------------

const MAP_FLOOR = '#b8ab92', MAP_WALL = '#4a4038', MAP_WATER = '#3d6f99';

function drawMinimap() {
  if (!ui.mapOpen) return;
  const g = mapCtx;
  const d = dungeon();
  g.fillStyle = '#000';
  g.fillRect(0, 0, MAP_SIZE, MAP_SIZE);
  const focus = shownLoc();
  if (!focus) return;
  const k = ui.mapZoom;
  // Centered on the party (or the location being looked at)
  let fx0 = focus.gx + focus.width / 2, fy0 = focus.gy + focus.height / 2;
  if (isCurrent(focus) && d.pos) {
    const ps = partyIds(store.state).map(id => partyPos(store.state, id)).filter(Boolean);
    if (ps.length) { fx0 = focus.gx + ps.reduce((n, p) => n + p[0], 0) / ps.length + 0.5; fy0 = focus.gy + ps.reduce((n, p) => n + p[1], 0) / ps.length + 0.5; }
  }
  const ox = MAP_SIZE / 2 - fx0 * k, oy = MAP_SIZE / 2 - fy0 * k;
  const showAll = !asPlayer();
  for (const loc of Object.values(d.locations)) {
    const lx = ox + loc.gx * k, ly = oy + loc.gy * k;
    if (lx > MAP_SIZE || ly > MAP_SIZE || lx + loc.width * k < 0 || ly + loc.height * k < 0) continue;
    const vis = isCurrent(loc) ? visionOf(loc).vis : null;
    // Whole pixels, so neighbouring cells meet without seams
    const X = c => Math.round(lx + c * k), Y = r => Math.round(ly + r * k);
    for (let r = 0; r < loc.height; r++) {
      for (let c = 0; c < loc.width; c++) {
        const i = r * loc.width + c;
        const seen = loc.seen[i] === '1';
        if (!seen && !showAll) continue;
        const cell = loc.cells[r][c];
        g.globalAlpha = seen ? (vis?.[i] ? 1 : 0.72) : 0.22;
        g.fillStyle = cell.elevation === 4 ? MAP_WALL : cell.terrain === 'water' ? MAP_WATER : MAP_FLOOR;
        g.fillRect(X(c), Y(r), X(c + 1) - X(c), Y(r + 1) - Y(r));
        if (vis?.[i] && cell.elevation !== 4) {
          g.fillStyle = vis[i] === 2 ? 'rgba(255,190,90,0.35)' : 'rgba(255,170,70,0.15)';
          g.fillRect(X(c), Y(r), X(c + 1) - X(c), Y(r + 1) - Y(r));
        }
      }
    }
    g.globalAlpha = 1;
    if (loc.id === focus.id) {
      g.strokeStyle = 'rgba(245,166,35,0.8)';
      g.lineWidth = 1;
      g.strokeRect(lx - 0.5, ly - 0.5, loc.width * k + 1, loc.height * k + 1);
    }
  }
  // Party and the monsters in sight
  const cur = currentLoc();
  if (cur) {
    for (const t of drawTokens(cur)) {
      if (!tokenSeen(cur, t)) continue;
      const p = fx.tokenOffset(t);
      g.fillStyle = t.charId ? '#6ab4f5' : '#f06262';
      g.beginPath();
      g.arc(ox + (cur.gx + p.col + 0.5) * k, oy + (cur.gy + p.row + 0.5) * k, Math.max(2.5, k * 0.45), 0, Math.PI * 2);
      g.fill();
    }
  }
}

// ------------------------------------------------------------
// HUD: map + torch buttons (top left), where & when (top centre)
// ------------------------------------------------------------

// The character the torch button works on: the selected one if it's yours,
// else your only one; null when there's a choice to make
function torchTarget() {
  const sel = ui.selected?.startsWith('d:') ? ui.selected.slice(2) : null;
  if (sel && controls(sel)) return sel;
  const mine = myChars();
  return mine.length === 1 ? mine[0].id : null;
}

function torchLabel(id) {
  const t = torchOf(store.state, id);
  if (t.lit) return `${t.left} min`;
  if (t.left > 0) return `out · ${t.left} min left`;
  const n = torchesCarried(store.state.party.chars[id]);
  return n ? `${n} torch${n === 1 ? '' : 'es'}` : 'no torches';
}

function renderHud() {
  if (!hud || !store.state?.dungeon) return;
  const d = dungeon();
  const loc = shownLoc();
  const mine = myChars();
  const target = torchTarget();
  const anyLit = mine.some(ch => torchOf(store.state, ch.id).lit);
  const lit = target ? torchOf(store.state, target).lit : anyLit;

  hud.innerHTML = '';
  hud.append(...[
    h('button', { class: 'hud-btn' + (ui.mapOpen ? ' on' : ''), title: 'Dungeon map (M)', onclick: toggleMap }, '🗺'),
    h('button', {
      class: 'hud-btn torch' + (lit ? ' lit' : ''), disabled: !mine.length || !d.current,
      title: !mine.length ? 'You have no character in the party' : target ? `${lit ? 'Put out' : 'Light'} ${store.state.party.chars[target].name}'s torch (T)` : 'Torches (T)',
      onclick: torchButton,
    }, '🔥'),
    target ? h('span', { class: 'hud-chip' + (lit ? ' lit' : '') }, torchLabel(target))
      : mine.length > 1 ? h('span', { class: 'hud-chip' + (anyLit ? ' lit' : '') }, `${mine.filter(ch => torchOf(store.state, ch.id).lit).length}/${mine.length} lit`) : null,
  ].filter(Boolean));
  mapEl.hidden = !ui.mapOpen;
  if (ui.torchMenu) renderTorchMenu(); else torchMenu.hidden = true;

  info.innerHTML = '';
  if (loc) {
    const away = isDM() && !isCurrent(loc);
    info.append(...[
      h('b', {}, loc.name),
      h('small', {}, LOCATION_KINDS[loc.kind]),
      h('span', { class: 'sep' }, '·'),
      h('span', { title: `${d.turn} exploration turn${d.turn === 1 ? '' : 's'} of 10 minutes` }, `⏳ Turn ${d.turn} · ${fmtDungeonTime(d.turn)}`),
      away ? h('button', { class: 'btn tiny', onclick: () => { ui.viewLoc = null; centeredOn = null; fitIfMoved(); renderHud(); buildSide(); } }, d.current ? '↩ Back to the party' : 'Stop viewing') : null,
    ].filter(Boolean));
    info.classList.toggle('away', away);
  }
  info.hidden = !loc;
  renderVote();
  renderTrap();
  renderEmpty();
}

function renderEmpty() {
  const d = dungeon();
  const loc = shownLoc();
  emptyEl.innerHTML = '';
  emptyEl.hidden = !!loc;
  if (loc) return;
  const count = Object.keys(d.locations).length;
  if (!count) {
    emptyEl.append(h('div', { class: 'sigil' }, '🕳️'), h('p', {}, isDM()
      ? 'No dungeon yet. Build the first room in the Build tab, or load a ready-made one.'
      : 'The DM hasn\'t built a dungeon yet.'));
    if (isDM()) emptyEl.append(...PRESET_DUNGEONS.map(p => h('button', { class: 'btn primary', onclick: () => loadPreset(p) }, `Load ${p.name}`)));
    return;
  }
  const canLead = isDM() || myChars().some(ch => !(ch.conditions || []).includes('dead'));
  emptyEl.append(h('div', { class: 'sigil' }, '🚪'), h('p', {}, 'The party is outside the dungeon.'));
  if (canLead) emptyEl.append(h('button', { class: 'btn primary', onclick: () => travel(null) }, 'Enter the dungeon'));
}

function toggleMap() {
  ui.mapOpen = !ui.mapOpen;
  renderHud();
  dirty = true;
}

function torchButton() {
  const id = torchTarget();
  if (id) { toggleTorch(id); return; }
  ui.torchMenu = !ui.torchMenu;
  renderHud();
}

function renderTorchMenu() {
  torchMenu.hidden = false;
  torchMenu.innerHTML = '';
  torchMenu.append(h('div', { class: 'section-title' }, 'Torches'),
    ...myChars().map(ch => {
      const t = torchOf(store.state, ch.id);
      return h('div', { class: 'torch-row' },
        h('span', { class: 'grow' }, ch.name, h('small', {}, torchLabel(ch.id))),
        h('button', { class: 'btn tiny' + (t.lit ? ' active' : ''), onclick: () => toggleTorch(ch.id) }, t.lit ? 'Put out' : 'Light'));
    }));
}

function toggleTorch(id) {
  const ch = store.state.party.chars[id];
  const t = torchOf(store.state, id);
  if (!ch) return;
  if (t.lit) { send({ type: 'dungeon.torch', charId: id, lit: false }); return; }
  if (t.left <= 0 && !torchesCarried(ch)) {
    if (!isDM()) { toast(`${ch.name} has no torches. Add a Torch to their inventory.`, true); return; }
    send({ type: 'dungeon.torch', charId: id, lit: true, free: true });
    toast(`${ch.name} had no torch, so you handed them one`);
    return;
  }
  send({ type: 'dungeon.torch', charId: id, lit: true });
}

// Players' torches and travel round-trip through the room (it knows the
// parts of the dungeon they haven't seen); everything else is optimistic
function send(op) {
  dispatch(op, { optimistic: isDM() || op.type === 'dungeon.move' });
}

async function travel(dir) {
  if (frozen()) return;
  const loc = currentLoc();
  if (!loc) { send({ type: 'dungeon.travel' }); return; }
  const ex = loc.exits[dir];
  if (!ex) return;
  // Players put leaving, and heading somewhere new, to the party; the DM just goes
  const vote = !isDM() && travelNeedsVote(dungeon(), dir);
  if (vote && !travelVoters(store.state).includes(store.me?.name)) { toast('Claim a living character in the party to lead it', true); return; }
  if (ex.to === null && !(await confirmDialog(vote ? 'Propose leaving the dungeon? Everyone has to agree.' : 'Lead the party out of the dungeon?', vote ? 'Propose' : 'Leave'))) return;
  if (vote) send({ type: 'dungeon.vote', dir });
  else send({ type: 'dungeon.travel', dir });
}

// The vote on an exit, floating in the top-right corner for everyone
function renderVote() {
  const d = dungeon();
  const v = d.vote;
  voteEl.innerHTML = '';
  voteEl.hidden = !v || v.loc !== d.current;
  if (voteEl.hidden) return;
  const me = store.me?.name;
  const voters = travelVoters(store.state);
  const online = new Set(store.users.map(u => u.name));
  const status = n => v.votes[n] === true ? '✅' : v.votes[n] === false ? '❌' : '⏳';
  const yes = voters.filter(n => v.votes[n] === true).length;
  const mine = v.votes[me];
  const where = v.kind === 'out' ? 'Leave the dungeon' : `Head ${DIR_NAME[v.dir]} into the unknown`;
  const voteOp = o => send({ type: 'dungeon.vote', voteId: v.id, ...o });
  voteEl.append(...[
    h('div', { class: 'vote-head' }, h('b', {}, '🗳 ', where, '?'), h('small', { class: 'muted' }, ` proposed by ${v.by}`)),
    h('div', { class: 'vote-list' }, voters.map(n => h('span', { class: 'vote-who' + (online.has(n) ? ' online' : '') }, status(n), ' ', n))),
    h('small', { class: 'muted' }, `${yes}/${voters.length} agree — the party goes when everyone does.`),
    h('div', { class: 'row' }, ...[
      voters.includes(me) ? h('button', { class: 'btn small good' + (mine === true ? ' active' : ''), disabled: mine === true, onclick: () => voteOp({ agree: true }) }, '👍 Agree') : null,
      voters.includes(me) ? h('button', { class: 'btn small danger' + (mine === false ? ' active' : ''), disabled: mine === false, onclick: () => voteOp({ agree: false }) }, '👎 Not yet') : null,
      isDM() ? h('button', { class: 'btn small primary', title: 'Skip the vote', onclick: () => send({ type: 'dungeon.travel', dir: v.dir }) }, 'Go now') : null,
      isDM() || v.by === me ? h('button', { class: 'btn small', onclick: () => voteOp({ cancel: true }) }, isDM() ? 'Cancel vote' : 'Withdraw') : null,
    ].filter(Boolean)),
  ]);
}

// ---------------- Traps ----------------

// The party can't move while a trap's save is pending
function frozen() {
  const p = dungeon().pending;
  if (!p) return false;
  toast(`The party is frozen until ${store.state.party.chars[p.charId]?.name || 'someone'} rolls the save`, true);
  return true;
}

// The pop-up while the party is frozen: the character on the trap rolls;
// the DM sees the DC and can roll for them or decide it outright
function renderTrap() {
  const d = dungeon();
  const p = d.pending;
  trapEl.innerHTML = '';
  trapEl.hidden = !p;
  if (!p) return;
  const ch = store.state.party.chars[p.charId];
  const trap = d.traps?.[p.trap];
  const name = ch?.name || 'Someone';
  const ability = ABILITY_NAMES[p.save] || 'Dexterity';
  const bonus = ch ? saveBonus(ch, p.save) : 0;
  const roll = () => send({ type: 'dungeon.trapSave', d20: rollD20().value, rand: trapRand() });
  const mine = controls(p.charId) && !isDM();
  trapEl.append(...[
    h('div', { class: 'trap-title' }, '⚠️ Something clicks underfoot…'),
    h('p', {}, mine ? `${name}, make a ${ability} saving throw!` : `${name} must make a ${ability} saving throw.`),
    isDM() && trap ? h('small', { class: 'muted' }, `${trap.name} · DC ${trap.dc} · ${name}'s bonus ${bonus >= 0 ? '+' : ''}${bonus} · ${trapHurt(trap)} on a fail`) : null,
    !mine && !isDM() ? h('small', { class: 'muted' }, 'The party is frozen until they roll.') : null,
    h('div', { class: 'row' }, ...[
      mine ? h('button', { class: 'btn primary', onclick: roll }, `🎲 Roll ${ability} save (${bonus >= 0 ? '+' : ''}${bonus})`) : null,
      isDM() ? h('button', { class: 'btn small', onclick: roll, title: `Roll d20${bonus >= 0 ? '+' : ''}${bonus} for ${name}` }, `🎲 Roll for ${name}`) : null,
      isDM() ? h('button', { class: 'btn small good', onclick: () => send({ type: 'dungeon.trapSave', result: 'pass' }) }, 'Passes') : null,
      isDM() ? h('button', { class: 'btn small danger', onclick: () => send({ type: 'dungeon.trapSave', result: 'fail', rand: trapRand() }) }, 'Fails') : null,
    ].filter(Boolean)),
  ].filter(Boolean));
}

// Random numbers for the trap's damage dice: the roller doesn't know them
// (players never see a trap's dice), so the reducer rolls with these
const trapRand = () => Array.from({ length: TRAP_MAX_DICE }, () => Math.random());
const trapHurt = t => (t.damage ? `${t.damage} ${t.dmgType}` : 'no damage');

let lastNoticeId;   // undefined until the first sync, so loading the page stays quiet
function noticeTrap() {
  const n = dungeon().notice;
  if (n && n.id !== lastNoticeId && lastNoticeId !== undefined) {
    const hurt = n.damage ? ` ${store.state.party.chars[n.charId]?.name || 'They'} takes ${n.damage.amount} ${n.damage.type} damage${n.damage.killed ? ' and dies!' : n.damage.downed ? ' and falls unconscious!' : '.'}` : '';
    toast(`${n.pass ? '⚠️' : '💥'} ${n.text}${hurt}`, !n.pass);
  }
  lastNoticeId = n?.id ?? null;
}

function placeTrap(loc, c, r) {
  const t = ui.trap;
  if (trapDamage(t.damage) === null) { toast(`Damage must be dice like 2d10 or 4d6+2 (at most ${TRAP_MAX_DICE} dice)`, true); return; }
  dispatch({ type: 'dungeon.addTrap', trap: { id: 'trap-' + uid(8), loc: loc.id, col: c, row: r, name: t.name || 'Trap', save: t.save, dc: t.dc, damage: t.damage, dmgType: t.dmgType } });
}

function trapSection(loc) {
  const d = dungeon();
  const t = ui.tool;
  const tr = ui.trap;
  const traps = Object.values(d.traps || {}).filter(x => x.loc === loc.id);
  return [
    h('div', { class: 'section-title' }, 'Hidden traps'),
    h('div', { class: 'row' },
      field('Name', h('input', { type: 'text', value: tr.name, maxlength: 60, oninput: e => { tr.name = e.target.value; } })),
      field('Save', h('select', { onchange: e => { tr.save = e.target.value; } },
        Object.entries(ABILITY_NAMES).map(([k, v]) => h('option', { value: k, selected: tr.save === k }, v.slice(0, 3).toUpperCase())))),
      field('DC', h('input', { type: 'number', value: tr.dc, min: 1, max: 30, style: { width: '64px' }, oninput: e => { tr.dc = +e.target.value || 10; } }))),
    h('div', { class: 'row' },
      field('Damage on a fail', h('input', { type: 'text', value: tr.damage, placeholder: 'e.g. 2d10 (blank: none)', maxlength: 20, oninput: e => { tr.damage = e.target.value; } })),
      field('Type', h('select', { onchange: e => { tr.dmgType = e.target.value; } },
        TRAP_DAMAGE_TYPES.map(k => h('option', { value: k, selected: tr.dmgType === k }, k[0].toUpperCase() + k.slice(1)))))),
    h('button', { class: 'btn wide' + (t.mode === 'trap' ? ' active' : ''), onclick: () => setTool(t.mode === 'trap' ? { mode: 'select' } : { mode: 'trap' }) },
      t.mode === 'trap' ? 'Click a square… (Esc to stop)' : '⚠️ Place a hidden trap'),
    traps.length ? h('div', { class: 'list' }, traps.map(x => h('div', { class: 'roster-row compact' },
      h('span', { class: 'grow' }, x.name, ' ', h('small', {}, `${colLabel(x.col)}${x.row + 1} · ${x.save.toUpperCase()} DC ${x.dc} · ${trapHurt(x)} · ${TRAP_STATES[x.state]}`)),
      h('button', { class: 'icon-btn', title: 'Edit', onclick: () => editTrap(x) }, '✎'),
      x.state !== 'armed' ? h('button', { class: 'icon-btn', title: 'Re-arm (hidden again)', onclick: () => dispatch({ type: 'dungeon.updateTrap', id: x.id, patch: { state: 'armed' } }) }, '↺') : null,
      h('button', { class: 'icon-btn', title: 'Remove', onclick: () => dispatch({ type: 'dungeon.removeTrap', id: x.id }) }, '✕')))) : null,
    h('p', { class: 'hint' }, 'Players never see a trap until it is found. A character who steps on one freezes the party until they roll the save: pass and they spot it and step back; fail and it goes off, dealing its damage.'),
  ];
}

function editTrap(t) {
  const f = {
    name: h('input', { type: 'text', value: t.name, maxlength: 60 }),
    save: h('select', {}, Object.entries(ABILITY_NAMES).map(([k, v]) => h('option', { value: k, selected: t.save === k }, v))),
    dc: h('input', { type: 'number', value: t.dc, min: 1, max: 30 }),
    damage: h('input', { type: 'text', value: t.damage || '', placeholder: 'e.g. 2d10 (blank: none)', maxlength: 20 }),
    dmgType: h('select', {}, TRAP_DAMAGE_TYPES.map(k => h('option', { value: k, selected: t.dmgType === k }, k[0].toUpperCase() + k.slice(1)))),
  };
  openModal({
    title: `⚠️ ${t.name}`,
    body: h('div', { class: 'form-grid' }, field('Name', f.name), field('Save', f.save), field('DC', f.dc), h('span'),
      field('Damage on a fail', f.damage), field('Type', f.dmgType)),
    actions: [{ label: 'Cancel' }, {
      label: 'Save', class: 'primary', onClick: () => {
        if (trapDamage(f.damage.value) === null) { toast(`Damage must be dice like 2d10 or 4d6+2 (at most ${TRAP_MAX_DICE} dice)`, true); return false; }
        dispatch({ type: 'dungeon.updateTrap', id: t.id, patch: { name: f.name.value, save: f.save.value, dc: +f.dc.value, damage: f.damage.value, dmgType: f.dmgType.value } });
      },
    }],
  });
}

// ---------------- Saved dungeons ----------------

function savedSection() {
  const d = dungeon();
  const saves = store.state.dungeons || {};
  const names = Object.keys(saves).sort((a, b) => a.localeCompare(b));
  return [
    h('div', { class: 'section-title' }, 'Saved dungeons'),
    h('button', { class: 'btn wide', disabled: !Object.keys(d.locations).length, onclick: saveDungeon }, '💾 Save this dungeon'),
    ...names.map(n => h('div', { class: 'list-row' },
      h('div', { class: 'grow' }, h('div', {}, n),
        h('small', { class: 'muted' }, `${Object.keys(saves[n].locations).length} locations · ${Object.keys(saves[n].tokens || {}).length} monsters · ${Object.keys(saves[n].traps || {}).length} traps`)),
      h('button', { class: 'btn small', onclick: () => loadSaved(n) }, 'Load'),
      h('button', { class: 'icon-btn', title: 'Delete', onclick: async () => {
        if (await confirmDialog(`Delete the saved dungeon "${n}"?`, 'Delete', true)) dispatch({ type: 'dungeon.deleteSave', name: n });
      } }, '✕'))),
    h('p', { class: 'hint' }, 'Saves the layout, monsters and traps. Loading one starts it fresh: unexplored, traps armed, the party at the way in.'),
  ];
}

async function saveDungeon() {
  const saves = store.state.dungeons || {};
  const name = (await promptDialog('Save dungeon', 'Name', `Dungeon ${Object.keys(saves).length + 1}`))?.trim();
  if (!name) return;
  if (saves[name] && !(await confirmDialog(`Replace the saved dungeon "${name}"?`, 'Replace', true))) return;
  dispatch({ type: 'dungeon.save', name });
  toast(`Saved "${name}"`);
}

async function loadSaved(name) {
  if (Object.keys(dungeon().locations).length
    && !(await confirmDialog(`Load "${name}"? The current dungeon, its monsters and what the party has explored are replaced, and the clock restarts.`, 'Load', true))) return;
  dispatch({ type: 'dungeon.loadSave', name });
  ui.viewLoc = null;
  afterViewChange();
  toast(`${name} loaded: the party is at the entrance`);
}

async function forgetDungeon() {
  if (!(await confirmDialog('Forget the whole dungeon? Every location goes dark and back to unexplored, and the players\' dungeon map is wiped. What the party can see right now stays visible.', 'Forget', true))) return;
  dispatch({ type: 'dungeon.reveal', all: false });
  toast('The party has forgotten the dungeon');
}

let lastVoteId;   // undefined until the first sync, so loading the page stays quiet
function noticeVote() {
  const v = dungeon().vote;
  if (v && v.id !== lastVoteId && lastVoteId !== undefined && v.by !== store.me?.name) {
    toast(`🗳 ${v.by} wants to ${v.kind === 'out' ? 'leave the dungeon' : `head ${DIR_NAME[v.dir]} into the unknown`} — vote on the Dungeon tab`);
  }
  lastVoteId = v?.id ?? null;
}

function setHint(text) {
  hint.textContent = text;
  hint.style.display = text ? 'block' : 'none';
}

// ------------------------------------------------------------
// Input
// ------------------------------------------------------------

let spaceHeld = false;
let paintBuffer = [];
let paintTimer = null;

function screenToCell(mx, my) {
  const x = (mx - ui.cam.x) / ui.cam.s, y = (my - ui.cam.y) / ui.cam.s;
  return { c: Math.floor(x), r: Math.floor(y), x, y };
}

function tokenAt(loc, c, r) {
  return drawTokens(loc).filter(t => tokenSeen(loc, t)).find(t => c >= t.col && c < t.col + (t.size || 1) && r >= t.row && r < t.row + (t.size || 1)) || null;
}

function selectedToken(loc) {
  return ui.selected ? drawTokens(loc).find(t => t.id === ui.selected) || null : null;
}

function reachFor(loc, sel) {
  const key = `${loc.id}:${sel.id}:${sel.col},${sel.row}:${rev}`;
  if (reachCache?.key === key) return reachCache;
  const blockers = new Map();
  for (const t of drawTokens(loc)) {
    if (t.id === sel.id || !tokenSeen(loc, t) || (t.conditions || []).includes('dead')) continue;
    blockers.set(cellKey(t.col, t.row), t.charId ? 'ally' : 'enemy');
  }
  reachCache = { key, ...reachable(locMap(loc), [sel.col, sel.row], 99999, blockers, 1) };
  return reachCache;
}

function flushPaint() {
  const loc = shownLoc();
  if (paintBuffer.length && loc) dispatch({ type: 'dungeon.paint', loc: loc.id, cells: paintBuffer });
  paintBuffer = [];
  paintTimer = null;
}

function paintAt(loc, c, r, erase) {
  if (!inLoc(loc, c, r)) return;
  const { cat, value } = ui.tool;
  const cell = loc.cells[r][c];
  const patch = { c, r };
  if (cat === 'terrain') { patch.terrain = erase ? 'stone' : value; if (cell.terrain === patch.terrain) return; }
  if (cat === 'elevation') { patch.elevation = erase ? 0 : value; if (cell.elevation === patch.elevation) return; }
  if (cat === 'feature') { patch.feature = erase ? null : value; if (cell.feature === patch.feature) return; }
  if (paintBuffer.some(p => p.c === c && p.r === r)) return;
  paintBuffer.push(patch);
  if (!paintTimer) paintTimer = setTimeout(flushPaint, 120);
}

function bindInput() {
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  canvas.addEventListener('mousedown', e => {
    const loc = shownLoc();
    if (!loc) return;
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const { c, r } = screenToCell(mx, my);
    const pan = extra => { ui.drag = { kind: 'pan', sx: e.clientX, sy: e.clientY, cx: ui.cam.x, cy: ui.cam.y, moved: false, ...extra }; };
    ui.torchMenu = false;
    torchMenu.hidden = true;

    if (e.button === 1 || (e.button === 0 && spaceHeld)) { e.preventDefault(); pan(); return; }
    if (e.button === 2) {
      if (ui.tool.mode === 'paint') { ui.drag = { kind: 'paint', erase: true }; paintAt(loc, c, r, true); return; }
      if (ui.tool.mode === 'place') { setTool({ mode: 'select' }); return; }
      pan();
      return;
    }

    const dir = arrowHit(loc, mx, my);
    if (dir) {
      if (isCurrent(loc)) travel(dir);
      else if (loc.exits[dir].to && dungeon().locations[loc.exits[dir].to]) { ui.viewLoc = loc.exits[dir].to; afterViewChange(); }
      return;
    }
    if (ui.tool.mode === 'paint') { ui.drag = { kind: 'paint' }; paintAt(loc, c, r, false); return; }
    if (ui.tool.mode === 'trap') {
      if (inLoc(loc, c, r)) placeTrap(loc, c, r);
      if (!e.shiftKey) setTool({ mode: 'select' });
      return;
    }
    if (ui.tool.mode === 'place') {
      if (inLoc(loc, c, r)) placeMonster(loc, ui.tool, c, r);
      if (!e.shiftKey) setTool({ mode: 'select' });
      return;
    }

    const t = inLoc(loc, c, r) ? tokenAt(loc, c, r) : null;
    if (t) {
      const mine = t.charId ? controls(t.charId) : isDM();
      ui.selected = t.id;
      if (e.detail === 2 && !t.charId && isDM()) { editMonster(t.id); renderHud(); dirty = true; return; }
      if (mine && isCurrent(loc) || (!t.charId && isDM())) ui.drag = { kind: 'token', id: t.id, sx: e.clientX, sy: e.clientY, moved: false };
      renderHud();
      dirty = true;
      return;
    }
    const sel = selectedToken(loc);
    if (sel?.charId && isCurrent(loc) && controls(sel.charId) && inLoc(loc, c, r)) { moveTo(loc, sel, c, r); return; }
    pan({ deselect: true });
  });

  window.addEventListener('mousemove', e => {
    if (!ui.visible || !store.state?.dungeon) return;
    const loc = shownLoc();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const d = ui.drag;
    if (d?.kind === 'pan') {
      if (Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 3) d.moved = true;
      ui.cam.x = d.cx + (e.clientX - d.sx);
      ui.cam.y = d.cy + (e.clientY - d.sy);
      dirty = true;
      return;
    }
    if (d?.kind === 'token' && Math.abs(e.clientX - d.sx) + Math.abs(e.clientY - d.sy) > 4) d.moved = true;
    const inside = mx >= 0 && my >= 0 && mx <= rect.width && my <= rect.height;
    if (!loc || (!inside && !d)) { if (ui.hover) { ui.hover = null; tip.style.display = 'none'; artCard.hide(); dirty = true; } return; }
    const { c, r, x, y } = screenToCell(mx, my);
    const arrow = arrowHit(loc, mx, my);
    const changed = !ui.hover || ui.hover.c !== c || ui.hover.r !== r || ui.hover.arrow !== arrow;
    ui.hover = { c, r, x, y, arrow };
    if (d?.kind === 'paint' && changed) paintAt(loc, c, r, d.erase);
    if (changed) dirty = true;
    canvas.style.cursor = arrow ? 'pointer' : '';
    updateTip(loc, mx, my);
    artCard.update(mx, my, arrow || (d?.kind === 'token' && d.moved) || !inLoc(loc, c, r) ? null : tokenAt(loc, c, r), W(), H());
    const cd = $('#coordDisplay');
    if (cd) cd.textContent = inLoc(loc, c, r) ? `${loc.name} · ${colLabel(c)}${r + 1}` : '—';
  });

  window.addEventListener('mouseup', () => {
    const d = ui.drag;
    ui.drag = null;
    if (!d) return;
    const loc = shownLoc();
    if (d.kind === 'paint') { flushPaint(); return; }
    if (d.kind === 'pan' && !d.moved && d.deselect) { ui.selected = null; renderHud(); }
    if (d.kind === 'token' && d.moved && ui.hover && loc) {
      const { c, r } = ui.hover;
      const t = drawTokens(loc).find(x => x.id === d.id);
      if (t && inLoc(loc, c, r) && (c !== t.col || r !== t.row)) {
        // The DM sets monsters down anywhere; characters walk there
        if (t.charId) moveTo(loc, t, c, r);
        else dispatch({ type: 'dungeon.updateToken', id: t.id, patch: { col: c, row: r } });
      }
    }
    dirty = true;
  });

  canvas.addEventListener('mouseleave', () => { tip.style.display = 'none'; artCard.hide(); });

  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    const old = ui.zoom;
    ui.zoom = Math.max(0.2, Math.min(4, ui.zoom * (e.deltaY > 0 ? 0.9 : 1.1)));
    const k = ui.zoom / old;
    ui.cam.x = mx - k * (mx - ui.cam.x);
    ui.cam.y = my - k * (my - ui.cam.y);
    ui.cam.s = BASE_CELL * ui.zoom;
    dirty = true;
  }, { passive: false });

  mapCanvas.addEventListener('wheel', e => {
    e.preventDefault();
    ui.mapZoom = Math.max(1.5, Math.min(14, ui.mapZoom * (e.deltaY > 0 ? 0.85 : 1.18)));
    dirty = true;
  }, { passive: false });

  document.addEventListener('keydown', e => {
    if (!ui.visible || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName) || document.querySelector('.modal-overlay')) return;
    if (e.key === ' ') { spaceHeld = true; e.preventDefault(); }
    if (e.key === 'Escape') {
      if (ui.tool.mode !== 'select') setTool({ mode: 'select' });
      else { ui.selected = null; ui.torchMenu = false; renderHud(); }
      dirty = true;
    }
    if (e.key.toLowerCase() === 'm') toggleMap();
    if (e.key.toLowerCase() === 't' && myChars().length && dungeon().current) torchButton();
    if ((e.key === 'Delete' || e.key === 'Backspace') && isDM() && ui.selected && !ui.selected.startsWith('d:')) {
      dispatch({ type: 'dungeon.removeToken', id: ui.selected });
      ui.selected = null;
    }
  });
  document.addEventListener('keyup', e => { if (e.key === ' ') spaceHeld = false; });
}

function moveTo(loc, sel, c, r) {
  if (frozen()) return;
  const occ = tokenAt(loc, c, r);
  if (occ && occ.id !== sel.id && !(occ.conditions || []).includes('dead')) return;
  const rc = reachFor(loc, sel);
  const path = rc.dist.has(cellKey(c, r)) ? buildPath(rc, [sel.col, sel.row], [c, r]) : null;
  if (!path) { toast("Can't get there", true); return; }
  send({ type: 'dungeon.move', charId: sel.charId, path });
}

function updateTip(loc, x, y) {
  let html = '';
  const hv = ui.hover;
  if (hv?.arrow) {
    const ex = loc.exits[hv.arrow];
    const to = ex.to && dungeon().locations[ex.to];
    const where = ex.to === null ? 'Out of the dungeon' : to ? escapeHtml(to.name) : 'Unexplored';
    html = `<b>${DIR_NAME[hv.arrow][0].toUpperCase() + DIR_NAME[hv.arrow].slice(1)}</b><br>${where}` +
      (isCurrent(loc) ? '<br><small>Click to lead the party on (10 minutes)</small>' : '<br><small>Click to look there</small>');
  } else if (hv && inLoc(loc, hv.c, hv.r)) {
    const t = tokenAt(loc, hv.c, hv.r);
    if (t) {
      const v = tokenView(store.state, t);
      html = tokenTipHtml(v, isDM() || v.isPC);
      if (t.charId) html += `<br><small>🔥 ${escapeHtml(torchLabel(t.charId))}${v.darkvision ? ` · darkvision ${v.darkvision} ft` : ''}</small>`;
    }
  }
  if (!html) { tip.style.display = 'none'; return; }
  tip.innerHTML = html;
  tip.style.display = 'block';
  tip.style.left = Math.min(x + 16, W() - 200) + 'px';
  tip.style.top = (y + 16) + 'px';
}

function setTool(tool) {
  ui.tool = tool;
  setHint(tool.mode === 'paint' ? 'Drag to paint · right-drag to erase · Esc to stop'
    : tool.mode === 'trap' ? 'Click a square to hide a trap there · shift-click for several · Esc to stop'
    : tool.mode === 'place' ? 'Click to place · shift-click for several · Esc to stop' : '');
  wrap.classList.toggle('painting', tool.mode !== 'select');
  buildSide();
  dirty = true;
}

function afterViewChange() {
  ui.selected = null;
  centeredOn = null;
  view = null;
  fitIfMoved();
  renderHud();
  buildSide();
}

// tool: { monster: a MONSTER_TOKENS type } or { custom: a stat block from the custom-monster dialog }
// or { npc: a Journal NPC's id }
function placeMonster(loc, tool, c, r) {
  if (tool.npc) {
    const n = store.state.npcs[tool.npc];
    if (!n) return;
    const token = npcToken(n, { id: 'dm-' + uid(8), col: c, row: r, hidden: ui.placeHidden });
    if (c + token.size > loc.width || r + token.size > loc.height) { toast("Doesn't fit there", true); return; }
    dispatch({ type: 'dungeon.addToken', token: { ...token, loc: loc.id } });
    return;
  }
  const m = tool.custom || MONSTER_TOKENS.find(x => x.type === tool.monster) || MONSTER_TOKENS[0];
  // Number copies in this location: "Ghoul", "Ghoul 2", "Ghoul 3"…
  const base = (m.name || m.label).replace(/\s+\d+$/, '');
  const isCopy = n => n === base || (n?.startsWith(base + ' ') && /^\d+$/.test(n.slice(base.length + 1)));
  const same = Object.values(dungeon().tokens).filter(t => t.loc === loc.id && isCopy(t.name)).length;
  const size = m.size || 1;
  if (c + size > loc.width || r + size > loc.height) { toast("Doesn't fit there", true); return; }
  dispatch({
    type: 'dungeon.addToken', token: {
      id: 'dm-' + uid(8), loc: loc.id, type: m.type, name: same ? `${base} ${same + 1}` : base, col: c, row: r, size: m.size || 1,
      color: m.color, hp: m.hp, maxHp: m.hp, ac: m.ac, speed: m.speed ?? 30, initBonus: m.initBonus ?? 1, side: m.side || 'enemy', darkvision: m.darkvision || 0,
      actions: parseActionText(m.actions), saves: { ...(m.saves || {}) }, conditions: [], hidden: !!(tool.custom?.hidden ?? ui.placeHidden),
      ...(m.attacksPerAction > 1 && { attacksPerAction: m.attacksPerAction }), ...(m.art && { art: m.art }),
    },
  });
}

// DM: the battle map's token editor, on a dungeon monster
const monsterHost = {
  get: id => dungeon().tokens[id],
  grid: () => dungeon().locations[shownLoc().id],
  others: () => drawTokens(shownLoc()),
  update: (id, patch) => dispatch({ type: 'dungeon.updateToken', id, patch }),
  add: token => dispatch({ type: 'dungeon.addToken', token: { ...token, id: 'dm-' + uid(8) } }),
  remove: id => { dispatch({ type: 'dungeon.removeToken', id }); ui.selected = null; },
};
const editMonster = id => openTokenEditor(id, monsterHost);

// DM: the monsters and NPCs in a location, to select, edit, hide or remove
function monsterList(loc) {
  const monsters = Object.values(dungeon().tokens).filter(x => x.loc === loc.id);
  if (!monsters.length) return null;
  return h('div', { class: 'list' }, monsters.map(m => h('div', { class: 'roster-row compact' + (ui.selected === m.id ? ' selected' : '') },
    h('span', { class: 'grow', onclick: () => { ui.selected = m.id; dirty = true; buildSide(); } }, m.name, ' ',
      h('small', {}, `${m.hp}/${m.maxHp} HP · ${colLabel(m.col)}${m.row + 1}${m.hidden ? ' · hidden' : ''}`)),
    h('button', { class: 'icon-btn', title: 'View / edit stats', onclick: () => editMonster(m.id) }, '✎'),
    h('button', { class: 'icon-btn', title: m.hidden ? 'Show to players' : 'Hide from players', onclick: () => dispatch({ type: 'dungeon.updateToken', id: m.id, patch: { hidden: !m.hidden } }) }, m.hidden ? '🙈' : '👁'),
    h('button', { class: 'icon-btn', title: 'Remove', onclick: () => dispatch({ type: 'dungeon.removeToken', id: m.id }) }, '✕'))));
}

// DM: fight in the current location on the Battle tab — its walls, the
// party where it stands (lit torches carried as light) and its monsters
async function fightHere() {
  const loc = currentLoc();
  if (!loc) return;
  if (!(await confirmDialog(`Replace the battle map with ${loc.name}, the party and its monsters?`, 'Fight here'))) return;
  const s = store.state;
  const tokens = {};
  for (const id of partyIds(s)) {
    const p = partyPos(s, id);
    if (!p) continue;
    const tid = 't-' + uid(8);
    tokens[tid] = { id: tid, charId: id, type: classType(s.party.chars[id]), col: p[0], row: p[1], size: 1, side: 'party', light: torchOf(s, id).lit ? 20 : 0 };
  }
  for (const t of Object.values(dungeon().tokens)) {
    if (t.loc !== loc.id) continue;
    const { loc: _, ...rest } = t;
    const tid = 't-' + uid(8);
    tokens[tid] = { ...rest, id: tid, conditions: t.conditions || [] };
  }
  endTest();   // a test on the Battle tab would hide the fight
  dispatch({ type: 'battle.setMap', map: { width: loc.width, height: loc.height, cells: loc.cells, bg: null, vision: { mode: 'light', ambient: loc.ambient || 'dark' } }, tokens });
  location.hash = '#battle';
}

// ------------------------------------------------------------
// Side panel
// ------------------------------------------------------------

function buildSide() {
  if (!sideEl || !store.state?.dungeon) return;
  const a = document.activeElement;
  if (a && sideEl.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) { sidePending = true; return; }
  sidePending = false;
  if (!ui.panel || (ui.panel === 'build' && !isDM())) ui.panel = isDM() && !Object.keys(dungeon().locations).length ? 'build' : 'explore';
  const keep = sideEl.querySelector('.side-body')?.scrollTop || 0;
  sideEl.innerHTML = '';
  const tabBtn = (k, l) => h('button', { class: 'side-tab' + (ui.panel === k ? ' active' : ''), onclick: () => { ui.panel = k; buildSide(); } }, l);
  const body = h('div', { class: 'side-body' });
  sideEl.append(h('div', { class: 'side-tabs' }, tabBtn('explore', 'Explore'), isDM() ? tabBtn('build', 'Build') : null), body);
  body.append(...(ui.panel === 'build' ? buildPanel() : explorePanel()).filter(Boolean));
  body.scrollTop = keep;
}

function explorePanel() {
  const s = store.state;
  const d = dungeon();
  const loc = currentLoc();
  const out = [];
  out.push(h('div', { class: 'section-title' }, loc ? loc.name : 'Outside the dungeon'));
  if (loc && isDM() && loc.notes) out.push(h('p', { class: 'dungeon-notes' }, loc.notes));
  out.push(h('div', { class: 'dungeon-clock' },
    h('b', {}, `Turn ${d.turn}`), h('span', {}, `${fmtDungeonTime(d.turn)} in the dungeon`),
    isDM() ? h('div', { class: 'row' },
      h('button', { class: 'btn small', title: 'One exploration turn: searching, listening, picking a lock…', onclick: () => dispatch({ type: 'dungeon.advance', n: 1 }) }, '+10 min'),
      h('button', { class: 'btn small', title: 'A short rest: six turns', onclick: () => dispatch({ type: 'dungeon.advance', n: 6, note: 'short rest' }) }, '+1 hour')) : null));

  out.push(h('div', { class: 'section-title' }, 'Party & torches'));
  const ids = partyIds(s);
  if (!ids.length) out.push(h('p', { class: 'hint' }, 'Add characters on the Party tab.'));
  for (const id of ids) {
    const ch = s.party.chars[id];
    const t = torchOf(s, id);
    const pct = t.lit ? t.left / TORCH_MINUTES : 0;
    out.push(h('div', { class: 'roster-row compact' + (ui.selected === 'd:' + id ? ' selected' : '') },
      h('div', { class: 'dot', style: { background: ch.color || '#555' } }, avatarOf(ch) ? h('img', { src: avatarOf(ch), alt: '' }) : ch.name.slice(0, 2)),
      h('div', { class: 'grow', onclick: () => { ui.selected = 'd:' + id; renderHud(); buildSide(); dirty = true; } },
        h('div', {}, ch.name, ch.darkvision ? h('span', { class: 'tag', title: 'Darkvision' }, `👁 ${ch.darkvision} ft`) : null),
        h('small', {}, `🔥 ${torchLabel(id)}`),
        t.lit ? h('div', { class: 'torch-bar' }, h('div', { style: { width: pct * 100 + '%' } })) : null),
      controls(id) && d.current ? h('button', { class: 'btn tiny' + (t.lit ? ' active' : ''), onclick: () => toggleTorch(id) }, t.lit ? 'Put out' : 'Light') : null));
  }
  out.push(h('p', { class: 'hint' }, 'A torch burns for an hour (six turns): bright light 20 ft, dim light 20 ft more. Each trip through a doorway takes one turn. Leaving the dungeon, or going somewhere nobody has been, needs everyone\'s agreement.'));

  if (isDM()) {
    const here = shownLoc();
    const list = here && monsterList(here);
    if (list) out.push(h('div', { class: 'section-title' }, `Monsters & NPCs: ${here.name}`), list, h('p', { class: 'hint' }, 'Double-click one on the map to view or edit its stats.'));
    out.push(h('div', { class: 'section-title' }, 'DM'),
      loc ? h('button', { class: 'btn wide', onclick: fightHere }, '⚔ Fight here (to the Battle tab)') : null,
      Object.keys(d.locations).length ? h('button', { class: 'btn wide', onclick: () => (loc ? dispatch({ type: 'dungeon.setCurrent', loc: null }) : dispatch({ type: 'dungeon.travel' })) }, loc ? '🚪 Take the party out of the dungeon' : '🚪 Take the party in') : null,
      h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: ui.preview, onchange: e => { ui.preview = e.target.checked; view = null; dirty = true; } }), 'Preview as players see it'));
  }

  const recent = s.log.filter(e => e.kind === 'travel' || e.kind === 'torch').slice(-12);
  if (recent.length) out.push(h('div', { class: 'section-title' }, 'Recently'), h('div', { class: 'log-feed short' }, recent.map(logLine)));
  out.push(h('p', { class: 'hint' }, 'Click your character, then a square to walk there. Red arrows lead on. M: map · T: torch.'));
  return out;
}

// ---------------- Build (DM) ----------------

function buildPanel() {
  const d = dungeon();
  const loc = shownLoc();
  const out = [];

  out.push(h('div', { class: 'section-title row-title' }, 'Locations',
    h('button', { class: 'btn tiny', onclick: () => newLocationDialog(null) }, '＋ New entrance room')));
  const list = h('div', { class: 'list' });
  for (const l of Object.values(d.locations).sort((a, b) => a.name.localeCompare(b.name))) {
    list.append(h('div', { class: 'roster-row compact' + (loc?.id === l.id ? ' selected' : '') },
      h('span', { class: 'grow', onclick: () => { ui.viewLoc = l.id === d.current ? null : l.id; afterViewChange(); } },
        l.name, ' ', h('small', {}, LOCATION_KINDS[l.kind] + (l.id === d.current ? ' · party here' : l.visited ? ' · explored' : ''))),
      l.id === d.current ? null : h('button', { class: 'btn tiny', title: 'Move the party here', onclick: () => dispatch({ type: 'dungeon.setCurrent', loc: l.id }) }, '⤓ Party')));
  }
  if (!list.childNodes.length) list.append(h('p', { class: 'hint' }, 'Start with a room that has a way in from outside, then add exits to grow the dungeon.'));
  out.push(list);
  const presets = [...savedSection(),
    Object.keys(d.locations).length ? h('button', { class: 'btn wide danger', onclick: forgetDungeon, title: 'Every location back to unexplored, for everyone' }, '🌑 Forget the whole dungeon') : null,
    h('div', { class: 'section-title' }, 'Built-in dungeons'),
    ...PRESET_DUNGEONS.map(p => h('div', { class: 'list-row' },
      h('div', { class: 'grow' }, h('div', {}, p.name), h('small', { class: 'muted' }, p.description)),
      h('button', { class: 'btn small', onclick: () => loadPreset(p) }, 'Load')))];
  if (!loc) return [...out, ...presets];

  out.push(h('div', { class: 'section-title' }, `Editing: ${loc.name}`),
    h('div', { class: 'row' },
      field('Name', h('input', { type: 'text', value: loc.name, maxlength: 60, onchange: e => updateLoc(loc, { name: e.target.value }) })),
      field('Kind', h('select', { onchange: e => updateLoc(loc, { kind: e.target.value }) },
        Object.entries(LOCATION_KINDS).map(([k, v]) => h('option', { value: k, selected: loc.kind === k }, v))))),
    field('Light', h('select', { onchange: e => updateLoc(loc, { ambient: e.target.value }) },
      Object.entries(DUNGEON_AMBIENT).map(([k, v]) => h('option', { value: k, selected: loc.ambient === k }, v)))),
    field('DM notes', Object.assign(h('textarea', { rows: 3, placeholder: 'Only you see these', onchange: e => updateLoc(loc, { notes: e.target.value }) }), { value: loc.notes || '' })),
    h('small', { class: 'hint' }, `${loc.width} × ${loc.height} squares (${(loc.width - 2) * 5} × ${(loc.height - 2) * 5} ft inside the walls)`));

  out.push(h('div', { class: 'section-title' }, 'Exits'), ...DIRS.map(dir => exitRow(loc, dir)),
    h('p', { class: 'hint' }, 'Every location keeps at least one exit. An exit and the one it leads to are opened and closed together.'));

  const t = ui.tool;
  const isPaint = (cat, v) => t.mode === 'paint' && t.cat === cat && t.value === v;
  const tb = (label, swatch, cat, value, title) => h('button', {
    class: 'tool-btn' + (isPaint(cat, value) ? ' selected' : ''), title: title || label,
    onclick: () => setTool(isPaint(cat, value) ? { mode: 'select' } : { mode: 'paint', cat, value }),
  }, swatch, h('span', {}, label));
  out.push(h('div', { class: 'section-title' }, 'Paint'),
    h('div', { class: 'grid-3' },
      tb('Floor', h('div', { class: 'swatch', style: { background: '#6b6358' } }), 'elevation', 0),
      tb('Wall', h('div', { class: 'swatch', style: { background: '#111', border: '3px solid #222' } }), 'elevation', 4),
      ...['stone', 'dirt', 'wood', 'sand', 'water', 'lava', 'void'].map(k => tb(TERRAINS[k].label, h('div', { class: 'swatch', style: { background: TERRAINS[k].color } }), 'terrain', k)),
      ...Object.entries(FEATURES).map(([k, f]) => tb(f.label, h('div', { class: 'swatch icon' }, f.icon), 'feature', k, f.light ? `${f.label} — sheds light` : f.label))),
    h('p', { class: 'hint' }, 'Right-drag erases. Torch and Fire features light the room; doors block sight.'));

  // The same monsters as the battle map's builder, plus a custom stat block
  const placingNpc = n => t.mode === 'place' && t.npc === n.id;
  out.push(h('div', { class: 'section-title' }, 'NPCs'),
    ...npcRows(n => setTool(placingNpc(n) ? { mode: 'select' } : { mode: 'place', npc: n.id }), placingNpc));
  const placeCustom = custom => setTool({ mode: 'place', custom });
  const placing = type => t.mode === 'place' && t.monster === type;
  out.push(h('div', { class: 'section-title row-title' }, 'Monsters',
      h('button', {
        class: 'btn tiny' + (t.mode === 'place' && t.custom ? ' active' : ''), title: 'Make a monster with your own stats and place it',
        onclick: () => openCustomMonster({ hidden: ui.placeHidden, onPlace: placeCustom }),
      }, '＋ Custom')),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: ui.placeHidden, onchange: e => { ui.placeHidden = e.target.checked; } }), 'Place hidden'),
    h('div', { class: 'grid-3' }, MONSTER_TOKENS.map(m => h('button', {
      class: 'tool-btn' + (placing(m.type) ? ' selected' : ''), title: `${m.label} — ${m.hp} HP, AC ${m.ac}`,
      onclick: () => setTool(placing(m.type) ? { mode: 'select' } : { mode: 'place', monster: m.type }),
    }, h('div', { class: 'token-circle', style: { background: m.color } }, m.abbr), h('span', {}, m.label))),
      customMonsterTiles({
        isPlacing: m => t.mode === 'place' && t.custom?.id === m.id,
        onPick: m => setTool(t.mode === 'place' && t.custom?.id === m.id ? { mode: 'select' } : { mode: 'place', custom: m }),
        dialog: { hidden: ui.placeHidden, onPlace: placeCustom },
      })),
    monsterList(loc),
    h('p', { class: 'hint' }, 'Players see monsters and NPCs only while the party can see their square. Drag to move them; double-click one to view or edit its stats.'),
    ...trapSection(loc));

  out.push(h('div', { class: 'section-title' }, 'Map'),
    h('div', { class: 'row' },
      field('Map X', h('input', { type: 'number', value: loc.gx, onchange: e => updateLoc(loc, { gx: +e.target.value }) })),
      field('Map Y', h('input', { type: 'number', value: loc.gy, onchange: e => updateLoc(loc, { gy: +e.target.value }) }))),
    h('p', { class: 'hint' }, 'Where it sits on the dungeon map. New locations are placed against the doorway they open from.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: () => dispatch({ type: 'dungeon.reveal', loc: loc.id, all: true }) }, 'Reveal all'),
      h('button', { class: 'btn small', title: 'Dark again and unexplored, for everyone', onclick: () => dispatch({ type: 'dungeon.reveal', loc: loc.id, all: false }) }, 'Forget all'),
      h('button', { class: 'btn small danger', disabled: loc.id === d.current, title: loc.id === d.current ? 'The party is here' : '', onclick: () => removeLocation(loc) }, 'Remove')),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: ui.preview, onchange: e => { ui.preview = e.target.checked; view = null; dirty = true; } }), 'Preview as players see it'));
  return [...out, ...presets];
}

async function loadPreset(p) {
  if (Object.keys(dungeon().locations).length
    && !(await confirmDialog(`Load "${p.name}"? The current dungeon, its monsters and what the party has explored are replaced, and the clock restarts.`, 'Load', true))) return;
  dispatch(presetDungeonOp(p));
  ui.viewLoc = null;
  afterViewChange();
  toast(`${p.name} loaded: the party is at the entrance`);
}

const updateLoc = (loc, patch) => dispatch({ type: 'dungeon.updateLocation', loc: loc.id, patch });

function exitRow(loc, dir) {
  const d = dungeon();
  const ex = loc.exits[dir];
  const label = DIR_NAME[dir][0].toUpperCase() + DIR_NAME[dir].slice(1);
  const max = wallLength(loc, dir) - 2;
  if (ex) {
    const to = ex.to && d.locations[ex.to];
    return h('div', { class: 'exit-row' },
      h('b', {}, label), h('span', { class: 'grow' }, '→ ', ex.to === null ? 'out of the dungeon' : to ? to.name : '?'),
      h('input', { type: 'number', min: 1, max, value: ex.pos, title: `Position along the wall (1–${max})`, onchange: e => dispatch({ type: 'dungeon.setExit', loc: loc.id, dir, pos: +e.target.value }) }),
      to ? h('button', { class: 'icon-btn', title: `Look at ${to.name}`, onclick: () => { ui.viewLoc = to.id === d.current ? null : to.id; afterViewChange(); } }, '👁') : null,
      h('button', { class: 'icon-btn', title: 'Close this exit', disabled: Object.keys(loc.exits).length <= 1, onclick: () => dispatch({ type: 'dungeon.setExit', loc: loc.id, dir, remove: true }) }, '✕'));
  }
  const opp = OPPOSITE[dir];
  const targets = Object.values(d.locations).filter(l => l.id !== loc.id && !l.exits[opp]);
  const pick = h('select', {
    onchange: e => {
      const v = e.target.value;
      e.target.value = '';
      if (v === 'room' || v === 'hall') newLocationDialog({ loc, dir, kind: v });
      else if (v === 'out') dispatch({ type: 'dungeon.setExit', loc: loc.id, dir, to: null });
      else if (v) dispatch({ type: 'dungeon.setExit', loc: loc.id, dir, to: v });
    },
  },
  h('option', { value: '' }, '＋ Add exit…'),
  h('option', { value: 'room' }, 'New room'),
  h('option', { value: 'hall' }, 'New hallway'),
  h('option', { value: 'out' }, 'Out of the dungeon'),
  targets.length ? h('optgroup', { label: `Existing (with a free ${DIR_NAME[opp]} wall)` }, targets.map(l => h('option', { value: l.id }, l.name))) : null);
  return h('div', { class: 'exit-row empty' }, h('b', {}, label), pick);
}

// New location, either standalone (with a way in from outside) or opening
// off `from` = { loc, dir, kind }
function newLocationDialog(from) {
  let kind = from?.kind || 'room';
  const size = defaultSize(kind, from?.dir);
  const name = h('input', { type: 'text', maxlength: 60, value: kind === 'hall' ? 'Hallway' : 'Room' });
  const kindSel = h('select', {}, Object.entries(LOCATION_KINDS).map(([k, v]) => h('option', { value: k, selected: k === kind }, v)));
  const w = h('input', { type: 'number', min: 3, max: 60, value: size.width });
  const hh = h('input', { type: 'number', min: 3, max: 60, value: size.height });
  const outside = h('select', {}, ['s', 'n', 'e', 'w'].map(k => h('option', { value: k }, DIR_NAME[k])));
  kindSel.addEventListener('change', () => {
    kind = kindSel.value;
    const sz = defaultSize(kind, from?.dir);
    w.value = sz.width; hh.value = sz.height;
    if (/^(Room|Hallway)$/.test(name.value)) name.value = kind === 'hall' ? 'Hallway' : 'Room';
  });
  openModal({
    title: from ? `New ${kind === 'hall' ? 'hallway' : 'room'} to the ${DIR_NAME[from.dir]} of ${from.loc.name}` : 'New entrance room',
    body: h('div', {},
      h('div', { class: 'row' }, field('Name', name), field('Kind', kindSel)),
      h('div', { class: 'row' }, field('Width (squares)', w), field('Height (squares)', hh)),
      h('p', { class: 'hint' }, 'Sizes include the walls: a 10 × 8 room is 40 × 30 ft inside.'),
      from ? null : field('Way in from outside', outside)),
    actions: [{ label: 'Cancel' }, {
      label: 'Create', class: 'primary', onClick: () => {
        const id = 'loc-' + uid(8);
        dispatch({
          type: 'dungeon.addLocation',
          loc: { id, name: name.value.trim() || LOCATION_KINDS[kind], kind, width: +w.value, height: +hh.value },
          ...(from ? { from: { loc: from.loc.id, dir: from.dir, pos: undefined } } : { outside: outside.value }),
        });
        if (!from && dungeon().current !== id) { ui.viewLoc = id; afterViewChange(); }
      },
    }],
  });
}

async function removeLocation(loc) {
  if (!(await confirmDialog(`Remove ${loc.name}? Its doorways are walled up and its monsters removed.`, 'Remove', true))) return;
  const before = !!dungeon().locations[loc.id];
  dispatch({ type: 'dungeon.removeLocation', loc: loc.id });
  if (before && dungeon().locations[loc.id]) toast('A neighbouring location would be left with no exit — give it another exit first', true);
}
