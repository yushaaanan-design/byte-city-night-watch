// Per-night ordering (PS §6): strict seq order, gap give-up, duplicates, stale and mismatched replays.
const { validate } = require('./validate');
const { processEvent } = require('./engine');

const nights = new Map();
const MAX_NIGHTS = 50000; // shortcut: hard cap against memory exhaustion; a real system would evict ended nights to disk
const err = (status, error) => ({ status, body: { error } });

function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
// D1: a resend may carry a new arrival stamp, so received_at is not part of "same payload".
const canon = ({ received_at, ...rest }) => stable(rest);

function accountProblem(night, ev) {
  const accts = night.state?.accounts;
  if (!accts || ev.account_id === undefined) return null;
  if (!accts.has(ev.account_id)) return 'UNKNOWN_ACCOUNT';
  if (ev.type === 'TRANSFER' && ev.rail === 'INTERNAL' && !accts.has(ev.counterparty.account_id)) return 'UNKNOWN_ACCOUNT';
  return null;
}

async function handleDecide(ev) {
  const code = validate(ev);
  if (code) return err(400, code);
  let night = nights.get(ev.session_id);
  if (!night) {
    if (ev.type !== 'SESSION_START') return err(400, 'UNKNOWN_SESSION');
    if (nights.size >= MAX_NIGHTS) return err(503, 'CAPACITY');
    night = { next: 1, pending: new Map(), done: new Map(), givenUp: new Set(), busy: false, timer: null, gapMs: 1500, state: null };
    nights.set(ev.session_id, night);
  }
  const acct = accountProblem(night, ev);
  if (acct) return err(400, acct);

  const c = canon(ev);
  const done = night.done.get(ev.seq);
  if (done) return done.canon === c ? done.res : err(409, 'PAYLOAD_MISMATCH');
  if (night.givenUp.has(ev.seq) || ev.seq < night.next) return err(409, 'STALE_SEQ');
  const waiting = night.pending.get(ev.seq);
  if (waiting) {
    if (waiting.canon !== c) return err(409, 'PAYLOAD_MISMATCH');
    return new Promise((resolve) => waiting.waiters.push(resolve));
  }
  return new Promise((resolve) => {
    night.pending.set(ev.seq, { ev, canon: c, waiters: [resolve] });
    pump(night);
  });
}

async function pump(night) {
  if (night.busy) return;
  night.busy = true;
  try {
    while (night.pending.has(night.next)) {
      clearTimeout(night.timer);
      night.timer = null;
      const p = night.pending.get(night.next);
      let res;
      try { res = await processEvent(night, p.ev); } catch (e) {
        console.error('processEvent failed:', e);
        res = err(500, 'INTERNAL_ERROR');
      }
      night.done.set(night.next, { canon: p.canon, res });
      night.pending.delete(night.next);
      night.next++;
      p.waiters.forEach((w) => w(res));
    }
  } finally {
    night.busy = false;
  }
  if (night.pending.size && !night.timer) {
    // A later seq is waiting on a gap: give the missing seq(s) up after gap_timeout_ms.
    night.timer = setTimeout(() => {
      night.timer = null;
      const first = Math.min(...night.pending.keys());
      for (let s = night.next; s < first; s++) night.givenUp.add(s);
      night.next = first;
      pump(night);
    }, night.gapMs);
  }
}

module.exports = { handleDecide, nights };
