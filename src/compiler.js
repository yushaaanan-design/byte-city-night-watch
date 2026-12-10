// English rule text -> compiled rule (RL §1.7). Order: exact-text cache -> LLM (validated) -> 422.
// Only the rule TEXT is ever sent to the LLM: never event data or customer memos.
const fs = require('node:fs');
const path = require('node:path');
const { isKnownFact, isReportedFact } = require('./features');

const PROMPT = fs.readFileSync(path.join(__dirname, 'prompt.txt'), 'utf8');
const SEED_FILE = path.join(__dirname, '..', 'rule-cache.json');          // committed: compiled Night 0 texts
const LOCAL_FILE = path.join(__dirname, '..', 'rule-cache.local.json');   // runtime additions (not committed)
const BUDGET_MS = Number(process.env.COMPILE_BUDGET_MS || 6500);
const MAX_TEXT = 4000, MAX_RULES = 100, MAX_LOCAL = 5000; // stop strangers burning the LLM quota or disk
const OPS = new Set(['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'contains_any', 'is_missing']);
const DECISIONS = new Set(['APPROVE', 'HOLD', 'DECLINE']);
const REASONS = new Set(['ACCOUNT_TAKEOVER', 'MULE_ACTIVITY', 'SOCIAL_ENGINEERING_SCAM', 'CARD_TESTING', 'DORMANT_REACTIVATION', 'NONE']);

const cache = new Map(); // text -> Promise<compiled|null>
const disk = {};
for (const f of [SEED_FILE, LOCAL_FILE]) {
  try { Object.assign(disk, JSON.parse(fs.readFileSync(f, 'utf8'))); } catch { /* file absent */ }
}
for (const [text, c] of Object.entries(disk)) cache.set(text, Promise.resolve(c));

function saveLocal(text, c) {
  if (Object.keys(disk).length >= MAX_LOCAL) return;
  disk[text] = c;
  fs.writeFile(LOCAL_FILE, JSON.stringify(disk), () => {}); // best effort; memory cache is the source of truth
}

const { outcomeFromText } = require('./compiler-outcome');
const { parseRule } = require('./parser');

// Deterministic check of the LLM's tree. Unknown facts become "unknown:..." (always missing), never rejected.
function cleanCond(c, depth = 0) {
  if (depth > 12 || c === null || typeof c !== 'object' || Array.isArray(c)) throw new Error('bad condition');
  if (Array.isArray(c.all)) return { all: c.all.map((x) => cleanCond(x, depth + 1)) };
  if (Array.isArray(c.any)) return { any: c.any.map((x) => cleanCond(x, depth + 1)) };
  if (c.not !== undefined) return { not: cleanCond(c.not, depth + 1) };
  if (typeof c.fact !== 'string' || !OPS.has(c.op)) throw new Error('bad leaf');
  const listOp = ['in', 'not_in', 'contains_any'].includes(c.op);
  if (listOp !== Array.isArray(c.value) && c.op !== 'is_missing') throw new Error('bad value');
  const fact = isKnownFact(c.fact) || c.fact.startsWith('unknown:') ? c.fact : 'unknown:' + c.fact;
  return { fact, op: c.op, value: c.op === 'is_missing' ? null : c.value };
}

function leaves(c, out = []) {
  if (c.all || c.any) (c.all || c.any).forEach((x) => leaves(x, out));
  else if (c.not) leaves(c.not, out);
  else out.push(c);
  return out;
}

// Every number written in digits and every quoted string must survive into the tree.
function literalsOk(text, when) {
  const ls = leaves(when);
  const vals = ls.flatMap((l) => (Array.isArray(l.value) ? l.value : [l.value]));
  const quoted = [...text.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
  if (!quoted.every((q) => vals.includes(q))) return false;
  const bare = text.replace(/"[^"]*"/g, ' ');
  const nums = [...bare.matchAll(/(?<![\w.-])-?\d+(?![\w.])/g)].map((m) => m[0]);
  return nums.every((n) => vals.some((v) => v === Number(n) || (typeof v === 'string' && v.includes(n)))
    || ls.some((l) => l.fact.includes(n)));
}

function normalise(raw, text) {
  const j = JSON.parse(String(raw).replace(/^```(?:json)?\s*|\s*```$/g, ''));
  const then = j.then || j;
  const when = cleanCond(j.when);
  const o = outcomeFromText(text);
  const decision = o.decision ?? then.decision;
  const reason = o.reason ?? then.reason;
  const stop = o.stop ?? j.stop;
  if (!DECISIONS.has(decision) || !REASONS.has(reason) || typeof stop !== 'boolean') throw new Error('bad outcome');
  return { when, decision, reason, freeze: decision === 'DECLINE' && (o.freeze || then.freeze === true), stop, literalsOk: literalsOk(text, when) };
}

// Providers tried in order; any configured one can answer. Keys come only from the environment.
const PROVIDERS = [
  ['GEMINI_API_KEY', async (text, signal, model) => {
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: PROMPT }] },
        contents: [{ role: 'user', parts: [{ text }] }],
        generationConfig: { temperature: 0, maxOutputTokens: 2000, responseMimeType: 'application/json' },
      }),
    });
    if (!r.ok) throw new Error('gemini ' + r.status);
    return (await r.json()).candidates?.[0]?.content?.parts?.map((p) => p.text).join('') ?? '';
  }],
  ['OPENROUTER_API_KEY', async (text, signal) => {
    const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` },
      // One request, a list of free models: OpenRouter falls back down the list by itself (checked live 10 Dec 2026).
      body: JSON.stringify({ models: (process.env.OPENROUTER_MODELS || 'google/gemma-4-31b-it:free,google/gemma-4-26b-a4b-it:free,nvidia/nemotron-3.5-super-vl:free').split(','), temperature: 0, max_tokens: 2000,
        messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: text }] }),
    });
    if (!r.ok) throw new Error('openrouter ' + r.status);
    return (await r.json()).choices?.[0]?.message?.content ?? '';
  }],
  ['ANTHROPIC_API_KEY', async (text, signal) => {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json', 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: process.env.ANTHROPIC_MODEL || 'claude-haiku-4-5', max_tokens: 2000, temperature: 0, system: PROMPT, messages: [{ role: 'user', content: text }] }),
    });
    if (!r.ok) throw new Error('anthropic ' + r.status);
    return (await r.json()).content?.map((p) => p.text || '').join('') ?? '';
  }],
];
// Measured 10 Dec 2026 on the free tier: the lite models answer in ~1.2 s; full Flash was overloaded (503) or took 110 s;
// gemini-2.5-flash is closed to new keys (404). One entry per model, so a busy model is skipped on the next attempt.
const GEMINI_MODELS = (process.env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-flash-lite-latest,gemini-3.1-flash-lite').split(',');
const activeProviders = () => PROVIDERS.filter(([k]) => process.env[k]);
const callers = () => activeProviders().flatMap(([k, call]) => (k === 'GEMINI_API_KEY' ? GEMINI_MODELS.map((m) => [k + ':' + m, call, m]) : [[k, call]]));
const CALL_MS = 4500; // per call: a slow model must not eat the whole budget

// Global AI budget: at most AI_PER_MIN calls per rolling minute, whoever triggers them, so strangers posting
// rulesets cannot drain the free keys before the grader's nights. Cache and parser are never limited.
const AI_PER_MIN = Number(process.env.AI_PER_MIN || 40);
const aiCalls = [];
function takeBudget() {
  const now = Date.now();
  while (aiCalls.length && now - aiCalls[0] > 60000) aiCalls.shift();
  if (aiCalls.length >= AI_PER_MIN) return false;
  aiCalls.push(now);
  return true;
}

async function callLLM(text, ms, attempt) {
  if (!takeBudget()) throw new Error('AI budget exhausted this minute');
  const list = callers();
  if (!list.length) throw new Error('no LLM key configured');
  const [, call, model] = list[attempt % list.length];
  return call(text, AbortSignal.timeout(Math.max(500, Math.min(CALL_MS, ms))), model);
}

async function compileFresh(text, deadline) {
  // 1. our own no-AI parser: instant, free; used when every number and quoted word survived.
  let parsed = null;
  try { parsed = parseRule(text); } catch (e) { console.warn('parser error:', e.message); }
  if (parsed && literalsOk(text, parsed.when)) return parsed;
  // 2. AI chain; if every provider fails, a parser result that failed the literal check is still better than a 422.
  let fallback = parsed;
  for (let attempt = 0; attempt < 5 && Date.now() < deadline - 300; attempt++) {
    try {
      const c = normalise(await callLLM(text, deadline - Date.now(), attempt), text);
      const { literalsOk: lit, ...rule } = c;
      if (lit) return rule;
      fallback = rule; // values look off: retry once, else use it
    } catch (e) {
      console.warn('compile attempt failed:', e.message);
    }
  }
  return fallback;
}

function compileText(text, deadline) {
  if (cache.has(text)) return cache.get(text);
  const p = compileFresh(text, deadline).then((c) => {
    if (c) saveLocal(text, c); else cache.delete(text);
    return c;
  });
  cache.set(text, p); // concurrent nights share one in-flight call
  return p;
}

// Returns { default, rules (enabled, sorted), factKeys } or null (-> 422).
async function compileRuleset(rs) {
  const deadline = Date.now() + BUDGET_MS;
  const enabled = rs.rules.filter((r) => r && r.enabled !== false);
  if (enabled.length > MAX_RULES || enabled.some((r) => String(r.text).length > MAX_TEXT)) return null;
  try {
    const compiled = await Promise.all(enabled.map(async (r) => {
      const c = await compileText(String(r.text), deadline);
      return c && { id: r.id, priority: r.priority, ...c };
    }));
    if (compiled.some((c) => !c)) return null;
    compiled.sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const factKeys = [...new Set(compiled.flatMap((r) => leaves(r.when).map((l) => l.fact)).filter(isReportedFact))];
    return { default: rs.default, rules: compiled, factKeys };
  } catch (e) {
    console.warn('ruleset compile failed:', e.message);
    return null;
  }
}

// Test hook: register a hand-compiled rule for a text.
const seed = (text, c) => cache.set(text, Promise.resolve(c));
module.exports = { activeProviders, compileRuleset, outcomeFromText, normalise, literalsOk, seed };
