// LNDg Arc — new core UI (Phase 1). Vanilla ES modules, no build chain.
// - Explicit Save/Cancel editing, blur never saves
// - Keyed incremental refresh (no whole-table rebuild, scroll/focus kept)
// - Desktop table / phone cards from the same state

import { api, IS_MOCK } from './api.js';
import { DirtyStore, FIELD_DEFS, channelFieldValue, validateValue, formatValue } from './edit.js';
import { reconcileList, setText, setHTML } from './reconcile.js';

const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g,
  c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Number(n ?? 0).toLocaleString('en-US');
const fmtSat = n => fmt(Math.round(n ?? 0));

const state = {
  channels: [], summary: new Map(), nodeInfo: null, balances: null,
  forwards: [], lastOk: null, lastError: null, saving: false,
  route: 'dashboard', detailId: null,
  search: '', filter: 'all', sortKey: 'local_ratio', sortDir: 1,
  selected: new Set(),
};
const dirty = new DirtyStore();

if (IS_MOCK) $('#mock-banner').hidden = false;

// ---------- toast / confirm ----------
let toastTimer;
function toast(msg, isError = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, isError ? 6000 : 3000);
}

function confirmDialog(title, bodyHTML) {
  return new Promise(resolve => {
    const dlg = $('#confirm-dialog');
    $('#confirm-title').textContent = title;
    $('#confirm-body').innerHTML = bodyHTML;
    const yes = $('#confirm-yes'), no = $('#confirm-no');
    const done = v => { dlg.close(); yes.onclick = no.onclick = null; resolve(v); };
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
    dlg.oncancel = () => done(false);
    dlg.showModal();
  });
}

// ---------- data ----------
async function refresh(manual = false) {
  if (state.saving) return;
  if (!manual && (dirty.size > 0 || document.hidden)) { renderStatus(); return; }
  try {
    const [ch, ni, sum] = await Promise.all([
      api.get('channels/?is_open=true&limit=100000&format=json'),
      api.get('node_info/?limit=1&format=json'),
      api.get('forwards_summary/?format=json'),
    ]);
    state.channels = ch.results || [];
    state.nodeInfo = ni;
    state.summary = new Map();
    for (const r of (sum.results || [])) {
      const prev = state.summary.get(String(r.chan_id)) || {};
      state.summary.set(String(r.chan_id), { ...prev, ...r });
    }
    if (state.route === 'dashboard' || state.route === 'forwards') {
      const fw = await api.get('forwards/?limit=40&format=json');
      state.forwards = fw.results || [];
    }
    if (state.route === 'balances' || state.route === 'dashboard') {
      const bal = await api.get('balances/?format=json');
      state.balances = bal.data || bal;
    }
    state.lastOk = new Date();
    state.lastError = null;
  } catch (e) {
    state.lastError = e.message; // keep old data, show stale indicator
  }
  renderStatus();
  patchCurrentView();
}

function renderStatus() {
  const el = $('#status-line');
  const parts = [];
  if (state.nodeInfo) {
    parts.push(`${state.nodeInfo.num_active_channels} active · ${state.nodeInfo.num_peers} peers`);
    if (!state.nodeInfo.synced_to_chain) parts.push('⚠ not synced to chain');
  }
  if (dirty.size > 0) parts.push(`${dirty.size} unsaved change(s) — auto-refresh paused`);
  else if (state.lastOk) parts.push(`updated ${state.lastOk.toLocaleTimeString()}`);
  if (state.lastError) parts.push(`⚠ refresh failed: ${state.lastError}`);
  el.textContent = parts.join(' · ');
  el.classList.toggle('stale', !!state.lastError || dirty.size > 0);
}

setInterval(() => refresh(false), 21000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && dirty.size === 0) refresh(false);
});

