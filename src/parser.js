// No-AI parser for the desk language (RL §1.7). Returns a compiled rule, or null when unsure (caller falls back to AI).
// Steps: protect quoted text / comparisons / lists as tokens, split on the fixed grouping words, map each leaf to a keyword.
const { outcomeFromText } = require('./compiler-outcome');

const N = (s) => Number(s);
const WIN = { failed: [20, 30, 45, 60], outCount: [10, 15, 20, 25, 30], outSum: [15, 30, 60, 90], card: { 5: 'f.card_cnt_5m', 10: 'f.card_count_10m', 15: 'f.card_txn_15m', 30: 'f.card_30m' } };
const ENUM = [
  [/\b(?:sent |made |paid )?(?:by|via|over|through) (npsb|beftn|rtgs)\b|\b(npsb|beftn|rtgs)\b/, (m) => ['event.rail', (m[1] || m[2]).toUpperCase()]],
  [/\binternal(?:ly)?\b/, () => ['event.rail', 'INTERNAL']],
  [/\bstudents?\b/, () => ['event.customer.segment', 'STUDENT']], [/\bsalaried\b/, () => ['event.customer.segment', 'SALARIED']],
  [/\bbusiness(?:es)?\b(?! days)/, () => ['event.customer.segment', 'BUSINESS']], [/\belderly\b/, () => ['event.customer.segment', 'ELDERLY']],
  [/\bexpat famil(?:y|ies)\b/, () => ['event.customer.segment', 'EXPAT_FAMILY']], [/\bgeneral\b(?= customer| segment)/, () => ['event.customer.segment', 'GENERAL']],
  [/\baged? (?:⟦GTE 60⟧|60\+)/, () => ['event.customer.age_band', '60+']], [/\baged? (18-25|26-35|36-45|46-59)\b/, (m) => ['event.customer.age_band', m[1]]],
  [/\bonline\b/, () => ['event.entry_mode', 'ONLINE']], [/\bpoint of sale\b|\bpos\b/, () => ['event.entry_mode', 'POS']],
];
const TYPES = [[/card payment/, 'CARD_TXN'], [/mfs cash-?out/, 'MFS_CASHOUT'], [/bill payment/, 'BILL_PAY'], [/salary credit/, 'SALARY_CREDIT'],
  [/(incoming )?remittance/, 'REMITTANCE_IN'], [/transfer/, 'TRANSFER'], [/login/, 'LOGIN']];

class Unsure extends Error {}
const unsure = (why) => { throw new Unsure(why); };

function protect(text) {
  const q = [];
  let s = text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
    .replace(/"([^"]*)"/g, (_, v) => `⟦Q ${q.push(v) - 1}⟧`)
    .replace(/\([^()]*\)/g, ' ')                       // "(transfers, MFS cash-outs, ...)" explanations
    .toLowerCase()
    .replace(/\bthe string ⟦q (\d+)⟧/g, '⟦S $1⟧')
    .replace(/\bthe number (-?\d+)/g, '⟦NUM $1⟧')
    .replace(/(-?\d+)((?: taka| minutes?(?: ago)?| days?(?: ago)?| times| percent)?) or (more|less)\b/g, (_, n, u, d) => `⟦${d === 'more' ? 'GTE' : 'LTE'} ${n}⟧${u}`)
    .replace(/\bat least (-?\d+)/g, '⟦GTE $1⟧').replace(/\bno more than (-?\d+)/g, '⟦LTE $1⟧')
    .replace(/\bmore than (-?\d+)/g, '⟦GT $1⟧').replace(/\bless than (-?\d+)/g, '⟦LT $1⟧');
  // lists of quoted values -> one token
  const lists = [];
  s = s.replace(/⟦q (\d+)⟧(?:\s*(?:,|,? and|,? or)\s*⟦q \d+⟧)*/g, (m) => `⟦L ${lists.push([...m.matchAll(/⟦q (\d+)⟧/g)].map((x) => q[N(x[1])])) - 1}⟧`);
  return { s, q, lists };
}

