// Mock/demo mode (?mock=1). Invented fixture data only — no real node data.
// The mock API never touches the network, so writes cannot reach a real LND.

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

const ALIASES = [
  'LOOP', 'bfx-lnd0', 'bfx-lnd1', 'Strike', 'nicehash-ln2', 'Buda', 'Kraken',
  'ACINQ', 'WalletOfSatoshi', 'Phoenix', 'Breez', 'Bitrefill', 'LNMarkets',
  'River', 'CashApp', 'Muun', 'BlueWallet', 'Zeus', 'Alby', 'Voltage',
  'Amboss', 'mempool', 'OpenNode', 'BTCPay', 'Galoy', 'Blink', 'Fedi',
  'nodemode', 'swap-25066', 'Triangle',
];

function buildFixtures() {
  const rand = rng(20261230);
  const channels = ALIASES.map((alias, i) => {
    const capacity = Math.round((2 + rand() * 48)) * 1000000;
    const localRatio = 0.05 + rand() * 0.9;
    const local = Math.round(capacity * localRatio);
    const sink = ['LOOP', 'bfx-lnd0', 'Strike', 'nicehash-ln2', 'Buda'].includes(alias);
    return {
      chan_id: String(900000000000000000 + i * 1234567),
      short_chan_id: `${880000 + i * 137}x${1000 + i}x0`,
      alias,
      remote_pubkey: '02' + Array.from({ length: 64 }, () =>
        '0123456789abcdef'[Math.floor(rand() * 16)]).join(''),
      funding_txid: Array.from({ length: 64 }, () =>
        '0123456789abcdef'[Math.floor(rand() * 16)]).join(''),
      output_index: i % 3,
      capacity,
      local_balance: local,
      remote_balance: capacity - local,
      unsettled_balance: 0,
      pending_outbound: 0, pending_inbound: 0, htlc_count: Math.floor(rand() * 3),
      local_base_fee: 1000,
      local_fee_rate: sink ? [2499, 1499, 2599, 1999, 1249][i % 5]
                           : Math.round(50 + rand() * 1550),
      local_inbound_base_fee: 0,
      local_inbound_fee_rate: 0,
      local_disabled: alias === 'Triangle',
      local_cltv: 40,
      local_min_htlc_msat: 1000,
      local_max_htlc_msat: Math.round(capacity * 0.9) * 1000,
      remote_base_fee: 1000,
      remote_fee_rate: Math.round(10 + rand() * 900),
      remote_inbound_base_fee: 0, remote_inbound_fee_rate: 0,
      remote_disabled: false, remote_cltv: 40,
      remote_min_htlc_msat: 1000, remote_max_htlc_msat: capacity * 1000,
      is_active: alias !== 'Triangle',
      is_open: true,
      private: alias === 'nodemode',
      initiator: true,
      auto_rebalance: ['bfx-lnd1', 'Strike'].includes(alias),
      ar_amt_target: Math.round(capacity * 0.03),
      ar_in_target: 90, ar_out_target: 75, ar_max_cost: 65,
      auto_fees: !sink,
      notes: sink ? 'manual pricing' : '',
      fees_updated: new Date(Date.now() - rand() * 86400000 * 3).toISOString(),
      last_update: new Date().toISOString(),
      total_sent: Math.round(rand() * capacity * 4),
      total_received: Math.round(rand() * capacity * 4),
      num_updates: Math.floor(rand() * 500),
    };
  });

  const summary = channels.map(ch => {
    const c7 = Math.floor(rand() * 120);
    return {
      chan_id: ch.chan_id,
      count_outgoing_1day: Math.floor(c7 / 7), sum_outgoing_1day: Math.floor(rand() * 3000000) * 1000,
      count_outgoing_7day: c7, sum_outgoing_7day: Math.floor(rand() * 20000000) * 1000,
      sum_fees_1day: Math.floor(rand() * 4000), sum_fees_7day: Math.floor(rand() * 30000),
      count_incoming_1day: Math.floor(rand() * 8), sum_incoming_1day: Math.floor(rand() * 2000000) * 1000,
      count_incoming_7day: Math.floor(rand() * 60), sum_incoming_7day: Math.floor(rand() * 15000000) * 1000,
    };
  });

  const forwards = Array.from({ length: 40 }, (_, i) => {
    const a = channels[Math.floor(rand() * channels.length)];
    const b = channels[Math.floor(rand() * channels.length)];
    const amt = Math.round(1000 + rand() * 2000000);
    return {
      id: i + 1,
      forward_date: new Date(Date.now() - i * 3600000 * (0.5 + rand())).toISOString(),
      chan_id_in: a.chan_id, chan_id_out: b.chan_id,
      chan_in_alias: a.alias, chan_out_alias: b.alias,
      amt_in_msat: amt * 1000, amt_out_msat: amt * 1000,
      fee: Math.round(amt * (b.local_fee_rate / 1000000) * 100) / 100,
      inbound_fee: 0,
    };
  });

  const totalLocal = channels.reduce((s, c) => s + c.local_balance, 0);
  const nodeInfo = {
    version: '0.19.0-beta (mock)', num_peers: 42,
    synced_to_graph: true, synced_to_chain: true,
    num_active_channels: channels.filter(c => c.is_active).length,
    num_inactive_channels: channels.filter(c => !c.is_active).length,
    block: { height: 930000, hash: '0000000000000000000mock' },
    balance: { total: 12500000, onchain: 12500000, confirmed: 12400000, unconfirmed: 100000, limbo: 0 },
    db_size: 4.2, chains: ['bitcoin'],
  };
  const balances = {
    total_balance: 12500000 + totalLocal, offchain_balance: totalLocal,
    onchain_balance: 12500000, confirmed_balance: 12400000, unconfirmed_balance: 100000,
  };
  return { channels, summary, forwards, nodeInfo, balances };
}