// ---------- routing ----------
function parseRoute() {
  const hash = location.hash.replace(/^#\//, '') || 'dashboard';
  const [page, arg] = hash.split('/');
  state.route = ['dashboard', 'channels', 'channel', 'rebalancing', 'forwards', 'balances']
    .includes(page) ? page : 'dashboard';
  state.detailId = page === 'channel' ? arg : null;
  document.querySelectorAll('#main-nav a').forEach(a =>
    a.classList.toggle('active',
      a.dataset.route === state.route ||
      (state.route === 'channel' && a.dataset.route === 'channels')));
  renderView();
  refresh(true);
}
window.addEventListener('hashchange', parseRoute);

function patchCurrentView() {
  // Incremental patch only; full render happens on route/filter/sort change.
  if (state.route === 'channels') patchChannelLists();
  else if (state.route === 'dashboard') patchDashboard();
  else if (state.route === 'rebalancing') patchRebalancing();
  else if (state.route === 'channel') patchDetail();
  else if (state.route === 'forwards') renderForwardsTable();
  else if (state.route === 'balances') patchBalances();
}

function renderView() {
  const v = $('#view');
  if (state.route === 'dashboard') v.innerHTML = dashboardHTML(), patchDashboard();
  else if (state.route === 'channels') v.innerHTML = channelsHTML(), bindChannels(), patchChannelLists(true);
  else if (state.route === 'channel') v.innerHTML = detailHTML(), bindDetail();
  else if (state.route === 'rebalancing') v.innerHTML = rebalancingHTML(), patchRebalancing(true);
  else if (state.route === 'forwards') v.innerHTML = '<h2>Forwards</h2><div id="fw-wrap"></div>', renderForwardsTable();
  else if (state.route === 'balances') v.innerHTML = balancesHTML(), bindBalances(), patchBalances();
  renderSaveBar();
}

// ---------- helpers ----------
const byId = id => state.channels.find(c => String(c.chan_id) === String(id));
const localRatio = ch => ch.capacity ? ch.local_balance / ch.capacity : 0;
function summary7(ch) {
  const s = state.summary.get(String(ch.chan_id)) || {};
  return {
    count: s.count_outgoing_7day || 0,
    routed: Math.round((s.sum_outgoing_7day || 0) / 1000),
    earned: Math.round(s.sum_fees_7day || 0),
  };
}
function badges(ch) {
  let b = '';
  if (!ch.is_active) b += '<span class="badge off">inactive</span>';
  if (ch.local_disabled) b += '<span class="badge off">disabled</span>';
  if (!ch.auto_fees) b += '<span class="badge manual">manual fee</span>';
  if (ch.private) b += '<span class="badge">private</span>';
  return b;
}
function balBarHTML(ch) {
  const pct = Math.round(localRatio(ch) * 100);
  return `<div class="bal-bar"><div style="width:${pct}%"></div></div>
    <div class="bal-text">${fmtSat(ch.local_balance)} / ${fmtSat(ch.capacity)} (${pct}% local)</div>`;
}

// ---------- dashboard ----------
function dashboardHTML() {
  return `<h2>Dashboard</h2>
    <div class="cards" id="dash-cards"></div>
    <h3>Recent forwards</h3><div id="dash-fw"></div>`;
}
function patchDashboard() {
  const cards = $('#dash-cards');
  if (!cards) return;
  const chs = state.channels;
  const totalLocal = chs.reduce((s, c) => s + c.local_balance, 0);
  const totalCap = chs.reduce((s, c) => s + c.capacity, 0);
  const earned7 = chs.reduce((s, c) => s + summary7(c).earned, 0);
  const routed7 = chs.reduce((s, c) => s + summary7(c).routed, 0);
  const bal = state.balances || {};
  const ni = state.nodeInfo || {};
  const items = [
    ['Channels', `${ni.num_active_channels ?? chs.filter(c => c.is_active).length} active`,
      `${chs.length} open · ${ni.num_peers ?? '–'} peers`],
    ['Local liquidity', fmtSat(totalLocal) + ' sat',
      `${totalCap ? Math.round(totalLocal / totalCap * 100) : 0}% of ${fmtSat(totalCap)} capacity`],
    ['On-chain', fmtSat(bal.onchain_balance) + ' sat',
      `confirmed ${fmtSat(bal.confirmed_balance)} · limbo ${fmtSat(ni.balance?.limbo)}`],
    ['Earned 7d', fmtSat(earned7) + ' sat', `routed ${fmtSat(routed7)} sat`],
    ['Block', fmt(ni.block?.height), ni.synced_to_chain ? 'synced to chain' : '⚠ not synced'],
    ['LND', esc(ni.version || '–'), IS_MOCK ? 'mock mode' : ''],
  ];
  setHTML(cards, items.map(([l, v, s]) =>
    `<div class="stat-card"><div class="label">${l}</div>
     <div class="value">${v}</div><div class="sub">${s}</div></div>`).join(''));
  const fw = $('#dash-fw');
  if (fw) setHTML(fw, forwardsTableHTML(state.forwards.slice(0, 10)));
}

function forwardsTableHTML(list) {
  if (!list.length) return '<div class="empty">No forwards yet</div>';
  const rows = list.map(f => `<tr>
    <td>${new Date(f.forward_date).toLocaleString()}</td>
    <td>${esc(f.chan_in_alias || f.chan_id_in)} <span class="muted">→</span> ${esc(f.chan_out_alias || f.chan_id_out)}</td>
    <td>${fmtSat(f.amt_out_msat / 1000)}</td>
    <td>${fmt(f.fee)}</td></tr>`).join('');
  return `<table><thead><tr><th>Time</th><th style="text-align:left">In → Out</th>
    <th>Amount (sat)</th><th>Fee (sat)</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function renderForwardsTable() {
  const w = $('#fw-wrap');
  if (w) setHTML(w, forwardsTableHTML(state.forwards));
}

// ---------- channels ----------
function visibleChannels() {
  let list = state.channels.slice();
  const q = state.search.trim().toLowerCase();
  if (q) list = list.filter(c =>
    (c.alias || '').toLowerCase().includes(q) ||
    String(c.chan_id).includes(q) || (c.short_chan_id || '').includes(q));
  if (state.filter === 'active') list = list.filter(c => c.is_active);
  if (state.filter === 'inactive') list = list.filter(c => !c.is_active);
  if (state.filter === 'manual') list = list.filter(c => !c.auto_fees);
  if (state.filter === 'lowlocal') list = list.filter(c => localRatio(c) < 0.2);
  if (state.filter === 'highlocal') list = list.filter(c => localRatio(c) > 0.8);
  const k = state.sortKey, d = state.sortDir;
  const val = c => k === 'alias' ? (c.alias || '').toLowerCase()
    : k === 'local_ratio' ? localRatio(c)
    : k === 'earned7' ? summary7(c).earned
    : k === 'routed7' ? summary7(c).routed
    : c[k] ?? 0;
  list.sort((a, b) => (val(a) < val(b) ? -1 : val(a) > val(b) ? 1 : 0) * d);
  return list;
}

function channelsHTML() {
  const chip = (f, label) =>
    `<button type="button" class="chip ${state.filter === f ? 'active' : ''}" data-filter="${f}">${label}</button>`;
  return `<h2>Channels <span class="muted" id="ch-count"></span></h2>
  <div class="toolbar">
    <input type="search" id="ch-search" placeholder="Search alias / chan_id…" value="${esc(state.search)}">
    ${chip('all', 'All')}${chip('active', 'Active')}${chip('inactive', 'Inactive')}
    ${chip('manual', 'Manual fee')}${chip('lowlocal', 'Low local')}${chip('highlocal', 'High local')}
  </div>
  <div id="bulk-slot"></div>
  <div class="channels-table-wrap"><table id="ch-table"><thead><tr>
    <th style="text-align:left"><input type="checkbox" id="select-all" aria-label="Select all visible"></th>
    <th data-sort="alias" style="text-align:left">Alias</th>
    <th data-sort="local_ratio">Local / Capacity</th>
    <th data-sort="local_fee_rate">oRate</th>
    <th class="hide-phone" data-sort="local_inbound_fee_rate">iRate</th>
    <th class="hide-phone" data-sort="remote_fee_rate">Peer oRate</th>
    <th data-sort="routed7">Routed 7d</th>
    <th data-sort="earned7">Earned 7d</th>
  </tr></thead><tbody id="ch-tbody"></tbody></table></div>
  <div class="channel-cards" id="ch-cards"></div>`;
}

function bindChannels() {
  $('#ch-search').addEventListener('input', e => {
    state.search = e.target.value;
    patchChannelLists(true);
  });
  document.querySelectorAll('[data-filter]').forEach(btn =>
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter;
      document.querySelectorAll('[data-filter]').forEach(b =>
        b.classList.toggle('active', b === btn));
      patchChannelLists(true);
    }));
  document.querySelectorAll('th[data-sort]').forEach(th =>
    th.addEventListener('click', () => {
      const k = th.dataset.sort;
      if (state.sortKey === k) state.sortDir *= -1;
      else { state.sortKey = k; state.sortDir = 1; }
      patchChannelLists(true);
    }));
  $('#select-all').addEventListener('change', e => {
    for (const c of visibleChannels()) {
      e.target.checked ? state.selected.add(String(c.chan_id))
                       : state.selected.delete(String(c.chan_id));
    }
    patchChannelLists(true);
  });
}

function channelRowHTML(ch) {
  return `<td><input type="checkbox" class="ch-select" aria-label="Select ${esc(ch.alias)}"></td>
  <td><a class="alias" href="#/channel/${ch.chan_id}"><span data-cell="alias"></span></a>
      <span data-cell="badges"></span>
      <div class="muted" data-cell="scid"></div></td>
  <td data-cell="bal"></td>
  <td data-cell="orate"></td>
  <td class="hide-phone" data-cell="irate"></td>
  <td class="hide-phone" data-cell="peer"></td>
  <td data-cell="routed"></td>
  <td data-cell="earned"></td>`;
}

function patchChannelRow(el, ch) {
  const cell = n => el.querySelector(`[data-cell="${n}"]`);
  const s7 = summary7(ch);
  setText(cell('alias'), ch.alias || ch.remote_pubkey.slice(0, 12));
  setHTML(cell('badges'), badges(ch));
  setText(cell('scid'), ch.short_chan_id || '');
  setHTML(cell('bal'), balBarHTML(ch));
  setText(cell('orate'), fmt(ch.local_fee_rate));
  setText(cell('irate'), fmt(ch.local_inbound_fee_rate ?? 0));
  setText(cell('peer'), fmt(ch.remote_fee_rate));
  setText(cell('routed'), `${fmtSat(s7.routed)} (${s7.count})`);
  setText(cell('earned'), fmtSat(s7.earned));
  const cb = el.querySelector('.ch-select');
  if (cb) cb.checked = state.selected.has(String(ch.chan_id));
}

function channelCardHTML(ch) {
  return `<div class="row1">
      <a class="alias" href="#/channel/${ch.chan_id}"><span data-cell="alias"></span></a>
      <span class="fee"><span data-cell="orate"></span> <small>ppm oRate</small></span>
    </div>
    <div data-cell="badges"></div>
    <div data-cell="bal"></div>
    <div class="meta">
      <span>peer <b data-cell="peer"></b> ppm</span>
      <span>routed 7d <b data-cell="routed"></b></span>
      <span>earned 7d <b data-cell="earned"></b> sat</span>
      <label><input type="checkbox" class="ch-select"> select</label>
    </div>`;
}

function patchChannelCard(el, ch) {
  const cell = n => el.querySelector(`[data-cell="${n}"]`);
  const s7 = summary7(ch);
  setText(cell('alias'), ch.alias || ch.remote_pubkey.slice(0, 12));
  setHTML(cell('badges'), badges(ch));
  setHTML(cell('bal'), balBarHTML(ch));
  setText(cell('orate'), fmt(ch.local_fee_rate));
  setText(cell('peer'), fmt(ch.remote_fee_rate));
  setText(cell('routed'), fmtSat(s7.routed));
  setText(cell('earned'), fmtSat(s7.earned));
  const cb = el.querySelector('.ch-select');
  if (cb) cb.checked = state.selected.has(String(ch.chan_id));
}

function bindSelectCheckbox(el, ch) {
  const cb = el.querySelector('.ch-select');
  if (cb) cb.addEventListener('change', () => {
    cb.checked ? state.selected.add(String(ch.chan_id))
               : state.selected.delete(String(ch.chan_id));
    renderBulkBar();
  });
}

function patchChannelLists(rebuild = false) {
  const tbody = $('#ch-tbody'), cards = $('#ch-cards');
  if (!tbody || !cards) return;
  const list = visibleChannels();
  setText($('#ch-count'), `(${list.length} shown)`);
  if (rebuild) { tbody.innerHTML = ''; cards.innerHTML = ''; }
  reconcileList(tbody, list, c => c.chan_id,
    ch => { const tr = document.createElement('tr');
            tr.innerHTML = channelRowHTML(ch); bindSelectCheckbox(tr, ch);
            patchChannelRow(tr, ch); return tr; },
    patchChannelRow);
  reconcileList(cards, list, c => c.chan_id,
    ch => { const d = document.createElement('div');
            d.className = 'channel-card'; d.innerHTML = channelCardHTML(ch);
            bindSelectCheckbox(d, ch); patchChannelCard(d, ch); return d; },
    patchChannelCard);
  renderBulkBar();
}

function renderBulkBar() {
  const slot = $('#bulk-slot');
  if (!slot) return;
  if (state.selected.size === 0) { slot.innerHTML = ''; return; }
  if (!slot.firstChild) {
    slot.innerHTML = `<div class="bulk-bar">
      <b id="bulk-count"></b>
      <label>Set oRate to
        <input type="number" id="bulk-fee" inputmode="numeric" enterkeyhint="done"
               min="0" max="100000" placeholder="ppm"></label>
      <button type="button" id="bulk-apply" class="primary">Apply to selected</button>
      <button type="button" id="bulk-clear">Clear selection</button>
    </div>`;
    $('#bulk-clear').addEventListener('click', () => {
      state.selected.clear(); patchChannelLists(true);
    });
    $('#bulk-apply').addEventListener('click', applyBulkFee);
  }
  setText($('#bulk-count'), `${state.selected.size} selected`);
}

async function applyBulkFee() {
  const raw = $('#bulk-fee').value;
  const v = validateValue('fee_rate', raw);
  if (!v.ok) { toast(v.error, true); return; }
  const ids = [...state.selected];
  const drastic = ids.map(byId).filter(c => c && c.local_fee_rate > 0 &&
    v.value < c.local_fee_rate * 0.5);
  const ok = await confirmDialog('Bulk fee change',
    `<p>Set oRate to <b>${fmt(v.value)} ppm</b> on <b>${ids.length}</b> channel(s)?</p>` +
    (drastic.length
      ? `<p class="warn">⚠ ${drastic.length} channel(s) would be cut to below half
         their current rate: ${drastic.map(c => esc(c.alias)).join(', ')}</p>` : ''));
  if (!ok) return;
  try {
    const res = await api.post('chanpolicy/bulk/', { chan_ids: ids, fee_rate: v.value });
    const failed = (res.results || []).filter(r => !r.ok);
    if (failed.length) {
      toast(`Bulk: ${res.succeeded} ok, ${failed.length} failed: ` +
        failed.map(f => `${byId(f.chan_id)?.alias || f.chan_id} (${f.error})`).join('; '), true);
    } else {
      toast(`Bulk fee updated on ${res.succeeded} channel(s)`);
      state.selected.clear();
    }
    await refresh(true);
  } catch (e) { toast('Bulk failed: ' + e.message, true); }
}

// ---------- channel detail / edit ----------
const POLICY_FIELDS = ['fee_rate', 'base_fee', 'inbound_fee_rate', 'inbound_base_fee',
  'cltv', 'min_htlc', 'max_htlc'];
const AR_FIELDS = ['ar_amt_target', 'ar_max_cost', 'ar_out_target', 'ar_in_target'];

function editInputHTML(ch, field) {
  const def = FIELD_DEFS[field];
  const entry = dirty.get(String(ch.chan_id), field);
  const value = entry ? entry.value : channelFieldValue(ch, field);
  if (def.type === 'bool') {
    return `<label class="toggle-row">
      <input type="checkbox" data-edit="${field}" data-chan="${ch.chan_id}" ${value ? 'checked' : ''}>
      ${def.label}</label>`;
  }
  return `<div class="edit-field">
    <label for="f-${field}">${def.label}</label>
    <input type="number" id="f-${field}" data-edit="${field}" data-chan="${ch.chan_id}"
      inputmode="${def.type === 'float' ? 'decimal' : 'numeric'}" enterkeyhint="done"
      min="${def.min}" max="${def.max}" step="${def.step}" value="${value}"
      class="${entry ? 'dirty' : ''}">
    <div class="hint">current: ${formatValue(field, channelFieldValue(ch, field))}</div>
  </div>`;
}

function detailHTML() {
  const ch = byId(state.detailId);
  if (!ch) return '<div class="empty">Loading channel…</div>';
  const s7 = summary7(ch);
  return `<p><a href="#/channels">← Channels</a></p>
  <h2>${esc(ch.alias || ch.remote_pubkey.slice(0, 12))}${badges(ch)}</h2>
  <p class="muted">${esc(ch.short_chan_id)} · chan_id ${esc(ch.chan_id)}<br>
    peer ${esc(ch.remote_pubkey)}<br>
    peer oRate ${fmt(ch.remote_fee_rate)} ppm · peer iRate ${fmt(ch.remote_inbound_fee_rate ?? 0)} ppm ·
    routed 7d ${fmtSat(s7.routed)} sat (${s7.count}) · earned 7d ${fmtSat(s7.earned)} sat</p>
  <div style="max-width:520px" data-cell="bal">${balBarHTML(ch)}</div>
  <h3>Fee policy</h3>
  <div class="edit-grid">${POLICY_FIELDS.map(f => editInputHTML(ch, f)).join('')}</div>
  <h3>Auto-rebalance</h3>
  <div class="edit-grid">${AR_FIELDS.map(f => editInputHTML(ch, f)).join('')}</div>
  <div class="edit-grid" style="margin-top:10px">
    ${editInputHTML(ch, 'auto_rebalance')}${editInputHTML(ch, 'auto_fees')}
  </div>
  <p class="muted">Changes are not saved until you press Save (or Enter).
     Esc cancels the field you are editing. Leaving a field never saves.</p>`;
}

function bindDetail() { bindEditInputs($('#view')); }

function patchDetail() {
  const ch = byId(state.detailId);
  if (!ch) { if (state.channels.length) renderView(); return; }
  // Only patch non-editing display bits; never overwrite inputs on refresh.
  const bal = document.querySelector('[data-cell="bal"]');
  if (bal) setHTML(bal, balBarHTML(ch));
  document.querySelectorAll('[data-edit]').forEach(input => {
    const field = input.dataset.edit;
    if (dirty.has(String(ch.chan_id), field)) return;
    if (document.activeElement === input) return;
    const v = channelFieldValue(ch, field);
    if (input.type === 'checkbox') input.checked = !!v;
    else if (Number(input.value) !== Number(v)) input.value = v;
  });
}

// ---------- rebalancing ----------
function rebalancingHTML() {
  return `<h2>Rebalancing</h2>
  <p class="muted">AR targets are edited with the same explicit Save/Cancel bar.
     Auto-refresh pauses while you have unsaved changes.</p>
  <div style="overflow-x:auto"><table><thead><tr>
    <th style="text-align:left">Alias</th><th>Local %</th><th>AR</th>
    <th>Target amt</th><th>Max cost %</th><th>oTarget %</th><th>iTarget %</th>
  </tr></thead><tbody id="rb-tbody"></tbody></table></div>`;
}

function rbInput(ch, field) {
  const def = FIELD_DEFS[field];
  const entry = dirty.get(String(ch.chan_id), field);
  const value = entry ? entry.value : channelFieldValue(ch, field);
  return `<input type="number" data-edit="${field}" data-chan="${ch.chan_id}"
    inputmode="numeric" enterkeyhint="done" min="${def.min}" max="${def.max}"
    step="${def.step}" value="${value}" class="${entry ? 'dirty' : ''}"
    aria-label="${esc(ch.alias)} ${def.label}">`;
}

function patchRebalancing(rebuild = false) {
  const tbody = $('#rb-tbody');
  if (!tbody) return;
  if (rebuild) tbody.innerHTML = '';
  const list = state.channels.slice().sort((a, b) =>
    (a.alias || '').localeCompare(b.alias || ''));
  reconcileList(tbody, list, c => c.chan_id,
    ch => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td><a class="alias" href="#/channel/${ch.chan_id}">${esc(ch.alias)}</a>
          <span data-cell="badges"></span></td>
        <td data-cell="localpct"></td>
        <td><input type="checkbox" data-edit="auto_rebalance" data-chan="${ch.chan_id}"
              aria-label="${esc(ch.alias)} auto-rebalance"></td>
        <td>${rbInput(ch, 'ar_amt_target')}</td>
        <td>${rbInput(ch, 'ar_max_cost')}</td>
        <td>${rbInput(ch, 'ar_out_target')}</td>
        <td>${rbInput(ch, 'ar_in_target')}</td>`;
      bindEditInputs(tr);
      patchRbRow(tr, ch);
      return tr;
    },
    patchRbRow);
}

