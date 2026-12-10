// Per-night state, the 7-step pipeline (PS §10) and rule evaluation (RL §1).
const { factGetter, OUT } = require('./features');
const { compileRuleset } = require('./compiler');

const MONEY_IN = new Set(['SALARY_CREDIT', 'REMITTANCE_IN']);
const MONEY_OUT = new Set(OUT);
const SEV = { APPROVE: 0, HOLD: 1, DECLINE: 2 };
// D5 switch (context/04-DECISIONS.md): true = reasons from all matched rules; false = only rules with the winning decision.
const REASONS_FROM_ALL = process.env.REASONS_FROM_ALL !== 'false';

const ok = (body) => ({ status: 200, body });
const ACK = () => ok({ decision: 'ACK', reason_codes: ['NONE'], matched_rules: [], actions: [] });

const isNum = (v) => typeof v === 'number';
const same = (a, b) => typeof a === typeof b && a === b;
const nfcLower = (s) => s.normalize('NFC').toLowerCase();

function test(c, get) {
  if (Array.isArray(c.all)) return c.all.every((x) => test(x, get));
  if (Array.isArray(c.any)) return c.any.some((x) => test(x, get));
  if (c.not) return !test(c.not, get);
  const v = get(c.fact);
  if (c.op === 'is_missing') return v === null || v === undefined;
  if (v === null || v === undefined) return false; // missing fact: every other leaf is false (incl. neq, not_in)
  const x = c.value;
  switch (c.op) {
    case 'eq': return same(v, x);
    case 'neq': return typeof v === typeof x && v !== x;
    case 'gt': return isNum(v) && isNum(x) && v > x;
    case 'gte': return isNum(v) && isNum(x) && v >= x;
    case 'lt': return isNum(v) && isNum(x) && v < x;
    case 'lte': return isNum(v) && isNum(x) && v <= x;
    case 'in': return Array.isArray(x) && x.some((e) => same(v, e));
    case 'not_in': return Array.isArray(x) && !x.some((e) => same(v, e));
    case 'contains_any': return typeof v === 'string' && Array.isArray(x)
      && x.some((e) => typeof e === 'string' && nfcLower(v).includes(nfcLower(e)));
    default: return false;
  }
}

function evaluate(rs, get) {
  const hits = [];
  for (const r of rs.rules) {
    if (test(r.when, get)) { hits.push(r); if (r.stop) break; }
  }
  const matched = hits.map((r) => r.id);
  if (!hits.length) return { decision: rs.default.decision, reasons: [rs.default.reason], matched, freezeAny: false };
  const decision = hits.reduce((d, r) => (SEV[r.decision] > SEV[d] ? r.decision : d), hits[0].decision);
  const pool = REASONS_FROM_ALL ? hits : hits.filter((r) => r.decision === decision);
  let reasons = [...new Set(pool.map((r) => r.reason))];
  if (reasons.length > 1) reasons = reasons.filter((x) => x !== 'NONE');
  return { decision, reasons, matched, freezeAny: hits.some((r) => r.decision === 'DECLINE' && r.freeze) };
}

function money(decision, reasons, matched, actions, balance, facts, explanation) {
  return ok({ decision, reason_codes: reasons, matched_rules: matched, actions, balance_after: balance, facts, explanation });
}

function newState(cfg) {
  return {
    accounts: new Map(cfg.accounts.map((a) => [a.account_id, { avail: a.balance }])), // available = balance - open holds
    frozen: new Set(), history: [], holdsUsed: new Map(), capPerHour: cfg.hold_capacity_per_hour,
    fraudPayees: new Set(), outcomes: new Map(),
    ruleset: { default: cfg.rules.default, rules: [], factKeys: [] },
  };
}

