// Stateless request validation (PS §7, §8.4). Returns an error code or null.
const SEGMENTS = ['STUDENT', 'SALARIED', 'BUSINESS', 'ELDERLY', 'EXPAT_FAMILY', 'GENERAL'];
const AGES = ['18-25', '26-35', '36-45', '46-59', '60+'];
const RAILS = ['NPSB', 'BEFTN', 'RTGS', 'INTERNAL'];
const TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+06:00$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Real calendar time: round-trip through Date catches 2026-02-30 or 25:00.
const validTs = (s) => typeof s === 'string' && TS_RE.test(s) &&
  new Date(Date.parse(s) + 6 * 3600e3).toISOString().slice(0, 19) === s.slice(0, 19);
const validDate = (s) => typeof s === 'string' && DATE_RE.test(s) &&
  !isNaN(Date.parse(s)) && new Date(Date.parse(s)).toISOString().slice(0, 10) === s;

const CUSTOMER = { obj: { id: 'str', segment: SEGMENTS, age_band: AGES, account_age_days: 'nonneg', last_active_days: 'nonneg', avg_monthly_out: 'nonneg', home_geo: 'str' } };
const RULESET = { obj: { default: 'object', rules: 'array' } }; // rulesets are always well-formed (RL §1.1): no deeper checks
const CONFIG = { obj: { night_start: 'ts', night_end: 'ts', hold_capacity_per_hour: 'nonneg', gap_timeout_ms: 'nonneg', accounts: 'array', rules: RULESET } };

const TYPES = {
  SESSION_START: { config: CONFIG },
  SESSION_END: {},
  RULES_UPDATE: { rules: RULESET },
  LOGIN: { customer: CUSTOMER, device_id: 'str', geo: 'str', success: 'bool' },
  DEVICE_CHANGE: { customer: CUSTOMER, old_device_id: 'str', new_device_id: 'str' },
  SIM_SWAP: { customer: CUSTOMER },
  PASSWORD_RESET: { customer: CUSTOMER, device_id: 'str', method: 'str' },
  BENEFICIARY_ADD: { customer: CUSTOMER, beneficiary: { obj: { account_id: 'str', bank: 'str', name: 'str' } } },
  TRANSFER: { customer: CUSTOMER, account_id: 'str', amount: 'pos', rail: RAILS, device_id: 'str', geo: 'str',
    counterparty: { obj: { account_id: 'str', bank: 'str', name: 'str', first_seen: 'nulldate' } }, memo: 'optstr' },
  MFS_CASHOUT: { customer: CUSTOMER, account_id: 'str', amount: 'pos', agent_id: 'str', geo: 'str', memo: 'optstr' },
  CARD_TXN: { customer: CUSTOMER, account_id: 'str', amount: 'pos', card_id: 'str',
    merchant: { obj: { id: 'str', category: 'str', country: 'str' } }, entry_mode: ['ONLINE', 'POS'] },
  BILL_PAY: { customer: CUSTOMER, account_id: 'str', amount: 'pos', biller_category: 'str' },
  SALARY_CREDIT: { customer: CUSTOMER, account_id: 'str', amount: 'pos', source: 'str' },
  REMITTANCE_IN: { customer: CUSTOMER, account_id: 'str', amount: 'pos', source_country: 'str' },
  ANALYST_VERDICT: { ref_seq: 'int', verdict: ['FRAUD', 'LEGIT'] },
};
const ENVELOPE = { session_id: 'str', seq: 'pos', ts: 'ts', received_at: 'ts' };

function badValue(v, kind) {
  if (Array.isArray(kind)) return kind.includes(v) ? null : 'INVALID_FIELD';
  if (kind.obj) return isObj(v) ? check(v, kind.obj) : 'INVALID_FIELD';
  const ok = {
    str: () => typeof v === 'string', optstr: () => typeof v === 'string',
    pos: () => Number.isInteger(v) && v > 0, nonneg: () => Number.isInteger(v) && v >= 0,
    int: () => Number.isInteger(v), bool: () => typeof v === 'boolean',
    ts: () => validTs(v), nulldate: () => validDate(v),
    array: () => Array.isArray(v), object: () => isObj(v),
  }[kind];
  return ok() ? null : 'INVALID_FIELD';
}

function check(o, schema) {
  for (const [k, kind] of Object.entries(schema)) {
    const v = o[k];
    if (v === undefined || v === null) {
      if (kind === 'optstr') continue;                                   // memo may be absent or null
      if (kind === 'nulldate' && v === null && Object.hasOwn(o, k)) continue; // first_seen: key required, null ok
      return 'MISSING_FIELD';
    }
    const e = badValue(v, kind);
    if (e) return e;
  }
  return null;
}

function validate(ev) {
  if (!isObj(ev)) return 'MALFORMED_JSON';
  if (ev.type === undefined || ev.type === null) return 'MISSING_FIELD';
  if (!Object.hasOwn(TYPES, ev.type)) return 'UNKNOWN_TYPE';
  return check(ev, ENVELOPE) || check(ev, TYPES[ev.type]);
}

module.exports = { validate, isObj };