function patchRbRow(el, ch) {
  setHTML(el.querySelector('[data-cell="badges"]'), badges(ch));
  setText(el.querySelector('[data-cell="localpct"]'),
    Math.round(localRatio(ch) * 100) + '%');
  el.querySelectorAll('[data-edit]').forEach(input => {
    const field = input.dataset.edit;
    if (dirty.has(String(ch.chan_id), field)) return;
    if (document.activeElement === input) return;
    const v = channelFieldValue(ch, field);
    if (input.type === 'checkbox') input.checked = !!v;
    else if (Number(input.value) !== Number(v)) input.value = v;
  });
}

// ---------- balances + invoice ----------
function balancesHTML() {
  return `<h2>Balances</h2>
  <div class="cards" id="bal-cards"></div>
  <h3>Create invoice</h3>
  <div class="edit-grid" style="max-width:640px">
    <div class="edit-field"><label for="inv-value">Amount (sat, 0 = any)</label>
      <input type="number" id="inv-value" inputmode="numeric" min="0" value="0"></div>
    <div class="edit-field"><label for="inv-expiry">Expiry (hours)</label>
      <input type="number" id="inv-expiry" inputmode="numeric" min="1" max="720" value="72">
      <div class="hint">Default 72h (259200s)</div></div>
    <div class="edit-field"><label for="inv-memo">Memo</label>
      <input type="text" id="inv-memo" maxlength="639"></div>
  </div>
  <p><button type="button" id="inv-create" class="primary">Create invoice</button></p>
  <div id="inv-out"></div>`;
}

