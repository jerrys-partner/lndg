// JS unit tests: node --test gui/tests/ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DirtyStore, validateValue, channelFieldValue } from '../static/ui/edit.js';
import { reconcileList, setText } from '../static/ui/reconcile.js';

test('dirty: set, revert-to-original clears, group by channel', () => {
  const d = new DirtyStore();
  d.set({ chanId: '1', alias: 'LOOP', field: 'fee_rate', original: 2499, value: 1499 });
  d.set({ chanId: '1', alias: 'LOOP', field: 'base_fee', original: 1000, value: 2000 });
  d.set({ chanId: '2', alias: 'Strike', field: 'fee_rate', original: 2599, value: 2000 });
  assert.equal(d.size, 3);
  assert.equal(d.groupByChannel().size, 2);
  // revert one field to original -> entry gone
  const r = d.set({ chanId: '1', alias: 'LOOP', field: 'base_fee', original: 1000, value: 1000 });
  assert.equal(r, null);
  assert.equal(d.size, 2);
  // original is preserved across repeated edits
  d.set({ chanId: '1', alias: 'LOOP', field: 'fee_rate', original: 1499, value: 999 });
  assert.equal(d.get('1', 'fee_rate').original, 2499);
  assert.equal(d.get('1', 'fee_rate').value, 999);
});

test('dirty: markSaved clears, partial edit keeps remainder', () => {
  const d = new DirtyStore();
  d.set({ chanId: '1', alias: 'LOOP', field: 'fee_rate', original: 2499, value: 1499 });
  d.markSaved('1', 'fee_rate', 1499);
  assert.equal(d.size, 0);
  d.set({ chanId: '1', alias: 'LOOP', field: 'fee_rate', original: 1499, value: 999 });
  d.markSaved('1', 'fee_rate', 1200); // server applied different value
  assert.equal(d.get('1', 'fee_rate').original, 1200);
  assert.equal(d.get('1', 'fee_rate').value, 999);
});

test('dirty: drastic fee cuts detected only below 50%', () => {
  const d = new DirtyStore();
  d.set({ chanId: '1', alias: 'LOOP', field: 'fee_rate', original: 2499, value: 1000 });
  d.set({ chanId: '2', alias: 'Strike', field: 'fee_rate', original: 2599, value: 2000 });
  d.set({ chanId: '3', alias: 'Buda', field: 'fee_rate', original: 0, value: 0 });
  const cuts = d.drasticCuts();
  assert.equal(cuts.length, 1);
  assert.equal(cuts[0].alias, 'LOOP');
});

test('validate: ranges, empty, non-integer, bool', () => {
  assert.equal(validateValue('fee_rate', '1499').value, 1499);
  assert.equal(validateValue('fee_rate', '100001').ok, false);
  assert.equal(validateValue('fee_rate', '-1').ok, false);
  assert.equal(validateValue('fee_rate', '').ok, false);
  assert.equal(validateValue('fee_rate', '12.5').ok, false);
  assert.equal(validateValue('inbound_fee_rate', '-500').ok, true);
  assert.equal(validateValue('inbound_fee_rate', '500').ok, false);
  assert.equal(validateValue('cltv', '17').ok, false);
  assert.equal(validateValue('ar_out_target', '100').ok, true);
  assert.equal(validateValue('ar_out_target', '101').ok, false);
  assert.equal(validateValue('auto_fees', true).value, true);
  assert.equal(validateValue('min_htlc', '0.001').value, 0.001);
});

test('channelFieldValue maps API fields', () => {
  const ch = { local_fee_rate: 2499, local_base_fee: 1000, local_cltv: 40,
    local_min_htlc_msat: 1000, local_max_htlc_msat: 5000000,
    local_inbound_fee_rate: -100, ar_max_cost: 65 };
  assert.equal(channelFieldValue(ch, 'fee_rate'), 2499);
  assert.equal(channelFieldValue(ch, 'min_htlc'), 1);
  assert.equal(channelFieldValue(ch, 'max_htlc'), 5000);
  assert.equal(channelFieldValue(ch, 'ar_max_cost'), 65);
});

// Minimal fake DOM for reconcileList.
class FakeEl {
  constructor() { this.dataset = {}; this.children = []; this.textContent = ''; this.parent = null; }
  appendChild(el) { el.parent = this; this.children.push(el); return el; }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this);
  }
}

test('reconcile: creates, patches in place, removes, never reorders', () => {
  const container = new FakeEl();
  const create = item => { const el = new FakeEl(); el.textContent = item.label; return el; };
  const update = (el, item) => setText(el, item.label);
  let r = reconcileList(container,
    [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }],
    i => i.id, create, update);
  assert.deepEqual(r, { created: 3, updated: 0, removed: 0 });
  const [aEl, bEl] = container.children;
  // refresh with changed label, b removed, d added, order shuffled in data
  r = reconcileList(container,
    [{ id: 'c', label: 'C' }, { id: 'a', label: 'A2' }, { id: 'd', label: 'D' }],
    i => i.id, create, update);
  assert.deepEqual(r, { created: 1, updated: 2, removed: 1 });
  // existing nodes are the same objects, order preserved (a before c)
  assert.equal(container.children[0], aEl);
  assert.equal(aEl.textContent, 'A2');
  assert.equal(container.children.includes(bEl), false);
  assert.deepEqual(container.children.map(e => e.dataset.key), ['a', 'c', 'd']);
});
