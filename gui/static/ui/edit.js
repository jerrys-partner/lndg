// Dirty-state store + field definitions for inline editing.
// Pure logic, no DOM: unit-tested with node --test.
//
// Editing rules:
// - Explicit Save/Cancel only. Blur never saves.
// - Reverting to the original value clears the dirty entry.
// - Fee cuts below 50% of the old rate need extra confirmation.

export const FIELD_DEFS = {
  // kind 'policy' -> POST /api/chanpolicy/ ; kind 'channel' -> PUT /api/channels/<id>/
  fee_rate:         { label: 'oRate (ppm)',        kind: 'policy',  min: 0,          max: 100000,    step: 1,     type: 'int' },
  base_fee:         { label: 'oBase (msat)',       kind: 'policy',  min: 0,          max: 100000000, step: 1,     type: 'int' },
  inbound_fee_rate: { label: 'iRate (ppm)',        kind: 'policy',  min: -100000,    max: 0,         step: 1,     type: 'int' },
  inbound_base_fee: { label: 'iBase (msat)',       kind: 'policy',  min: -100000000, max: 0,         step: 1,     type: 'int' },
  cltv:             { label: 'CLTV',               kind: 'policy',  min: 18,         max: 1000,      step: 1,     type: 'int' },
  min_htlc:         { label: 'min HTLC (sat)',     kind: 'policy',  min: 0,          max: 100000000, step: 0.001, type: 'float' },
  max_htlc:         { label: 'max HTLC (sat)',     kind: 'policy',  min: 0,          max: 100000000, step: 1,     type: 'float' },
  ar_amt_target:    { label: 'AR target amt',      kind: 'channel', min: 0,          max: 100000000, step: 1,     type: 'int' },
  ar_max_cost:      { label: 'AR max cost %',      kind: 'channel', min: 0,          max: 100,       step: 1,     type: 'int' },
  ar_out_target:    { label: 'oTarget %',          kind: 'channel', min: 1,          max: 100,       step: 1,     type: 'int' },
  ar_in_target:     { label: 'iTarget %',          kind: 'channel', min: 1,          max: 100,       step: 1,     type: 'int' },
  auto_rebalance:   { label: 'Auto-Rebalance',     kind: 'channel', type: 'bool' },
  auto_fees:        { label: 'Auto-Fees',          kind: 'channel', type: 'bool' },
};

// Map API channel object -> editable field values.
export function channelFieldValue(ch, field) {
  switch (field) {
    case 'fee_rate': return ch.local_fee_rate;
    case 'base_fee': return ch.local_base_fee;
    case 'inbound_fee_rate': return ch.local_inbound_fee_rate ?? 0;
    case 'inbound_base_fee': return ch.local_inbound_base_fee ?? 0;
    case 'cltv': return ch.local_cltv;
    case 'min_htlc': return (ch.local_min_htlc_msat ?? 0) / 1000;
    case 'max_htlc': return (ch.local_max_htlc_msat ?? 0) / 1000;
    default: return ch[field];
  }
}

export function validateValue(field, raw) {
  const def = FIELD_DEFS[field];
  if (!def) return { ok: false, error: `Unknown field ${field}` };
  if (def.type === 'bool') return { ok: true, value: !!raw };
  if (raw === '' || raw === null || raw === undefined) {
    return { ok: false, error: `${def.label} must not be empty` };
  }
  const num = Number(raw);
  if (!Number.isFinite(num)) return { ok: false, error: `${def.label} must be a number` };
  const value = def.type === 'int' ? Math.round(num) : num;
  if (def.type === 'int' && num !== value) {
    return { ok: false, error: `${def.label} must be a whole number` };
  }
  if (value < def.min || value > def.max) {
    return { ok: false, error: `${def.label} must be ${def.min}..${def.max}` };
  }
  return { ok: true, value };
}

export class DirtyStore {
  constructor() { this.map = new Map(); }
  key(chanId, field) { return `${chanId}:${field}`; }
  get size() { return this.map.size; }
  has(chanId, field) { return this.map.has(this.key(chanId, field)); }
  get(chanId, field) { return this.map.get(this.key(chanId, field)); }
  entries() { return [...this.map.values()]; }

  // Returns the entry, or null if value equals original (dirty cleared).
  set({ chanId, alias, field, original, value }) {
    const k = this.key(chanId, field);
    if (value === original) { this.map.delete(k); return null; }
    const existing = this.map.get(k);
    const entry = {
      chanId, alias, field,
      label: FIELD_DEFS[field]?.label || field,
      kind: FIELD_DEFS[field]?.kind || 'policy',
      original: existing ? existing.original : original,
      value,
      error: null,
    };
    if (entry.value === entry.original) { this.map.delete(k); return null; }
    this.map.set(k, entry);
    return entry;
  }

  remove(chanId, field) { this.map.delete(this.key(chanId, field)); }
  clear() { this.map.clear(); }

  setError(chanId, field, error) {
    const e = this.get(chanId, field);
    if (e) e.error = error;
  }

  // After a successful save the saved value becomes the new original.
  markSaved(chanId, field, savedValue) {
    const e = this.get(chanId, field);
    if (!e) return;
    if (e.value === savedValue) this.remove(chanId, field);
    else { e.original = savedValue; e.error = null; }
  }

  groupByChannel() {
    const groups = new Map();
    for (const e of this.entries()) {
      if (!groups.has(e.chanId)) groups.set(e.chanId, []);
      groups.get(e.chanId).push(e);
    }
    return groups;
  }

  // Fee-rate cuts to below half the old rate: fat-finger / drain risk.
  drasticCuts() {
    return this.entries().filter(e =>
      e.field === 'fee_rate' && e.original > 0 && e.value < e.original * 0.5);
  }
}

export function formatValue(field, value) {
  if (FIELD_DEFS[field]?.type === 'bool') return value ? 'on' : 'off';
  return Number(value).toLocaleString('en-US');
}
