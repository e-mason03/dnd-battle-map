// ============================================================
// Dice tray — shared rolls everyone sees (and that feed the
// dice-luck stats); the DM can also roll privately
// ============================================================

import { store, onOp, dispatch, isDM, subscribe } from '../store.js';
import { roll, parseDice, rollD20 } from '../core/dice.js';
import { SKILLS, ABILITIES, ABILITY_NAMES, abilityCheckBonus, saveBonus, skillBonus } from '../core/checks.js';
import { fmtMod } from '../core/util.js';
import { h, $ } from './dom.js';

let pool = {};     // sides → count
let mod = 0;
let panel;
let tab = 'dice';  // dice | check
const check = { charId: null, adv: 0, secret: false };

export function mountDice() {
  panel = h('div', { class: 'dice-panel' });
  const btn = h('button', { class: 'dice-fab', title: 'Dice tray', onclick: () => { panel.classList.toggle('open'); renderPanel(); } }, '🎲');
  document.body.append(panel, btn, h('div', { class: 'dice-pops', id: 'dicePops' }));
  subscribe(changed => {
    if (tab === 'check' && panel.classList.contains('open') && (changed.has('party') || changed.has('*'))) renderPanel();
  });
  onOp(op => { if (op.type === 'dice.roll') showRoll(op.by, op.notation, op.rolls, op.total, op.label, op.d20); });
}

function notation() {
  const parts = Object.entries(pool).filter(([, n]) => n > 0).sort((a, b) => a[0] - b[0]).map(([s, n]) => `${n}d${s}`);
  let s = parts.join('+');
  if (mod) s += (mod > 0 ? '+' : '') + mod;
  return s || '1d20';
}

function renderPanel() {
  panel.innerHTML = '';
  const tabBtn = (k, label) => h('button', { class: 'side-tab' + (tab === k ? ' active' : ''), onclick: () => { tab = k; renderPanel(); } }, label);
  panel.append(h('div', { class: 'side-tabs dice-tabs' }, tabBtn('dice', '🎲 Dice'), tabBtn('check', '🎯 Checks')));
  if (tab === 'check') { renderChecks(); return; }
  const input = h('input', { type: 'text', value: notation(), class: 'dice-notation', spellcheck: false });
  const label = h('input', { type: 'text', placeholder: 'What for? (optional)', maxlength: 60 });
  const doRoll = secret => {
    const n = input.value.trim() || '1d20';
    if (!parseDice(n).dice.length) { input.focus(); return; }
    const r = roll(n);
    const rolls = r.rolls.map(x => ({ sides: x.sides, value: x.value }));
    if (secret) showRoll(store.me.name + ' (secret)', n, rolls, r.total, label.value.trim());
    else dispatch({ type: 'dice.roll', notation: n, rolls, total: r.total, label: label.value.trim() });
    pool = {}; mod = 0;
    renderPanel();
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter') doRoll(false); });

  panel.append(
    h('div', { class: 'dice-grid' }, [4, 6, 8, 10, 12, 20, 100].map(s => h('button', {
      class: 'die-btn d' + s,
      title: 'Left-click add · right-click remove',
      onclick: () => { pool[s] = (pool[s] || 0) + 1; renderPanel(); },
      oncontextmenu: e => { e.preventDefault(); pool[s] = Math.max(0, (pool[s] || 0) - 1); renderPanel(); },
    }, h('b', {}, 'd' + s), pool[s] ? h('span', { class: 'count' }, pool[s]) : null))),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: () => { mod--; renderPanel(); } }, '−'),
      h('span', { class: 'mod' }, (mod >= 0 ? '+' : '') + mod),
      h('button', { class: 'btn small', onclick: () => { mod++; renderPanel(); } }, '+'),
      h('button', { class: 'btn small', onclick: () => { pool = {}; mod = 0; renderPanel(); } }, 'Clear')),
    input, label,
    h('div', { class: 'row' },
      h('button', { class: 'btn primary grow', onclick: () => doRoll(false) }, 'Roll for everyone'),
      isDM() ? h('button', { class: 'btn', title: 'Only you see this roll', onclick: () => doRoll(true) }, '🙈 Secret') : null),
    h('div', { class: 'row quick' }, ['1d20', '1d20+5', '2d6', '4d6', '8d6'].map(q =>
      h('button', { class: 'chip', onclick: () => { input.value = q; } }, q))),
  );
}

// ------------------------------------------------------------
// Checks — ability checks, saves, skills and initiative with the
// character's own bonuses added (players: their characters; DM: anyone)
// ------------------------------------------------------------

function checkChars() {
  const all = Object.values(store.state?.party.chars || {}).filter(c => !(c.conditions || []).includes('dead'));
  const mine = isDM() ? all : all.filter(c => c.player === store.me?.name);
  return mine.sort((a, b) => a.name.localeCompare(b.name));
}

