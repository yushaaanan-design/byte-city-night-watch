// HTTP layer: GET /health, POST /decide, and a small read-only console page at /.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handleDecide } = require('./sequencer');

const MAX_BODY = 256 * 1024;
const PUBLIC = path.join(__dirname, '..', 'public');
const STATIC = { '/': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/style.css': ['style.css', 'text/css; charset=utf-8'] }; // fixed map: no path traversal
const SECURITY_HEADERS = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer' };

function send(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...SECURITY_HEADERS });
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (req.method === 'GET' && url === '/health') return send(res, 200, { status: 'ok' });
  if (req.method === 'GET' && Object.hasOwn(STATIC, url)) {
    const [file, type] = STATIC[url];
    return fs.readFile(path.join(PUBLIC, file), (e, data) => {
      if (e) return send(res, 404, { error: 'NOT_FOUND' });
      res.writeHead(200, { 'Content-Type': type, ...SECURITY_HEADERS, 'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'" });
      res.end(data);
    });
  }
  if (req.method !== 'POST' || url !== '/decide') return send(res, 404, { error: 'NOT_FOUND' });

  const chunks = [];
  let size = 0;
  req.on('data', (c) => {
    size += c.length;
    if (size > MAX_BODY) { send(res, 413, { error: 'PAYLOAD_TOO_LARGE' }); req.destroy(); }
    else chunks.push(c);
  });
  req.on('end', async () => {
    if (res.headersSent) return;
    let ev;
    try { ev = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'MALFORMED_JSON' }); }
    try {
      const { status, body } = await handleDecide(ev);
      send(res, status, body);
    } catch (e) {
      console.error('decide failed:', e); // never echo internals to the client
      send(res, 500, { error: 'INTERNAL_ERROR' });
    }
  });
});

server.keepAliveTimeout = 65000; // longer than the load balancer's idle timeout
server.headersTimeout = 66000;
const PORT = Number(process.env.PORT || 3000);
if (require.main === module) server.listen(PORT, () => console.log(`Night Watch listening on ${PORT}; LLM: ${require('./compiler').activeProviders().map(([k]) => k.split('_')[0].toLowerCase()).join(' > ') || 'none (cache only)'}`));
module.exports = { server };
