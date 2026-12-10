// Scores the no-AI parser against test/parser-cases.json and the Night 0 rules. node test/parser-check.js [-v]
const fs = require('node:fs');
const path = require('node:path');
const { parseRule } = require('../src/parser');
const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'parser-cases.json'), 'utf8'));
const seed = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'rule-cache.json'), 'utf8'));
for (const [text, c] of Object.entries(seed)) cases.push({ text, expect: c });
const norm = (c) => { if (!c || typeof c !== 'object') return c; if (Array.isArray(c)) return c.map(norm);
  if (c.fact && c.fact.startsWith('unknown:')) return { ...c, fact: 'unknown:' }; return Object.fromEntries(Object.entries(c).map(([k, v]) => [k, norm(v)])); };
let ok = 0, wrong = 0, none = 0;
for (const { text, expect } of cases) {
  const got = parseRule(text);
  const e = { when: norm(expect.when), decision: expect.decision, reason: expect.reason, freeze: !!expect.freeze, stop: expect.stop };
  if (!got) { none++; if (process.argv[2] === '-v') console.log('NULL  ', text.slice(0, 150)); continue; }
  if (JSON.stringify(norm(got)) === JSON.stringify(e)) ok++;
  else { wrong++; if (process.argv[2] === '-v') console.log('WRONG ', text.slice(0, 150), '\n   got ', JSON.stringify(norm(got.when)), '\n   want', JSON.stringify(e.when), got.decision, got.reason, got.freeze, got.stop); }
}
console.log(`parser: ${ok} correct, ${wrong} WRONG, ${none} declined (-> AI) of ${cases.length}`);