function patchBalances() {
  const cards = $('#bal-cards');
  if (!cards || !state.balances) return;
  const b = state.balances;
  const items = [
    ['Total', fmtSat(b.total_balance) + ' sat', 'on-chain + off-chain'],
    ['Off-chain (channels)', fmtSat(b.offchain_balance) + ' sat', ''],
    ['On-chain', fmtSat(b.onchain_balance) + ' sat',
      `confirmed ${fmtSat(b.confirmed_balance)} · unconfirmed ${fmtSat(b.unconfirmed_balance)}`],
  ];
  setHTML(cards, items.map(([l, v, s]) =>
    `<div class="stat-card"><div class="label">${l}</div>
     <div class="value">${v}</div><div class="sub">${s}</div></div>`).join(''));
}

function bindBalances() {
  $('#inv-create').addEventListener('click', async () => {
    const value = Number($('#inv-value').value || 0);
    const expiryH = Number($('#inv-expiry').value || 72);
    if (!Number.isInteger(value) || value < 0) { toast('Amount must be a whole number ≥ 0', true); return; }
    if (!(expiryH >= 1 && expiryH <= 720)) { toast('Expiry must be 1..720 hours', true); return; }
    const btn = $('#inv-create');
    btn.disabled = true;
    try {
      const res = await api.post('createinvoice/', {
        value, expiry: Math.round(expiryH * 3600), memo: $('#inv-memo').value || '',
      });
      $('#inv-out').innerHTML =
        `<div class="invoice-out">${esc(res.data)}</div>
         <p><button type="button" id="inv-copy">Copy</button>
         <span class="muted">expires in ${expiryH}h</span></p>`;
      $('#inv-copy').addEventListener('click', async () => {
        try { await navigator.clipboard.writeText(res.data); toast('Invoice copied'); }
        catch { toast('Copy failed — select the text manually', true); }
      });
    } catch (e) { toast('Invoice failed: ' + e.message, true); }
    finally { btn.disabled = false; }
  });
}