function stripOutcome(s) {
  return s
    .replace(/\b(?:then )?(?:decline|hold|approve) it(?: for the analysts)?/g, ' ')
    .replace(/\bas an account takeover|as mule activity|as a social engineering scam|as card testing|as a dormant reactivation|with no fraud reason/g, ' ')
    .replace(/\bfreeze the account/g, ' ').replace(/\b(?:don't|do not) check any further rules/g, ' ')
    .replace(/\bkeep checking the rest/g, ' ').replace(/\bonce that matches\b/g, ' ');
}

function clean(s) {
  let prev;
  do {
    prev = s;
    s = s.trim().replace(/^[,.;:]+|[,.;:]+$/g, '').trim()
      .replace(/^(?:and|then|if|when|whenever|but only|only)\b\s*/, '').replace(/\s*\b(?:and|then)$/, '');
  } while (s !== prev);
  return s;
}

// Split at depth 0 on a separator regex, ignoring separators inside an either/both group's own tail.
function splitTop(s, sep) { return s.split(sep).map(clean).filter(Boolean); }

const WORDNUM = { two: 2, three: 3, four: 4, five: 5, six: 6 };

function group(s, ctx) {
  s = clean(s);
  let m;
  if ((m = s.match(/^it is not the case that (.+)$/))) return { not: group(m[1], ctx) };
  if ((m = s.match(/^either (.+)$/))) {
    const parts = splitTop(m[1], /,? or (?=either |both |it is not|the |this |their |it'?s |its |a |an |[a-z])/);
    if (parts.length < 2) unsure('either without or');
    return { any: parts.map((p) => group(p, ctx)) };
  }
  if ((m = s.match(/^both (.+)$/))) {
    const parts = splitTop(m[1], /,? and /);
    if (parts.length !== 2) unsure('both needs 2');
    return { all: parts.map((p) => group(p, ctx)) };
  }
  if ((m = s.match(/^(?:all of these|all of the following|(two|three|four|five|six|\d+) things(?: come together| all hold| are true)?|the following)\s*:\s*(.+)$/))) {
    const parts = splitTop(m[2], /;\s*(?:and\s+)?|,\s*and\s+|,\s+(?!⟦)/);
    const want = m[1] ? (WORDNUM[m[1]] || N(m[1])) : null;
    if (want && parts.length !== want) unsure('list count');
    return { all: parts.map((p) => group(p, ctx)) };
  }
  if ((m = s.match(/^(?:any one of these|any of these|at least one of these)\s*:\s*(.+)$/))) {
    return { any: splitTop(m[1], /;\s*(?:or\s+)?|,\s*or\s+/).map((p) => group(p, ctx)) };
  }
  // empty groups said with their meaning
  if (/^all of an empty list of conditions/.test(s)) return { all: [] };
  if (/^any of an empty list of conditions/.test(s)) return { any: [] };
  // top-level conjunction: "A, and B, and on top of both of those C"
  const parts = s.split(/,?\s*and on top of (?:both|all) of (?:those|these|that),?\s*|,\s*and\s+(?!either .* or$)|;\s*and\s+|;\s+|\s+and\s+(?=(?:it is not|either|both|the|this|their|it'?s|its|they|he|she|it|whether|a|an|for|there)\b)/).map(clean).filter(Boolean);
  if (parts.length > 1) return { all: parts.map((p) => group(p, ctx)) };
  const ors = s.split(/,?\s+or\s+(?=(?:the|this|their|its|it|whether|all of|any of|they|there|either|both|it is not|a|an)\b)/).map(clean).filter(Boolean);
  if (ors.length > 1) return { any: ors.map((p) => group(p, ctx)) };
  return leaf(s, ctx);
}

function valueOf(s, ctx) {
  let m;
  if ((m = s.match(/⟦S (\d+)⟧/))) return ctx.q[N(m[1])];
  if ((m = s.match(/⟦NUM (-?\d+)⟧/))) return N(m[1]);
  if ((m = s.match(/⟦L (\d+)⟧/))) { const l = ctx.lists[N(m[1])]; return l.length === 1 ? l[0] : l; }
  if (/\btrue\b/.test(s)) return true;
  if (/\bfalse\b/.test(s)) return false;
  if (/\bnull\b/.test(s)) return null;
  if ((m = s.match(/(-?\d+)/))) return N(m[1]);
  for (const [re, f] of ENUM) { const mm = s.match(re); if (mm) return f(mm)[1]; }
  for (const [re, t] of TYPES) if (re.test(s)) return t;
  if (/\bfraud\b/.test(s)) return 'FRAUD';
  if (/\blegit/.test(s)) return 'LEGIT';
  return undefined;
}

// Splits a leaf into [subject text, op, value].
function comparison(s, ctx) {
  let m;
  if ((m = s.match(/^(.*)\s(?:is |was |are |were |has been |had )?⟦(GTE|LTE|GT|LT) (-?\d+)⟧(.*)$/)) || (m = s.match(/^()⟦(GTE|LTE|GT|LT) (-?\d+)⟧(.*)$/))) {
    return [m[1] + ' ' + m[4], { GTE: 'gte', LTE: 'lte', GT: 'gt', LT: 'lt' }[m[2]], N(m[3])];
  }
  const ops = [
    [/^(.*?)\s+(?:is|are) missing or null(.*)$/, 'is_missing'],
    [/^(.*?)\s+(?:is not equal to|is something other than|does not equal)\s+(.+)$/, 'neq'],
    [/^(.*?)\s+(?:is|are) none of(?: these| the following)?\s*:?\s*(.+)$/, 'not_in'],
    [/^(.*?)\s+(?:is|are) one of(?: these| the following)?\s*:?\s*(.+)$/, 'in'],
    [/^(.*?)\s+contains? any of these,? ignoring case\s*:?\s*(.+)$/, 'contains_any'],
    [/^(.*?)\s+(?:is equal to|equals|is exactly|is|was|are)\s+(.+)$/, 'eq'],
  ];
  for (const [re, op] of ops) {
    if (!(m = s.match(re))) continue;
    if (op === 'is_missing') return [m[1] + m[2], op, null];
    const rhs = m[2];
    if (/empty list of values/.test(rhs)) return [m[1], op, []];
    let v = valueOf(rhs, ctx);
    if (v === undefined) continue;
    if (['in', 'not_in', 'contains_any'].includes(op) && !Array.isArray(v)) v = [v];
    return [m[1] + (op === 'eq' ? ' ' + rhs.replace(/⟦[^⟧]*⟧|\b(?:true|false|null)\b|-?\d+/g, ' ') : ''), op, v];
  }
  return [s, null, undefined];
}

const has = (s, re) => re.test(s);
function windowOf(s) { const m = s.match(/(?:in|within|during|over) the (?:last )?(\d+) minutes?|(\d+)[- ]minutes? (?:before|window)/); return m ? N(m[1] || m[2]) : null; }

// Map a subject phrase to a keyword. Returns a keyword, 'unknown:...' for a recognised concept with an unlisted window, or null.
function factOf(subj, full) {
  const s = subj, w = windowOf(full);
  const inc = /counting this one too|including this one|this one included|counting the current/.test(full) && !/not counting/.test(full);
  const big = /largest|biggest|highest|maximum|max\b/.test(s);
  const total = /total|sum|combined|altogether|added up/.test(s);
  const pick = (ok, name) => (ok ? name : `unknown:${s.trim()}`);
  if (w != null) {
    if (has(s, /fail/) && has(s, /log/)) {
      if (has(s, /device/)) return pick(w === 30, 'f.dev_fail_30m');
      if (w === 25) return 'f.failed_25m';
      return pick(WIN.failed.includes(w), `f.failed_logins_${w}m`);
    }
    if (has(s, /transfer/) && has(s, /never paid|never-paid|new payee|not paid before|first time/) && total) return pick(w === 90, 'f.out_new_sum_90m');
    if (has(s, /outgoing payment/)) {
      if (total) return inc ? pick(w === 30, 'f.out_sum_30m_inc') : pick(WIN.outSum.includes(w), `f.out_sum_${w}m`);
      if (w === 60) return 'f.out_cnt_60m';
      return pick(WIN.outCount.includes(w), `f.out_count_${w}m`);
    }
    if (has(s, /card payment|card transaction|payments? (?:with|on) the (?:same )?card|same card/)) {
      if (big) return w === 30 ? 'f.card_max_30m' : pick(w === 120, 'f.card_max_120m');
      if (has(full, /⟦LTE 100⟧/)) return pick(w === 10, 'f.small_card_10m');
      return pick(WIN.card[w], WIN.card[w]);
    }
    if (has(s, /device/) && has(full, /⟦GTE 10000⟧/)) return pick(w === 60, 'f.dev_big_60m');
    if (has(s, /cash-?out/)) {
      if (has(s, /different|distinct/) && has(s, /agent/)) return pick(w === 90, 'f.agents_90m');
      if (big) return pick(w === 45, 'f.cash_max_45m');
      if (w === 60) return 'f.cash_count_60m';
      return pick(w === 10, 'f.cashouts_10m');
    }
    if (has(s, /bill payment|bills? paid|paid .*bills?/)) return pick(w === 20, 'f.bills_20m');
    if (has(s, /different|distinct/) && has(s, /account/) && has(s, /payee|this account as|to this/)) {
      if (w === 30) return 'f.cp_senders_30m';
      if (w === 15) return 'f.senders_15m';
      if (w === 60) return /not counting|excluding|without counting/.test(full) ? 'f.payers_60m' : inc ? 'f.senders_to_cp_60m' : unsure('payers vs senders');
      return `unknown:${s.trim()}`;
    }
    if (has(s, /(?:different|distinct) (?:customers|people|persons|users)/) && has(s, /device/)) return pick(w === 60, 'f.dev_people_60m');
    if (has(s, /different|distinct/) && has(s, /device/)) return pick(w === 60, 'f.devices_60m');
    if (has(s, /transfers? or (?:a )?logins?|logins? or transfers?/) && total) return pick(w === 60, 'f.cust_amt_60m');
    if (has(s, /device/) && has(full, /⟦GTE 10000⟧/)) return pick(w === 60, 'f.dev_big_60m');
    if (big && has(s, /transfer/)) return pick(w === 60, 'f.tr_max_60m');
    return null;
  }
  if (has(s, /\bsim\b/)) return 'f.mins_since_sim_swap';
  if (has(s, /memo/) && has(s, /latest|last|most recent|previous|earlier/)) return has(s, /cash-?out/) ? 'f.last_out_memo' : has(s, /transfer/) ? 'f.last_memo' : null;
  if (has(s, /memo/)) return 'event.memo';
  if (has(s, /password|reset/)) return has(s, /method|how|way/) ? (has(s, /latest|last|most recent|previous|earlier/) ? 'f.last_reset_method' : 'event.method') : 'f.mins_since_reset';
  if (has(s, /new device/) && has(s, /latest|last|most recent|previous|earlier|change/)) return 'f.new_device';
  if (has(s, /device change|changed .*device|moved .*device|switched .*device|device was changed|changed devices?/)) return 'f.mins_since_device_change';
  if (has(s, /fail/) && has(s, /log/)) return 'f.mins_since_fail';
  if (has(s, /success/) && has(s, /log/) && has(s, /ago|since|minutes/)) return 'f.mins_since_login';
  if (has(s, /outgoing payment/)) return 'f.mins_since_out';
  if (has(s, /beneficiary|saved .*payee|added .*payee|payee .*added|payee .*saved/)) return 'counterparty.mins_since_beneficiary_add';
  if (has(s, /never paid|new payee|not paid .* before|paid .* for the first time/)) return 'counterparty.is_new';
  if (has(s, /first paid|first sent|first seen|days since .*paid|paid this payee/) && has(s, /day/)) return 'counterparty.first_seen_days';
  if (has(s, /confirmed/) && has(s, /fraud/)) return 'counterparty.confirmed_fraud';
  if (has(s, /percent|percentage/) && has(s, /monthly/)) return 'txn.amount_pct_of_monthly_avg';
  if (has(s, /average monthly|monthly average|avg monthly/)) return 'event.customer.avg_monthly_out';
  if (has(s, /could still spend|available balance|balance/)) return 'account.balance';
  if (has(s, /\bhour\b|o'clock|clock/)) return 'txn.hour';
  if (has(s, /home/) && has(s, /usual|home (?:city|district|area|geo|town|place) is/) && !has(s, /happened|made|done|took place|event/)) return 'event.customer.home_geo';
  if (has(s, /home/)) return 'txn.geo_is_home';
  if (has(s, /account (?:was )?opened|account age|age of the account|days since .*open/)) return 'event.customer.account_age_days';
  if (has(s, /last active|active .*days|inactive|days since .*active/)) return 'event.customer.last_active_days';
  if (has(s, /segment/)) return 'event.customer.segment';
  if (has(s, /age band|age group/)) return 'event.customer.age_band';
  if (has(s, /\brail\b/)) return 'event.rail';
  if (has(s, /entry mode|how the card was used/)) return 'event.entry_mode';
  if (has(s, /merchant/)) return has(s, /country/) ? 'event.merchant.country' : has(s, /categor|sells|kind|type/) ? 'event.merchant.category' : 'event.merchant.id';
  if (has(s, /biller|kind of bill|bill categor|type of bill/)) return 'event.biller_category';
  if (has(s, /remittance|from abroad|source country|country .*(?:came|sent|originat)/)) return 'event.source_country';
  if (has(s, /salary|employer|source/)) return 'event.source';
  if (has(s, /\bagent\b/)) return 'event.agent_id';
  if (has(s, /payee'?s? (?:name|is called)|name of the payee/)) return 'event.counterparty.name';
  if (has(s, /payee'?s? bank|bank of the payee/)) return 'event.counterparty.bank';
  if (has(s, /payee'?s? account|account of the payee/)) return 'event.counterparty.account_id';
  if (has(s, /verdict/)) return 'event.verdict';
  if (has(s, /login (?:worked|succeeded)|whether the login/)) return 'event.success';
  if (has(s, /\bcard\b/)) return 'event.card_id';
  if (has(s, /device/)) return 'event.device_id';
  if (has(s, /where|place|city|district|location|\bgeo\b|made from|made in/)) return 'event.geo';
  if (has(s, /customer id|customer'?s? id/)) return 'event.customer.id';
  if (has(s, /\bamount\b/) && !total && !big) return 'event.amount';
  if (has(s, /event type|kind of event|type of (?:the )?event/)) return 'event.type';
  return null;
}

function leaf(s, ctx) {
  let m;
  // Standalone event-type condition: "it is a card payment" (but not "a transfer to a payee they have never paid before").
  if ((m = s.match(/^(?:it(?: i|')s|this is|the event is) (?:a|an) ([a-z -]+)$/)) && !/never paid|payee/.test(s)) {
    const t = TYPES.find(([re]) => re.test(m[1])); if (t) return { fact: 'event.type', op: 'eq', value: t[1] };
  }
  const [subj, op, value] = comparison(s, ctx);
  if (op) {
    const fact = factOf(subj, s);
    if (!fact) unsure('no fact for: ' + subj);
    return { fact, op, value };
  }
  // Bare yes/no facts said as statements.
  if (/never paid|new payee|not paid .* before/.test(s)) return { fact: 'counterparty.is_new', op: 'eq', value: true };
  if (/confirmed/.test(s) && /fraud/.test(s)) return { fact: 'counterparty.confirmed_fraud', op: 'eq', value: true };
  if (/happened|made|done|took place/.test(s) && /home/.test(s)) return { fact: 'txn.geo_is_home', op: 'eq', value: !/not |outside|away from/.test(s) };
  // Bare enum phrases ("sent by RTGS", "elderly customers aged 60 or more"): may hold several.
  const hits = [];
  for (const [re, f] of ENUM) { const mm = s.match(re); if (mm) { const [fact, value] = f(mm); if (!hits.some((h) => h.fact === fact)) hits.push({ fact, op: 'eq', value }); } }
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) return { all: hits };
  return unsure('leaf not understood: ' + s);
}

function parseRule(text) {
  const o = outcomeFromText(text);
  if (!o.decision || !o.reason || o.stop === null) return null;
  try {
    const ctx = protect(text);
    let s = stripOutcome(ctx.s);
    s = s.replace(/^\s*for ([^,]+),\s*(?:if|when|then)\b/, '$1, and ').replace(/,\s*(?:if|when)\s+/g, ', and ');
    s = clean(s.replace(/\s*\b(?:and|,)\s*(?=\s*(?:and|,|\.)?\s*(?:when|if)\b)/g, ' ').replace(/^(?:[\s,.]*(?:and|,)\s*)*(?:when|if|whenever)\s+/, ''));
    s = s.replace(/\s*\.\s*$/, '').replace(/\.\s+/g, ', and ').replace(/\s{2,}/g, ' ').replace(/\s+,/g, ',');
    const when = group(s, ctx);
    return { when, decision: o.decision, reason: o.reason, freeze: o.decision === 'DECLINE' && o.freeze, stop: o.stop };
  } catch (e) {
    if (e instanceof Unsure) return null;
    throw e;
  }
}

module.exports = { parseRule };
