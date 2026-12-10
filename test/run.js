// Self-check: node test/run.js. In-process (no network, no LLM): rules come from the seed cache or test seeds.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { handleDecide } = require('../src/sequencer');
const { seed, outcomeFromText } = require('../src/compiler');

const N0 = path.join(process.env.USERPROFILE || '', 'Downloads', 'Night_Watch_Night_0.json');
let pass = 0;
const ok = (name) => { pass++; console.log('  ok', name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const strip = (b) => { const { explanation, ...rest } = b; return rest; };

const CUST = { id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 1460, last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Dhaka' };
const CUST2 = { ...CUST, id: 'C-2' };
let clock = Date.parse('2026-12-10T22:30:00+06:00');
const ts = (addSec = 60) => { clock += addSec * 1000; return new Date(clock + 6 * 3600e3).toISOString().slice(0, 19) + '+06:00'; };
function night(sid, rules = [], extra = {}) {
  clock = Date.parse('2026-12-10T22:30:00+06:00');
  const t = ts(0);
  return { session_id: sid, seq: 1, type: 'SESSION_START', ts: t, received_at: t, config: {
    night_start: t, night_end: '2026-12-11T04:00:00+06:00', hold_capacity_per_hour: 5, gap_timeout_ms: 1500,
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 80000 }, { account_id: 'A-2', customer_id: 'C-2', balance: 5000 }],
    rules: { version: 'T', default: { decision: 'APPROVE', reason: 'NONE' }, rules }, ...extra } };
}
const tr = (sid, seq, amount, more = {}) => { const t = ts(); return { session_id: sid, seq, type: 'TRANSFER', ts: t, received_at: t, customer: CUST, account_id: 'A-1', amount, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka', counterparty: { account_id: 'X-9', bank: 'B', name: 'P', first_seen: null }, memo: null, ...more }; };
const ev = (sid, seq, type, more) => { const t = ts(); return { session_id: sid, seq, type, ts: t, received_at: t, ...more }; };
const rule = (id, priority, text, compiled, enabled = true) => { seed(text, compiled); return { id, priority, enabled, text }; };
const ALWAYS = { all: [] };

(async () => {
  console.log('Night 0 replay');
  const n0 = JSON.parse(fs.readFileSync(N0, 'utf8'));
  const sid = 'S-REPLAY';
  const byseq = (s) => n0.deliveries.find((d) => d.event.seq === s);
  const run = async (s) => { const d = byseq(s); const r = await handleDecide({ ...d.event, session_id: sid }); assert.equal(r.status, d.status); assert.deepEqual(strip(r.body), strip(d.body)); };
  await run(1); await run(2);
  const p4 = run(4); await sleep(80); await run(3); await p4; // out-of-order wave [4,3]
  await run(5); await run(6); await run(7);
  ok('all 7 deliveries match (seq 6 HOLD R-ATO-03, 65000, facts)');
  const dup = await handleDecide({ ...byseq(6).event, session_id: sid, received_at: '2026-12-10T23:59:00+06:00' });
  assert.equal(dup.body.decision, 'HOLD'); ok('duplicate replays the stored answer');
  const mm = await handleDecide({ ...byseq(6).event, session_id: sid, amount: 15001 });
  assert.deepEqual(mm, { status: 409, body: { error: 'PAYLOAD_MISMATCH' } }); ok('changed payload -> 409 PAYLOAD_MISMATCH');

  console.log('Validation');
  const E = 'S-ERR';
  assert.equal((await handleDecide(night(E))).status, 200);
  const base = tr(E, 2, 1000);
  const expect = async (mut, code, status = 400) => { const e = structuredClone(base); mut(e); const r = await handleDecide(e); assert.deepEqual(r, { status, body: { error: code } }, code + ' ' + JSON.stringify(e).slice(0, 80)); };
  assert.equal((await handleDecide([1, 2])).body.error, 'MALFORMED_JSON');
  await expect((e) => delete e.amount, 'MISSING_FIELD');
  await expect((e) => { e.amount = null; }, 'MISSING_FIELD');
  for (const a of [0, -5, 10.5, '100', true]) await expect((e) => { e.amount = a; }, 'INVALID_FIELD');
  await expect((e) => { e.rail = 'SWIFT'; }, 'INVALID_FIELD');
  await expect((e) => { e.ts = '2026-12-10 23:00:00'; }, 'INVALID_FIELD');
  await expect((e) => { e.ts = '2026-02-30T23:00:00+06:00'; }, 'INVALID_FIELD');
  await expect((e) => { e.customer.segment = 'KING'; }, 'INVALID_FIELD');
  await expect((e) => delete e.counterparty.first_seen, 'MISSING_FIELD');
  await expect((e) => { e.type = 'PIZZA'; }, 'UNKNOWN_TYPE');
  await expect((e) => { e.session_id = 'S-NOPE'; }, 'UNKNOWN_SESSION');
  await expect((e) => { e.account_id = 'A-999'; }, 'UNKNOWN_ACCOUNT');
  await expect((e) => { e.rail = 'INTERNAL'; e.counterparty.account_id = 'A-999'; }, 'UNKNOWN_ACCOUNT');
  const noMemo = structuredClone(base); delete noMemo.memo;
  assert.equal((await handleDecide(noMemo)).body.decision, 'APPROVE'); ok('400s are exact; 400 does not use the seq; memo optional');
  assert.equal((await handleDecide({ ...ev(E, 3, 'LOGIN', { customer: CUST, device_id: 'D', geo: 'G', success: false }), foo: 1 })).body.decision, 'ACK'); ok('unknown extra field ignored');

  console.log('Gap, stale');
  const G = 'S-GAP';
  await handleDecide(night(G));
  const t0 = Date.now();
  const r4 = await handleDecide(ev(G, 3, 'SIM_SWAP', { customer: CUST })); // seq 2 never arrives
  const waited = Date.now() - t0;
  assert.equal(r4.body.decision, 'ACK'); assert.ok(waited >= 2400 && waited < 3500, 'waited ' + waited);
  assert.deepEqual(await handleDecide(ev(G, 2, 'SIM_SWAP', { customer: CUST })), { status: 409, body: { error: 'STALE_SEQ' } });
  ok(`gap given up after ${waited} ms; late copy -> 409 STALE_SEQ`);
  const tBig = Date.now();
  assert.equal((await handleDecide(ev(G, 1e15, 'SIM_SWAP', { customer: CUST }))).body.decision, 'ACK');
  assert.ok(Date.now() - tBig < 3500); ok('huge seq does not hang the server');

  console.log('Money');
  const M = 'S-MONEY';
  await handleDecide(night(M, [rule('R-1', 10, 'If the amount is more than 20000 Taka, decline it as mule activity, freeze the account, and don\'t check any further rules.',
    { when: { fact: 'event.amount', op: 'gt', value: 20000 }, decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: true, stop: true })]));
  let r = await handleDecide(tr(M, 2, 15000)); assert.equal(r.body.decision, 'APPROVE'); assert.equal(r.body.balance_after, 65000);
  r = await handleDecide(tr(M, 3, 70000)); assert.deepEqual([r.body.decision, r.body.reason_codes, r.body.balance_after], ['DECLINE', ['INSUFFICIENT_FUNDS'], 65000]);
  r = await handleDecide(tr(M, 4, 25000)); assert.deepEqual([r.body.reason_codes, r.body.matched_rules, r.body.actions], [['MULE_ACTIVITY'], ['R-1'], [{ type: 'FREEZE', account_id: 'A-1' }]]);
  r = await handleDecide(tr(M, 5, 100)); assert.deepEqual(r.body.reason_codes, ['ACCOUNT_FROZEN']);
  r = await handleDecide(ev(M, 6, 'SALARY_CREDIT', { customer: CUST, account_id: 'A-1', amount: 1000, source: 'ACME' })); assert.deepEqual([r.body.decision, r.body.balance_after], ['APPROVE', 66000]);
  ok('approve, insufficient funds, decline+freeze, frozen, credit while frozen');

  const H = 'S-HOLD';
  await handleDecide(night(H, [rule('R-H', 10, 'hold-1000-test', { when: { fact: 'event.amount', op: 'gte', value: 1000 }, decision: 'HOLD', reason: 'SOCIAL_ENGINEERING_SCAM', freeze: false, stop: false })], { hold_capacity_per_hour: 2 }));
  r = await handleDecide(tr(H, 2, 5000)); assert.deepEqual([r.body.decision, r.body.balance_after], ['HOLD', 75000]);
  await handleDecide(ev(H, 3, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  await handleDecide(ev(H, 4, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  r = await handleDecide(tr(H, 5, 5000)); assert.equal(r.body.balance_after, 75000); // 80000 back, then held again
  assert.equal(r.body.facts['counterparty.confirmed_fraud'], undefined);
  await handleDecide(ev(H, 6, 'ANALYST_VERDICT', { ref_seq: 5, verdict: 'LEGIT' }));
  r = await handleDecide(tr(H, 7, 1000)); assert.deepEqual([r.body.decision, r.body.reason_codes, r.body.matched_rules, r.body.balance_after], ['APPROVE', ['HOLD_CAPACITY_EXCEEDED'], ['R-H'], 74000]);
  ok('hold reserves, FRAUD releases once, LEGIT captures, capacity -> APPROVE + debit');

  const F = 'S-FRAUDPAYEE';
  await handleDecide(night(F, [rule('R-CF', 10, 'cf-test', { when: { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true }, decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false, stop: true })]));
  r = await handleDecide(tr(F, 2, 100)); assert.equal(r.body.facts['counterparty.confirmed_fraud'], false);
  await handleDecide(ev(F, 3, 'ANALYST_VERDICT', { ref_seq: 2, verdict: 'FRAUD' }));
  r = await handleDecide(tr(F, 4, 100, { account_id: 'A-2', customer: CUST2 })); assert.deepEqual([r.body.decision, r.body.facts['counterparty.confirmed_fraud']], ['DECLINE', true]);
  ok('FRAUD verdict marks payee for every account');

  console.log('Rules');
  const R = 'S-RULES';
  await handleDecide(night(R, [
    rule('R-b', 10, 'rb', { when: ALWAYS, decision: 'HOLD', reason: 'ACCOUNT_TAKEOVER', freeze: false, stop: false }),
    rule('R-B', 10, 'rB', { when: { fact: 'event.merchant.country', op: 'neq', value: 'BD' }, decision: 'DECLINE', reason: 'CARD_TESTING', freeze: true, stop: false }),
    rule('R-n', 20, 'rn', { when: { not: { fact: 'event.merchant.country', op: 'neq', value: 'BD' } }, decision: 'DECLINE', reason: 'MULE_ACTIVITY', freeze: false, stop: false }),
    rule('R-off', 5, 'roff', { when: { fact: 'f.tr_max_60m', op: 'is_missing', value: null }, decision: 'DECLINE', reason: 'NONE', freeze: true, stop: true }, false),
    rule('R-u', 30, 'ru', { when: { fact: 'unknown:risk score', op: 'gte', value: 80 }, decision: 'DECLINE', reason: 'NONE', freeze: true, stop: true }),
    rule('R-t', 40, 'rt', { when: { fact: 'counterparty.is_new', op: 'eq', value: 1 }, decision: 'DECLINE', reason: 'NONE', freeze: true, stop: true }),
  ]));
  r = await handleDecide(tr(R, 2, 100));
  assert.deepEqual(r.body.matched_rules, ['R-b', 'R-n']); // R-B (codepoint before R-b) misses: merchant missing on TRANSFER
  assert.deepEqual([r.body.decision, r.body.reason_codes, r.body.actions], ['DECLINE', ['ACCOUNT_TAKEOVER', 'MULE_ACTIVITY'], []]);
  assert.deepEqual(Object.keys(r.body.facts), ['counterparty.is_new']); // disabled R-off's f.tr_max_60m not reported
  ok('codepoint order, missing->false, not, disabled, unknown fact, bool!=1, multi-match');

  console.log('Burst: 30 concurrent transfers of 10000 on 80000');
  const B = 'S-BURST';
  await handleDecide(night(B));
  const evs = Array.from({ length: 30 }, (_, i) => tr(B, i + 2, 10000));
  const order = evs.map((_, i) => i).sort(() => Math.random() - 0.5);
  const res = await Promise.all(order.map((i) => handleDecide(evs[i])));
  const approved = res.filter((x) => x.body.decision === 'APPROVE').length;
  assert.equal(approved, 8);
  assert.ok(res.every((x) => x.body.balance_after >= 0));
  ok('exactly 8 approved, balance never negative');

  assert.equal(outcomeFromText('Decline it as card testing when the memo contains "hold it"').decision, 'DECLINE');
  ok('outcome regex ignores quoted words');
  console.log(`\nALL ${pass} CHECKS PASSED`);
})().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
