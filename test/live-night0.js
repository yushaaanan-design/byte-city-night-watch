// Replays Night 0 against a live URL: node test/live-night0.js https://host
const fs = require('node:fs');
const path = require('node:path');
const base = process.argv[2];
const n0 = JSON.parse(fs.readFileSync(path.join(process.env.USERPROFILE, 'Downloads', 'Night_Watch_Night_0.json'), 'utf8'));
const sid = 'LIVE-' + Date.now();
const strip = ({ explanation, ...r }) => r;
async function send(d) {
  const t0 = Date.now();
  const r = await fetch(base + '/decide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...d.event, session_id: sid }) });
  const body = await r.json();
  const ok = r.status === d.status && JSON.stringify(strip(body)) === JSON.stringify(strip(d.body));
  console.log(`seq ${d.event.seq} ${d.event.type.padEnd(13)} ${r.status} ${String(Date.now() - t0).padStart(5)} ms ${ok ? 'MATCH' : 'DIFF ' + JSON.stringify(body)}`);
  return ok;
}
(async () => {
  const by = (s) => n0.deliveries.find((d) => d.event.seq === s);
  const res = [await send(by(1)), await send(by(2))];
  const p4 = send(by(4)); await new Promise((r) => setTimeout(r, 80)); res.push(await send(by(3)), await p4);
  for (const s of [5, 6, 7]) res.push(await send(by(s)));
  console.log(res.every(Boolean) ? 'NIGHT 0: ALL 7 MATCH' : 'NIGHT 0: MISMATCH');
})();
