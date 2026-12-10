// The 8 built-in facts and 49 f.* features (RL §1.5, §1.6), computed from the night's history.
const OUT = ['TRANSFER', 'MFS_CASHOUT', 'CARD_TXN', 'BILL_PAY'];
const MIN = 60000;
const t = (e) => Date.parse(e.ts);
const getPath = (o, path) => path.split('.').reduce((x, k) => (x == null ? undefined : (Object.hasOwn(x, k) ? x[k] : undefined)), o);
const failed = (e) => e.success === false;

// type: event types; key: shared key path; win: minutes (null = whole night); cur: current event counts;
// agg: count | sum | max | distinct | last | since; field: value for distinct/last; filter: extra condition.
const F = {};
const def = (name, d) => { F['f.' + name] = d; };
def('agents_90m', { type: ['MFS_CASHOUT'], key: 'account_id', win: 90, cur: true, agg: 'distinct', field: 'agent_id' });
def('bills_20m', { type: ['BILL_PAY'], key: 'account_id', win: 20, agg: 'count' });
for (const [n, w] of [['card_cnt_5m', 5], ['card_count_10m', 10], ['card_txn_15m', 15], ['card_30m', 30]])
  def(n, { type: ['CARD_TXN'], key: 'card_id', win: w, agg: 'count' });
def('small_card_10m', { type: ['CARD_TXN'], key: 'card_id', win: 10, agg: 'count', filter: (e) => e.amount <= 100 });
def('card_max_30m', { type: ['CARD_TXN'], key: 'card_id', win: 30, agg: 'max' });
def('card_max_120m', { type: ['CARD_TXN'], key: 'card_id', win: 120, cur: true, agg: 'max' });
def('cashouts_10m', { type: ['MFS_CASHOUT'], key: 'account_id', win: 10, agg: 'count' });
def('cash_count_60m', { type: ['MFS_CASHOUT'], key: 'customer.id', win: 60, agg: 'count' });
def('cash_max_45m', { type: ['MFS_CASHOUT'], key: 'account_id', win: 45, agg: 'max' });
for (const [n, w, cur] of [['cp_senders_30m', 30, true], ['payers_60m', 60, false], ['senders_15m', 15, true], ['senders_to_cp_60m', 60, true]])
  def(n, { type: ['TRANSFER'], key: 'counterparty.account_id', win: w, cur, agg: 'distinct', field: 'account_id' });
def('cust_amt_60m', { type: ['TRANSFER', 'LOGIN'], key: 'customer.id', win: 60, agg: 'sum' });
def('dev_big_60m', { type: ['TRANSFER', 'MFS_CASHOUT'], key: 'device_id', win: 60, agg: 'count', filter: (e) => e.amount >= 10000 });
def('dev_fail_30m', { type: ['LOGIN'], key: 'device_id', win: 30, agg: 'count', filter: failed });
def('dev_people_60m', { type: ['LOGIN', 'TRANSFER'], key: 'device_id', win: 60, agg: 'distinct', field: 'customer.id' });
def('devices_60m', { type: ['LOGIN'], key: 'customer.id', win: 60, agg: 'distinct', field: 'device_id' });
def('failed_25m', { type: ['LOGIN'], key: 'customer.id', win: 25, agg: 'count', filter: failed });
for (const w of [20, 30, 45, 60]) def(`failed_logins_${w}m`, { type: ['LOGIN'], key: 'customer.id', win: w, agg: 'count', filter: failed });
def('out_cnt_60m', { type: OUT, key: 'account_id', win: 60, agg: 'count' });
for (const w of [10, 15, 20, 25, 30]) def(`out_count_${w}m`, { type: OUT, key: 'account_id', win: w, agg: 'count' });
for (const w of [15, 30, 60, 90]) def(`out_sum_${w}m`, { type: OUT, key: 'account_id', win: w, agg: 'sum' });
def('out_sum_30m_inc', { type: OUT, key: 'account_id', win: 30, cur: true, agg: 'sum' });
def('out_new_sum_90m', { type: ['TRANSFER'], key: 'account_id', win: 90, agg: 'sum', filter: (e) => e.counterparty?.first_seen == null });
def('tr_max_60m', { type: ['TRANSFER'], key: 'account_id', win: 60, agg: 'max' });
def('last_memo', { type: ['TRANSFER'], key: 'account_id', agg: 'last', field: 'memo' });
def('last_out_memo', { type: ['TRANSFER', 'MFS_CASHOUT'], key: 'account_id', agg: 'last', field: 'memo' });
def('last_reset_method', { type: ['PASSWORD_RESET'], key: 'customer.id', agg: 'last', field: 'method' });
def('new_device', { type: ['DEVICE_CHANGE'], key: 'customer.id', agg: 'last', field: 'new_device_id' });
def('mins_since_device_change', { type: ['DEVICE_CHANGE'], key: 'customer.id', agg: 'since' });
def('mins_since_fail', { type: ['LOGIN'], key: 'customer.id', agg: 'since', filter: failed });
def('mins_since_login', { type: ['LOGIN'], key: 'customer.id', agg: 'since', filter: (e) => e.success === true });
def('mins_since_out', { type: OUT, key: 'account_id', agg: 'since' });
def('mins_since_reset', { type: ['PASSWORD_RESET'], key: 'customer.id', agg: 'since' });
def('mins_since_sim_swap', { type: ['SIM_SWAP'], key: 'customer.id', agg: 'since' });