const state = buildFixtures();
const delay = ms => new Promise(r => setTimeout(r, ms));
const clone = o => JSON.parse(JSON.stringify(o));

export const mockApi = {
  async get(path) {
    await delay(60);
    if (path.startsWith('channels')) return { results: clone(state.channels) };
    if (path.startsWith('node_info')) return clone(state.nodeInfo);
    if (path.startsWith('forwards_summary')) return { results: clone(state.summary) };
    if (path.startsWith('forwards')) return { results: clone(state.forwards) };
    if (path.startsWith('balances')) return { message: 'success', data: clone(state.balances) };
    throw new Error(`mock: unknown GET ${path}`);
  },
  async post(path, body) {
    await delay(200);
    if (path === 'chanpolicy/bulk/') {
      const results = body.chan_ids.map(id => {
        const ch = state.channels.find(c => c.chan_id === id);
        if (!ch) return { chan_id: id, ok: false, error: 'Channel not found' };
        applyPolicy(ch, body);
        return { chan_id: id, ok: true, applied: { fee_rate: body.fee_rate } };
      });
      return { results, succeeded: results.filter(r => r.ok).length,
               failed: results.filter(r => !r.ok).length };
    }
    if (path === 'chanpolicy/') {
      const ch = state.channels.find(c => c.chan_id === body.chan_id);
      if (!ch) throw new Error('Channel not found: ' + body.chan_id);
      applyPolicy(ch, body);
      return { chan_id: body.chan_id, ...pickPolicy(body) };
    }
    if (path === 'createinvoice/') {
      return { message: 'Invoice created!', expiry: body.expiry ?? 259200,
               data: 'lnbc' + (body.value || 0) + 'u1mockinvoice' + 'x'.repeat(40) };
    }
    throw new Error(`mock: unknown POST ${path}`);
  },
  async put(path, body) {
    await delay(150);
    const m = path.match(/^channels\/(\d+)\/?$/);
    if (m) {
      const ch = state.channels.find(c => c.chan_id === m[1]);
      if (!ch) throw new Error('Channel not found');
      Object.assign(ch, body);
      return clone(ch);
    }
    throw new Error(`mock: unknown PUT ${path}`);
  },
};

function pickPolicy(body) {
  const out = {};
  for (const k of ['base_fee', 'fee_rate', 'inbound_base_fee', 'inbound_fee_rate',
                   'cltv', 'min_htlc', 'max_htlc', 'disabled']) {
    if (body[k] !== undefined && body[k] !== null) out[k] = body[k];
  }
  return out;
}

function applyPolicy(ch, body) {
  if (body.fee_rate != null) ch.local_fee_rate = body.fee_rate;
  if (body.base_fee != null) ch.local_base_fee = body.base_fee;
  if (body.inbound_fee_rate != null) ch.local_inbound_fee_rate = body.inbound_fee_rate;
  if (body.inbound_base_fee != null) ch.local_inbound_base_fee = body.inbound_base_fee;
  if (body.cltv != null) ch.local_cltv = body.cltv;
  if (body.min_htlc != null) ch.local_min_htlc_msat = Math.round(body.min_htlc * 1000);
  if (body.max_htlc != null) ch.local_max_htlc_msat = Math.round(body.max_htlc * 1000);
  if (body.disabled != null) ch.local_disabled = !!body.disabled;
  ch.fees_updated = new Date().toISOString();
}