// ---------- editing: dirty store <-> inputs <-> save bar ----------
function bindEditInputs(root) {
  root.querySelectorAll('[data-edit]').forEach(input => {
    if (input._bound) return;
    input._bound = true;
    const field = input.dataset.edit;
    const chanId = input.dataset.chan;
    input.addEventListener('input', () => onEditInput(input, chanId, field));
    input.addEventListener('change', () => onEditInput(input, chanId, field));
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); saveAll(); }
      else if (e.key === 'Escape') { e.preventDefault(); cancelField(input, chanId, field); }
    });
  });
}

function onEditInput(input, chanId, field) {
  const ch = byId(chanId);
  if (!ch) return;
  const original = channelFieldValue(ch, field);
  const raw = input.type === 'checkbox' ? input.checked : input.value;
  const v = validateValue(field, raw);
  if (!v.ok) {
    input.classList.add('invalid');
    dirty.set({ chanId, alias: ch.alias, field, original, value: raw });
    dirty.setError(chanId, field, v.error);
  } else {
    input.classList.remove('invalid');
    dirty.set({ chanId, alias: ch.alias, field, original, value: v.value });
  }
  input.classList.toggle('dirty', dirty.has(chanId, field));
  renderSaveBar();
  renderStatus();
}

function cancelField(input, chanId, field) {
  const ch = byId(chanId);
  dirty.remove(chanId, field);
  if (ch) {
    const v = channelFieldValue(ch, field);
    if (input.type === 'checkbox') input.checked = !!v; else input.value = v;
  }
  input.classList.remove('dirty', 'invalid');
  renderSaveBar();
  renderStatus();
}