function feature(d, history, ev) {
  const kv = getPath(ev, d.key);
  if (kv == null) return null; // current event has no value at the key -> missing
  const now = t(ev);
  const qualifies = (e) => d.type.includes(e.type) && getPath(e, d.key) === kv && (!d.filter || d.filter(e));
  const items = history.filter((e) => qualifies(e) && (d.win == null || now - t(e) <= d.win * MIN));
  if (d.cur && qualifies(ev)) items.push(ev);
  switch (d.agg) {
    case 'count': return items.length;
    case 'sum': return items.reduce((s, e) => s + (Number.isInteger(e.amount) ? e.amount : 0), 0);
    case 'max': return items.length ? Math.max(...items.map((e) => e.amount)) : null;
    case 'distinct': return new Set(items.map((e) => getPath(e, d.field)).filter((v) => v != null).map((v) => typeof v + ':' + v)).size;
    case 'last': { const e = items.at(-1); return e ? (getPath(e, d.field) ?? null) : null; }
    case 'since': { const e = items.at(-1); return e ? Math.floor((now - t(e)) / MIN) : null; }
  }
}

const EVENT_KEYS = new Set(['type', 'amount', 'account_id', 'customer.id', 'customer.segment', 'customer.age_band',
  'customer.account_age_days', 'customer.last_active_days', 'customer.avg_monthly_out', 'customer.home_geo', 'geo',
  'device_id', 'rail', 'memo', 'counterparty.account_id', 'counterparty.bank', 'counterparty.name', 'counterparty.first_seen',
  'agent_id', 'card_id', 'merchant.id', 'merchant.category', 'merchant.country', 'entry_mode', 'biller_category', 'source',
  'source_country', 'success', 'old_device_id', 'new_device_id', 'method', 'beneficiary.account_id', 'beneficiary.bank',
  'beneficiary.name', 'ref_seq', 'verdict'].map((k) => 'event.' + k));

const BUILTIN = {
  'account.balance': (st, ev) => st.accounts.get(ev.account_id)?.avail ?? null,
  'txn.hour': (st, ev) => Number(ev.ts.slice(11, 13)),
  'txn.geo_is_home': (st, ev) => (ev.geo == null ? null : ev.geo === ev.customer?.home_geo),
  'txn.amount_pct_of_monthly_avg': (st, ev) => Math.floor((ev.amount * 100) / Math.max(1, ev.customer?.avg_monthly_out ?? 0)),
  'counterparty.is_new': (st, ev) => (ev.type === 'TRANSFER' ? ev.counterparty.first_seen === null : null),
  'counterparty.first_seen_days': (st, ev) => (ev.type === 'TRANSFER' && ev.counterparty.first_seen != null
    ? Math.round((Date.parse(ev.ts.slice(0, 10)) - Date.parse(ev.counterparty.first_seen)) / 86400000) : null),
  'counterparty.confirmed_fraud': (st, ev) => (ev.type === 'TRANSFER' ? st.fraudPayees.has(ev.counterparty.account_id) : null),
  'counterparty.mins_since_beneficiary_add': (st, ev) => {
    if (ev.type !== 'TRANSFER') return null;
    const e = st.history.findLast((h) => h.type === 'BENEFICIARY_ADD' && h.customer?.id === ev.customer?.id
      && h.beneficiary?.account_id === ev.counterparty.account_id);
    return e ? Math.floor((t(ev) - t(e)) / MIN) : null;
  },
};

const isKnownFact = (k) => Object.hasOwn(F, k) || Object.hasOwn(BUILTIN, k) || EVENT_KEYS.has(k);
const isReportedFact = (k) => Object.hasOwn(F, k) || Object.hasOwn(BUILTIN, k); // facts output never includes event.*

// Fact getter for one money-out event, memoised; called BEFORE the event joins history.
function factGetter(state, ev) {
  const memo = new Map();
  return (k) => {
    if (memo.has(k)) return memo.get(k);
    let v = null;
    if (EVENT_KEYS.has(k)) v = getPath(ev, k.slice(6)) ?? null;
    else if (Object.hasOwn(BUILTIN, k)) v = BUILTIN[k](state, ev);
    else if (Object.hasOwn(F, k)) v = feature(F[k], state.history, ev);
    memo.set(k, v);
    return v;
  };
}

module.exports = { factGetter, isKnownFact, isReportedFact, FEATURE_COUNT: Object.keys(F).length, OUT };
