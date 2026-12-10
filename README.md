# Night Watch: a real-time fraud rule engine

Our entry for **Mission 01 "Night Watch"** of the Byte City AI Hackathon, RUET CSE Fest 2K27.

- **Live URL:** https://byte-city-night-watch-poap.onrender.com  (`GET /health` returns `{"status":"ok"}`)
- **Deployed commit:** `8069557` (later commits change only this README)
- **Team:** Team Opus (BRAC University), reference RCF27-HACK-E0QD8A

## What it does
A bank's fraud desk writes its rules in plain English and changes them during the night. Night Watch enforces those rules in real time. Every bank event of a night (logins, SIM swaps, transfers, card payments, salaries, analyst verdicts and so on) is sent to `POST /decide`. For each one, the service answers APPROVE, HOLD (for a human analyst), DECLINE or ACK. Each answer also says which rules matched, which facts they used, and the account balance afterwards.

## The four hard parts and how we solved them
1. **Rules arrive as English sentences.** The desk writes rules in free English, and each sentence must become an exact rule tree using only the official keyword table. Our translator works in layers: a sentence it has already translated is reused at once; otherwise our own phrase reader (plain code, no AI) handles the desk's standard wording; anything it cannot read goes to an AI model as a backup. Our code checks every AI result: only allowed operators, every number and quoted word must survive, and the outcome words are read a second time from the text. If no layer gives a valid rule in time, the service answers `422 COMPILATION_FAILED`, as the spec allows.
2. **Money must always add up.** Each account keeps a balance and a held amount; available = balance minus held. Each night's events are processed one at a time, in order, so a burst of requests on the same account can never spend the same Taka twice. Analyst verdicts release a hold (fraud) or capture it (legit). A frozen account declines every payment out for the rest of the night, but money coming in is still credited.
3. **Delivery is messy.** Events are re-sorted by their sequence number. A missing event is waited for `gap_timeout_ms` (1.5 s, plus 1 s of allowance for network delay) and then given up; if it arrives later it gets `409 STALE_SEQ`. A duplicate gets exactly the first answer, and a changed payload under the same number gets `409 PAYLOAD_MISMATCH`.
4. **Rules count the past.** We keep every event of the night and compute each of the 49 counters (for example "failed logins in the last 45 minutes") from that history when a rule needs it. A rule added in the middle of the night still sees the whole night.

We apply the bank's rules exactly as written and add no fraud checks of our own, because the spec says extra checks make answers wrong.

## API
| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | `200 {"status":"ok"}` |
| POST | `/decide` | one event in, one decision out (JSON) |

Errors return a status and `{"error":"<CODE>"}`: `400` (MALFORMED_JSON, MISSING_FIELD, INVALID_FIELD, UNKNOWN_TYPE, UNKNOWN_SESSION, UNKNOWN_ACCOUNT), `409` (PAYLOAD_MISMATCH, STALE_SEQ), `422` (COMPILATION_FAILED).

## Tech stack
- Node.js 20+, plain JavaScript, using only Node's built-in modules (no npm dependencies)
- All state in memory, one process (no database: each night is small and isolated)
- Rule translator in layers: remembered sentences, then our own phrase reader, then AI backups (Google Gemini 3.5 Flash-Lite via the Gemini API, Google Gemma 4 31B via OpenRouter), all checked by our validator
- Hosting: Render (free web service), with an UptimeRobot check on `/health`
- A simple operations console page at the site root: send an event, see the decision

## How to run locally
```
git clone https://github.com/yushaaanan-design/byte-city-night-watch.git
cd byte-city-night-watch
# set your own keys in the environment (never commit them): GEMINI_API_KEY, and optionally OPENROUTER_API_KEY
#   PowerShell: $env:GEMINI_API_KEY = "..."    bash: export GEMINI_API_KEY=...
npm start      # runs node src/server.js; listens on PORT (default 3000)
```
Tests: `npm test` (self-check: Night 0 replay, error codes, gaps, money, holds, rules, a 30-request burst).

## AI tools used (required by the rulebook)
- **Claude Code (Anthropic, Claude Opus models):** coding assistant for writing the code, the tests, this README and our planning notes. Every team member has read and can explain the code.
- **Google Gemini 3.5 Flash-Lite (Gemini API) and Google Gemma 4 31B (free, via OpenRouter):** backup rule translators inside the service for rule sentences our own phrase reader cannot handle; our code validates every result. Customer memo text and event data are never sent to them.

## Libraries and credits
- No third-party packages: the server uses only Node.js built-in modules.
- AI APIs called over HTTPS: Google Gemini API, OpenRouter.
- Design ideas from public docs: the Resequencer pattern (Enterprise Integration Patterns), Stripe idempotency keys, two-phase (pending/post/void) transfers as in TigerBeetle.

## Security
- The API keys live only in the host's environment settings; `.env` is git-ignored.
- Only rule text is sent to the AI; event data and memos never are.
- AI output is treated as data: validated against a fixed list, never executed.
- Request size is limited, AI calls are capped per minute so outside traffic cannot drain the keys, and every request is guarded so one bad event cannot crash the server.

## Known limits
- State is in memory, so a server restart loses the nights in progress.
- What we would do next: persist each night's events and replay them on boot, or run one Cloudflare Durable Object per night.

## Team
**Team Opus**, BRAC University
- Shanel Akhter
- Mesbah Omar
- Yusha Aanan Ahasan
- Meshkatul Arefin
