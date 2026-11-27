// Agent City 3D: page wiring. Loads the data, starts the scene, runs the controls and cards.
import { loadAgentCity, visibleSet } from './data.js';
import { createScene, applyVisibility, flyToLayer, flyToNode, orbitHome, track } from './scene.js';

const $ = s => document.querySelector(s);
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const safeUrl = u => /^https:\/\/[a-z0-9.-]+(\/|$)/i.test(u || '') ? u : '';

const state = { filter: 'both', hidden: new Set(), city: null, focus: 'overview' };

function status(t) { const el = $('#status'); el.textContent = t; el.hidden = !t; }

function cardHtml(n) {
  const L = state.city.layersById[n.layer];
  const src = n.source || {};
  const url = safeUrl(src.url);
  const links = state.city.links.filter(l => l.a === n || l.b === n);
  return `
    <div class="card-top"><span class="dot" style="background:${esc(L.color)}"></span>${esc(L.name)} · ${n.owner === 'mine' ? 'Yours' : 'Public'}</div>
    <h3>${esc(n.name)}</h3>
    ${n.platform ? `<div class="meta">On ${esc(n.platform)}</div>` : ''}
    ${n.address ? `<div class="meta">${esc(n.address)}</div>` : ''}
    <p>${esc(n.does)}</p>
    ${n.abstract ? `<p class="note">No street address, so it's drawn in a ring ${n.altitude < 0 ? 'under' : 'above'} home.</p>` : ''}
    ${links.length ? `<ul class="links">${links.map(l => `<li><span class="lk ${esc(l.owner)}"></span>${esc(l.label)}${l.when ? ` <span class="when">${esc(l.when)}</span>` : ''}</li>`).join('')}</ul>` : ''}
    <div class="src">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(src.label)}</a>` : esc(src.label || '')}${src.checked ? ` · checked ${esc(src.checked)}` : ''}</div>`;
}

// The card floats beside its node and follows it as the camera moves. On phones it docks at the bottom.
function openCard(n) {
  if (!n) { closeCard(); return; }
  const card = $('#card');
  $('#card-body').innerHTML = cardHtml(n);
  card.hidden = false;
  const docked = () => innerWidth < 760;
  track(n, (x, y) => {
    if (docked() || x == null) { card.classList.add('docked'); card.style.transform = ''; return; }
    card.classList.remove('docked');
    const w = card.offsetWidth, h = card.offsetHeight;
    const left = Math.max(12, Math.min(innerWidth - w - 12, x + 22));
    const top = Math.max(12, Math.min(innerHeight - h - 12, y - h / 2));
    card.style.transform = `translate(${left}px, ${top}px)`;
  });
}
function closeCard() { $('#card').hidden = true; track(null); }

function refresh() {
  const vis = visibleSet(state.city, state.filter, state.hidden);
  applyVisibility(vis, state.hidden);
  renderList(vis);
}

function renderList(vis) {
  const c = state.city;
  const rows = c.layers.map(L => {
    const ns = c.nodes.filter(n => n.layer === L.id && vis.nodes.has(n.id));
    const off = state.hidden.has(L.id);
    return `<div class="lv ${off ? 'off' : ''}">
      <div class="lv-head">
        <button class="fly ${state.focus === L.id ? 'on' : ''}" data-layer="${esc(L.id)}" title="Fly to ${esc(L.name)}"><span class="dot" style="background:${esc(L.color)}"></span>${esc(L.name)} <small>${L.altitude > 0 ? '+' : ''}${L.altitude} m</small></button>
        <label class="tog"><input type="checkbox" data-hide="${esc(L.id)}" ${off ? '' : 'checked'}> Show</label>
      </div>
      <div class="lv-items">${ns.length ? ns.map(n => `<button class="item" data-node="${esc(n.id)}">${esc(n.name)}</button>`).join('') : '<span class="thin">Nothing here for this view</span>'}</div>
    </div>`;
  }).join('');
  const unplaced = c.unplaced.length ? `<p class="note">Couldn't find on the map yet: ${c.unplaced.map(n => esc(n.name)).join(', ')}.</p>` : '';
  $('#layers').innerHTML = rows + unplaced;
}

function markFocus(id) {
  state.focus = id;
  document.querySelectorAll('[data-layer]').forEach(b => b.classList.toggle('on', b.dataset.layer === id));
}

function wire() {
  document.querySelectorAll('[data-filter]').forEach(b => b.addEventListener('click', () => {
    state.filter = b.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach(x => x.setAttribute('aria-pressed', x === b));
    refresh();
  }));
  $('#layers').addEventListener('click', e => {
    const fly = e.target.closest('[data-layer]');
    if (fly) { flyToLayer(fly.dataset.layer); markFocus(fly.dataset.layer); return; }
    const item = e.target.closest('[data-node]');
    if (item) { const n = state.city.byId[item.dataset.node]; flyToNode(n); openCard(n); }
  });
  $('#layers').addEventListener('change', e => {
    const t = e.target.closest('[data-hide]');
    if (!t) return;
    if (t.checked) state.hidden.delete(t.dataset.hide); else state.hidden.add(t.dataset.hide);
    refresh();
  });
  $('#overview').addEventListener('click', () => { flyToLayer('overview'); markFocus('overview'); });
  $('#orbit').addEventListener('click', orbitHome);
  $('#card-close').addEventListener('click', closeCard);
  $('#panel-toggle').addEventListener('click', () => document.body.classList.toggle('panel-open'));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeCard(); });
}

export async function start() {
  try {
    status('Loading the agent layer…');
    state.city = await loadAgentCity('3d/agent-city.json', status);
    status('Loading the 3D map…');
    await createScene($('#map'), state.city, { onSelect: n => openCard(n) });
    wire();
    refresh();
    status('');
    if (!state.city.anchor.located) status('Showing home at an approximate spot; the address lookup didn’t answer.');
    setTimeout(() => flyToLayer('overview'), 600);
  } catch (e) {
    console.error(e);
    const msg = e && e.message ? e.message : String(e);
    status(/^\{/.test(msg) || /webgl/i.test(msg) && msg.length > 200
      ? 'This browser couldn’t start the 3D map. Try another browser, or use the 2D map.'
      : 'Something went wrong: ' + msg);
  }
}
