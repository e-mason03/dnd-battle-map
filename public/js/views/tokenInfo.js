// ============================================================
// What hovering a token shows, on the Battle and Dungeon maps:
// its health line and its portrait card
// ============================================================

import { monsterArt } from '../constants.js';
import { healthLabel } from '../core/ops.js';
import { escapeHtml } from '../core/util.js';
import { h } from '../ui/dom.js';

// Tooltip body for a token view. exact: the user may see its real numbers
export function tokenTipHtml(v, exact) {
  return `<b>${escapeHtml(v.name || '')}</b>${v.hidden ? ' <i>(hidden)</i>' : ''}<br>` +
    (exact && !v.redacted ? `HP ${v.hp}/${v.maxHp}${v.tempHp ? ` (+${v.tempHp})` : ''} · AC ${v.ac ?? '?'}` : healthLabel(v)) +
    (v.conditions?.length ? `<br><small>${v.conditions.map(escapeHtml).join(', ')}</small>` : '');
}

// Monster portrait card (1:2) shown while hovering a token that has art.
// It sits above the cursor so it doesn't cover the stats tooltip below it.
const ART_W = 150, ART_H = 300;

export function createArtCard() {
  const el = h('div', { class: 'art-card' }, h('img', { alt: '' }), h('div', { class: 'art-name' }));
  const hide = () => { el.style.display = 'none'; };
  // Shows token t's portrait by the cursor at (x, y) in a stage of size w × hh
  const update = (x, y, t, w, hh) => {
    const art = monsterArt(t);
    if (!art) { hide(); return; }
    if (el.dataset.url !== art.url) {
      el.dataset.url = art.url;
      el.firstChild.src = art.url;
      el.classList.toggle('scene', art.scene);
    }
    el.lastChild.textContent = t.name;
    let left = x + 16, top = y - ART_H - 12;
    if (top < 8) { left = x - ART_W - 16; top = y - ART_H / 2; }   // no room above: go left of the cursor
    if (left + ART_W > w - 8) left = x - ART_W - 16;
    el.style.left = Math.max(8, left) + 'px';
    el.style.top = Math.max(8, Math.min(top, hh - ART_H - 8)) + 'px';
    el.style.display = 'flex';
  };
  return { el, update, hide };
}
