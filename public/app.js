// Ops console. All server data is written with textContent only (never innerHTML), so responses cannot inject markup.
const $ = (id) => document.getElementById(id);
const CUST = { id: 'C-1', segment: 'SALARIED', age_band: '26-35', account_age_days: 1460, last_active_days: 1, avg_monthly_out: 30000, home_geo: 'Rajshahi' };
const now = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 19) + '+06:00';
const TPL = {
  start: () => ({ type: 'SESSION_START', config: { night_start: now(), night_end: now(), hold_capacity_per_hour: 5, gap_timeout_ms: 1500,
    accounts: [{ account_id: 'A-1', customer_id: 'C-1', balance: 80000 }],
    rules: { version: 'R-1', default: { decision: 'APPROVE', reason: 'NONE' }, rules: [{ id: 'R-ATO-03', priority: 20, enabled: true,
      text: 'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.' }] } } }),
  login: () => ({ type: 'LOGIN', customer: CUST, device_id: 'D-1', geo: 'Dhaka', success: false }),
  sim: () => ({ type: 'SIM_SWAP', customer: CUST }),
  transfer: () => ({ type: 'TRANSFER', customer: CUST, account_id: 'A-1', amount: 15000, rail: 'NPSB', device_id: 'D-1', geo: 'Dhaka',
    counterparty: { account_id: 'X-771', bank: 'Eastern Bank', name: 'Rakib Traders', first_seen: null }, memo: 'invest bonus' }),
  salary: () => ({ type: 'SALARY_CREDIT', customer: CUST, account_id: 'A-1', amount: 20000, source: 'ACME Ltd' }),
  verdict: () => ({ type: 'ANALYST_VERDICT', ref_seq: 1, verdict: 'FRAUD' }),
};
function fill() {
  const t = now();
  const ev = { session_id: $('sid').value, seq: Number($('seq').value), ts: t, received_at: t, ...TPL[$('tpl').value]() };
  $('body').value = JSON.stringify(ev, null, 2);
}
function cell(tr, text, cls) { const td = document.createElement('td'); td.textContent = text; if (cls) td.className = cls; tr.appendChild(td); }
const fmt = (n) => (typeof n === 'number' ? n.toLocaleString('en-IN') + ' Tk' : '–');

async function send() {
  let ev;
  try { ev = JSON.parse($('body').value); } catch { ev = null; }
  const t0 = performance.now();
  let status = 0, data = {};
  try {
    const r = await fetch('/decide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: $('body').value });
    status = r.status; data = await r.json();
  } catch { data = { error: 'NETWORK_ERROR' }; }
  const ms = Math.round(performance.now() - t0);
  const decision = data.decision || 'ERROR';
  $('verdict').className = 'verdict ' + decision;
  $('verdict').textContent = data.error ? `Error: ${data.error}` : decision;
  $('st').textContent = String(status);
  $('rc').textContent = (data.reason_codes || []).join(', ') || '–';
  $('mr').textContent = (data.matched_rules || []).join(', ') || '–';
  $('bal').textContent = fmt(data.balance_after);
  $('act').textContent = (data.actions || []).map((a) => `${a.type} ${a.account_id}`).join(', ') || '–';
  $('ms').textContent = ms + ' ms';
  const fb = $('facts'); fb.replaceChildren();
  for (const [k, v] of Object.entries(data.facts || {})) { const tr = document.createElement('tr'); cell(tr, k); cell(tr, JSON.stringify(v), 'num'); fb.appendChild(tr); }
  if (!fb.children.length) { const tr = document.createElement('tr'); cell(tr, '–', 'muted'); fb.appendChild(tr); }
  const tr = document.createElement('tr');
  [new Date().toLocaleTimeString(), ev?.session_id ?? '?', String(ev?.seq ?? '?'), ev?.type ?? '?', fmt(ev?.amount), data.error || decision, fmt(data.balance_after)]
    .forEach((x, i) => cell(tr, x, i === 4 || i === 6 ? 'num' : ''));
  $('log').prepend(tr);
  if (!data.error) { $('seq').value = Number($('seq').value) + 1; }
}
async function health() {
  try { const r = await fetch('/health'); const ok = r.ok && (await r.json()).status === 'ok'; $('dot').className = 'dot ' + (ok ? 'up' : 'down'); $('health').textContent = ok ? 'Service online' : 'Service degraded'; }
  catch { $('dot').className = 'dot down'; $('health').textContent = 'Service unreachable'; }
}
$('tpl').addEventListener('change', fill); $('fill').addEventListener('click', fill);
$('send').addEventListener('click', async () => { await send(); fill(); });
fill(); health(); setInterval(health, 30000);
