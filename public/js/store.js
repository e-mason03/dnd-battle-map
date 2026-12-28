// ============================================================
// Client store — the local copy of campaign state plus a tiny
// pub/sub so views re-render when something changes
// ============================================================

import { applyOp, ownsToken } from './core/ops.js';
import { uid } from './core/util.js';

export const store = {
  state: null,
  me: null,           // { name, role }
  session: null,      // { code, token, name, role, roomName }
  users: [],
  connected: false,
};

const listeners = new Set();
const opListeners = new Set();

// fn(changedSections: Set<string>)
export function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
// fn(op, { local }) — for effects/animations that should fire once per op
export function onOp(fn) { opListeners.add(fn); return () => opListeners.delete(fn); }

export function emit(sections) {
  const set = sections instanceof Set ? sections : new Set(sections);
  for (const fn of listeners) {
    try { fn(set); } catch (e) { console.error(e); }
  }
}

// ------------------------------------------------------------
// Test mode (DM, Battle tab): the tab works on a throwaway copy of the room.
// Nothing done there is sent; the room's own state keeps up in the background
// and is what every other tab shows and changes.
// ------------------------------------------------------------

let sandbox = null;    // the copy, while a test is on
let live = null;       // the room's state, while the copy is what's shown

export const testing = () => !!sandbox;         // a test is on
export const inTest = () => !!live;             // …and on screen

// Setup that isn't part of the test: saved for real even from the sandbox
const KEPT_OPS = new Set(['monster.upsert', 'monster.remove', 'room.settings']);
const clone = x => JSON.parse(JSON.stringify(x));

export function startTest() {
  if (sandbox || !isDM()) return;
  sandbox = clone(store.state);
  live = store.state;
  store.state = sandbox;
  emit(['*']);
}

export function endTest() {
  if (!sandbox) return;
  if (live) store.state = live;
  sandbox = live = null;
  emit(['*']);
}

// The Battle tab came on screen, or left it
export function showTest(visible) {
  if (!sandbox || visible === !!live) return;
  if (visible) {
    // Pick up what was prepared on the other tabs meanwhile
    for (const k of ['meta', 'maps', 'npcs', 'monsters']) sandbox[k] = clone(store.state[k]);
    for (const [id, ch] of Object.entries(store.state.party.chars)) sandbox.party.chars[id] ||= clone(ch);
    live = store.state;
    store.state = sandbox;
  } else {
    store.state = live;
    live = null;
  }
  emit(['*']);
}

// The room's messages always go to its own state, on screen or not
export function receiveState(state) {
  if (live) { live = state; return; }
  store.state = state;
  emit(['*']);
}
export function receiveSection(key, value) {
  if (live) { live[key] = value; return; }
  store.state[key] = value;
  emit([key]);
}
export function receiveRemoteOp(op) {
  if (!live) { receiveOp(op, false); return; }
  try { applyOp(live, op); } catch (e) { console.warn('Could not apply op', op.type, e); }
}

export function receiveOp(op, local) {
  let touched;
  try {
    touched = applyOp(store.state, op);
  } catch (e) {
    console.warn('Could not apply op', op.type, e);
    return;
  }
  for (const fn of opListeners) {
    try { fn(op, { local }); } catch (e) { console.error(e); }
  }
  emit(touched);
}

let sender = null;
export function setSender(fn) { sender = fn; }

// Apply locally (optimistic) and send to the room. With optimistic: false
// the op is only sent and its result arrives from the room instead.
export function dispatch(op, { optimistic = true } = {}) {
  op.id ||= uid(8);
  op.ts ||= Date.now();
  op.by = store.me?.name;
  if (live) {
    const kept = KEPT_OPS.has(op.type) && clone(op);
    receiveOp(op, true);
    if (!kept) return;
    applyOp(live, clone(kept));
    sender?.(kept);
    return;
  }
  if (optimistic) receiveOp(op, true);
  sender?.(op);
}

// Room → player: authoritative results of an op the player can't compute
export function receivePatch(p) {
  const s = store.state;
  Object.assign(s.battle.tokens, p.tokens || {});
  Object.assign(s.party.chars, p.chars || {});
  if (p.combat) s.battle.combat = p.combat;
  if (p.stats) s.stats = p.stats;
  if (p.encounters) s.encounters = p.encounters;
  for (const [key, entries] of [['log', p.log], ['adventure', p.adventure]]) {
    for (const e of entries || []) {
      const i = s[key].findIndex(x => x.id === e.id);
      if (i >= 0) s[key][i] = e; else s[key].push(e);
    }
  }
  emit(['battle', 'party', 'stats', 'encounters', 'log', 'adventure']);
}

export const isDM = () => store.me?.role === 'dm';
export const canEdit = () => isDM() || !!store.state?.meta.settings.playersCanEdit;
export const myToken = tok => !!tok && !!store.me && ownsToken(store.state, store.me, tok);

export function fileUrl(id) {
  if (!id || !store.session) return '';
  return `/api/rooms/${store.session.code}/files/${id}?t=${encodeURIComponent(store.session.token)}`;
}

// Avatar source for a creature view: external URL (DDB) or an uploaded room file
export const avatarOf = v => v?.avatar || (v?.avatarFile ? fileUrl(v.avatarFile) : null);