function renderChecks() {
  const chars = checkChars();
  if (!chars.length) {
    panel.append(h('p', { class: 'hint' }, isDM()
      ? 'No characters in the party yet.'
      : 'Claim your character on the Party tab ("This is mine") to roll checks with its bonuses.'));
    return;
  }
  const ch = chars.find(c => c.id === check.charId) || chars[0];
  check.charId = ch.id;
  const go = (label, bonus) => rollCheck(ch, label, bonus);

  const advBtn = (v, label) => h('button', { class: 'btn tiny' + (check.adv === v ? ' active' : ''), onclick: () => { check.adv = v; renderPanel(); } }, label);
  const abBtn = (ab, kind) => {
    const bonus = kind === 'save' ? saveBonus(ch, ab) : abilityCheckBonus(ch, ab);
    const label = `${ABILITY_NAMES[ab]} ${kind === 'save' ? 'save' : 'check'}`;
    return h('button', { class: 'chk-btn', title: `${label} (d20 ${fmtMod(bonus)})`, onclick: () => go(label, bonus) },
      h('small', {}, ab.toUpperCase()), h('b', {}, fmtMod(bonus)));
  };
  const skillSel = h('select', { class: 'chk-skill', onchange: e => {
    const k = e.target.value;
    e.target.value = '';
    if (k) go(`${SKILLS[k][0]} check`, skillBonus(ch, k));
  } }, h('option', { value: '' }, 'Skill check…'),
  Object.entries(SKILLS).map(([k, [label, ab]]) => h('option', { value: k },
    `${label} ${fmtMod(skillBonus(ch, k))}${ch.skillProfs?.[k] ? (ch.skillProfs[k] >= 2 ? ' ★★' : ' ★') : ''} (${ab.toUpperCase()})`)));

  panel.append(
    chars.length > 1 ? h('select', { class: 'chk-char', onchange: e => { check.charId = e.target.value; renderPanel(); } },
      chars.map(c => h('option', { value: c.id, selected: c.id === ch.id }, c.name))) : h('b', {}, ch.name),
    h('div', { class: 'row chk-adv' }, advBtn(0, 'Normal'), advBtn(1, 'Advantage'), advBtn(-1, 'Disadvantage')),
    h('small', { class: 'muted' }, 'Ability checks'),
    h('div', { class: 'chk-grid' }, ABILITIES.map(ab => abBtn(ab, 'check'))),
    h('small', { class: 'muted' }, 'Saving throws'),
    h('div', { class: 'chk-grid' }, ABILITIES.map(ab => abBtn(ab, 'save'))),
    skillSel,
    h('div', { class: 'row' },
      h('button', { class: 'btn small grow', onclick: () => go('Initiative', ch.initBonus || 0) }, `Initiative ${fmtMod(ch.initBonus || 0)}`),
      isDM() ? h('label', { class: 'check', title: 'Only you see the roll' }, h('input', { type: 'checkbox', checked: check.secret, onchange: e => { check.secret = e.target.checked; } }), '🙈 Secret') : null),
    ch.skillProfs ? null : h('p', { class: 'hint' }, 'Skills use the ability modifier until the sheet lists proficiencies: re-sync from D&D Beyond or set them in ✎ Edit.'),
  );
}

function rollCheck(ch, label, bonus) {
  const d = rollD20(check.adv);
  const rolls = d.rolls.map(value => ({ sides: 20, value }));
  const total = d.value + bonus;
  const n = `1d20${bonus ? fmtMod(bonus) : ''}${check.adv > 0 ? ' (adv)' : check.adv < 0 ? ' (dis)' : ''}`;
  const what = `${ch.name}: ${label}`;
  if (isDM() && check.secret) showRoll(store.me.name + ' (secret)', n, rolls, total, what, d.value);
  else dispatch({ type: 'dice.roll', notation: n, rolls, total, label: what, d20: d.value });
}

function showRoll(by, n, rolls, total, label, kept) {
  const box = $('#dicePops');
  if (!box) return;
  // The d20 that counts (with advantage the kept one) decides the crit / fumble glow
  const d20 = kept ?? (rolls.length === 1 && rolls[0].sides === 20 ? rolls[0].value : null);
  const totalEl = h('b', { class: 'total rolling' }, '?');
  const card = h('div', { class: 'dice-pop' + (d20 === 20 ? ' crit' : d20 === 1 ? ' fumble' : '') },
    h('div', { class: 'who' }, by, label ? h('span', { class: 'muted' }, ` · ${label}`) : null),
    h('div', { class: 'dice-row' }, rolls.slice(0, 12).map(r => h('span', { class: 'die d' + r.sides + (r.value === r.sides ? ' max' : r.value === 1 ? ' min' : '') }, r.value)), rolls.length > 12 ? '…' : null),
    h('div', { class: 'result' }, h('small', {}, n), totalEl));
  box.prepend(card);
  let ticks = 0;
  const maxGuess = Math.max(2, rolls.reduce((s, r) => s + r.sides, 0));
  const iv = setInterval(() => {
    totalEl.textContent = 1 + Math.floor(Math.random() * maxGuess);
    if (++ticks > 10) { clearInterval(iv); totalEl.textContent = total; totalEl.classList.remove('rolling'); }
  }, 50);
  setTimeout(() => card.classList.add('out'), 5200);
  setTimeout(() => card.remove(), 5600);
  while (box.children.length > 4) box.lastChild.remove();
}