// Runs one in-order event for a night. Only rule compilation awaits; the money steps below have no await,
// so no other request can interleave between the funds check and the debit.
async function processEvent(night, ev) {
  if (ev.type === 'SESSION_START') {
    night.state = newState(ev.config);
    night.gapMs = ev.config.gap_timeout_ms;
    const rs = await compileRuleset(ev.config.rules);
    night.state.history.push(ev);
    if (!rs) return { status: 422, body: { error: 'COMPILATION_FAILED' } };
    night.state.ruleset = rs;
    return ACK();
  }
  const st = night.state;
  if (ev.type === 'RULES_UPDATE') {
    const rs = await compileRuleset(ev.rules);
    st.history.push(ev);
    if (!rs) return { status: 422, body: { error: 'COMPILATION_FAILED' } }; // previous ruleset stays
    st.ruleset = rs;
    return ACK();
  }
  if (ev.type === 'ANALYST_VERDICT') {
    const ref = st.outcomes.get(ev.ref_seq);
    if (ref) {
      if (ref.holdOpen) {
        ref.holdOpen = false;
        if (ev.verdict === 'FRAUD') st.accounts.get(ref.account).avail += ref.amount;          // release
        else if (ref.internalTo) st.accounts.get(ref.internalTo).avail += ref.amount;          // capture + credit receiver
      }
      if (ev.verdict === 'FRAUD' && ref.type === 'TRANSFER') st.fraudPayees.add(ref.payee);
    }
    st.history.push(ev);
    return ACK();
  }
  if (MONEY_IN.has(ev.type)) {
    const a = st.accounts.get(ev.account_id);
    a.avail += ev.amount;
    st.history.push(ev);
    return money('APPROVE', ['NONE'], [], [], a.avail, {}, `APPROVE: ${ev.type} of ${ev.amount} credited.`);
  }
  if (!MONEY_OUT.has(ev.type)) { st.history.push(ev); return ACK(); }

  // Money out: steps 2-7.
  const a = st.accounts.get(ev.account_id);
  const internalTo = ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' ? ev.counterparty.account_id : null;
  const rec = { type: ev.type, account: ev.account_id, amount: ev.amount, payee: ev.counterparty?.account_id, internalTo, holdOpen: false };
  st.outcomes.set(ev.seq, rec);
  if (st.frozen.has(ev.account_id)) {
    st.history.push(ev);
    return money('DECLINE', ['ACCOUNT_FROZEN'], [], [], a.avail, {}, 'DECLINE: account is frozen for the night.');
  }
  if (a.avail < ev.amount) {
    st.history.push(ev);
    return money('DECLINE', ['INSUFFICIENT_FUNDS'], [], [], a.avail, {}, `DECLINE: available ${a.avail} is less than ${ev.amount}.`);
  }
  const get = factGetter(st, ev);
  const rs = st.ruleset;
  let { decision, reasons, matched, freezeAny } = evaluate(rs, get);
  const facts = {};
  for (const k of rs.factKeys) facts[k] = get(k);
  if (decision === 'HOLD') {
    const bucket = ev.ts.slice(0, 13); // Dhaka date + hour of the held event
    const used = st.holdsUsed.get(bucket) || 0;
    if (used >= st.capPerHour) { decision = 'APPROVE'; reasons = ['HOLD_CAPACITY_EXCEEDED']; }
    else st.holdsUsed.set(bucket, used + 1);
  }
  let actions = [];
  if (decision === 'DECLINE' && freezeAny) {
    actions = [{ type: 'FREEZE', account_id: ev.account_id }];
    st.frozen.add(ev.account_id);
  }
  if (decision === 'APPROVE') {
    a.avail -= ev.amount;
    if (internalTo) st.accounts.get(internalTo).avail += ev.amount;
  } else if (decision === 'HOLD') {
    a.avail -= ev.amount;
    rec.holdOpen = true;
  }
  st.history.push(ev);
  const factText = Object.entries(facts).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(', ');
  const by = matched.length ? `by ${matched.join(', ')}` : 'by default';
  return money(decision, reasons, matched, actions, a.avail, facts, `${decision} ${by} (${reasons.join(', ')}); facts: ${factText || 'none'}.`);
}

module.exports = { processEvent, evaluate, test };