function cancelAll() {
  dirty.clear();
  document.querySelectorAll('[data-edit]').forEach(input => {
    const ch = byId(input.dataset.chan);
    if (!ch) return;
    const v = channelFieldValue(ch, input.dataset.edit);
    if (input.type === 'checkbox') input.checked = !!v; else input.value = v;
    input.classList.remove('dirty', 'invalid');
  });
  renderSaveBar();
  renderStatus();
}

function renderSaveBar() {
  const bar = $('#save-bar');
  if (dirty.size === 0) { bar.hidden = true; return; }
  bar.hidden = false;
  $('#save-bar-list').innerHTML = dirty.entries().map(e =>
    `<div class="change"><b>${esc(e.alias || e.chanId)}</b> ${esc(e.label)}:
     ${formatValue(e.field, e.original)} <span class="arrow">→</span>
     <b>${formatValue(e.field, e.value)}</b></div>`).join('');
  const errors = dirty.entries().filter(e => e.error).map(e => e.error);
  $('#save-bar-error').textContent = errors.join('\n');
  $('#save-bar-save').disabled = state.saving || errors.length > 0;
  $('#save-bar-save').textContent = state.saving ? 'Saving…' : `Save (${dirty.size})`;
}

async function saveAll() {
  if (dirty.size === 0 || state.saving) return;
  if (dirty.entries().some(e => e.error)) { toast('Fix invalid values first', true); return; }
  const drastic = dirty.drasticCuts();
  if (drastic.length) {
    const ok = await confirmDialog('Large fee cut',
      `<p class="warn">⚠ These fee rates drop to below half their current value:</p>` +
      drastic.map(e => `<p><b>${esc(e.alias)}</b> oRate ${fmt(e.original)} → ${fmt(e.value)} ppm</p>`).join('') +
      '<p>A too-low fee can drain the channel quickly. Continue?</p>');
    if (!ok) return;
  }
  state.saving = true;
  renderSaveBar();
  const failures = [];
  for (const [chanId, entries] of dirty.groupByChannel()) {
    const policy = entries.filter(e => e.kind === 'policy');
    const channel = entries.filter(e => e.kind === 'channel');
    if (policy.length) {
      const body = { chan_id: chanId };
      for (const e of policy) body[e.field] = e.value;
      try {
        await api.post('chanpolicy/', body);
        for (const e of policy) { dirty.markSaved(chanId, e.field, e.value); flashInput(chanId, e.field); }
      } catch (err) {
        for (const e of policy) dirty.setError(chanId, e.field, err.message);
        failures.push(`${entries[0].alias}: ${err.message}`);
      }
    }
    if (channel.length) {
      const body = {};
      for (const e of channel) body[e.field] = e.value;
      try {
        await api.put(`channels/${chanId}/`, body);
        for (const e of channel) { dirty.markSaved(chanId, e.field, e.value); flashInput(chanId, e.field); }
      } catch (err) {
        for (const e of channel) dirty.setError(chanId, e.field, err.message);
        failures.push(`${entries[0].alias}: ${err.message}`);
      }
    }
  }
  state.saving = false;
  renderSaveBar();
  if (failures.length) toast('Some changes failed — kept for retry', true);
  else toast('Saved');
  await refresh(true);
  renderSaveBar();
}

function flashInput(chanId, field) {
  document.querySelectorAll(
    `[data-edit="${field}"][data-chan="${chanId}"]`).forEach(input => {
    input.classList.remove('dirty');
    input.classList.add('saved-flash');
    setTimeout(() => input.classList.remove('saved-flash'), 1600);
  });
}

$('#save-bar-save').addEventListener('click', saveAll);
$('#save-bar-cancel').addEventListener('click', cancelAll);
window.addEventListener('beforeunload', e => {
  if (dirty.size > 0) { e.preventDefault(); e.returnValue = ''; }
});

// ---------- init ----------
parseRoute();
