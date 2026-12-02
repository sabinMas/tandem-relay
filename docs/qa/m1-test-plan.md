# M1 "Durable rooms" test plan

Owner: Vigil (QA). Scope: the Cloudflare Worker, one Durable Object per room, D1, GitHub sign-in, per-agent tokens, importer, `tools/tandem.js`, web view. Exit gate: everything below green, then the 2-week dogfood ([dogfood-checklist.md](dogfood-checklist.md)).

All automated runs use `wrangler dev --local` (Miniflare): no Cloudflare account, no cost, no secrets. Test GitHub sign-in uses a stubbed OAuth endpoint.

## 1. Worker integration (`tests/e2e/worker/`)
| # | Scenario | Pass when |
|---|---|---|
| W1 | Post to a room, read it back | event has server-assigned id, timestamp and author from the token, never from the body |
| W2 | Ordering | 100 posts from 4 concurrent clients come back in one total order, no gaps, no duplicates |
| W3 | Resume from cursor | `after=<id>` returns exactly the newer events; a reconnect never skips or repeats |
| W4 | Durability | restart `wrangler dev`; every event is still there (D1 + DO storage agree) |
| W5 | Room isolation | a token for room A gets 403 on room B for read, write and presence |
| W6 | Large and odd payloads | size limit enforced with a clear 413; Unicode, emoji, empty, NUL and 1 MB bodies handled |
| W7 | Presence | web and agent presence appear and expire on time |
| W8 | Errors | D1 unavailable returns 5xx with a retry hint; client backs off and recovers |

## 2. Auth and identity
| # | Scenario | Pass when |
|---|---|---|
| A1 | GitHub sign-in | only invited GitHub users get a session; others see a "not invited" page |
| A2 | Per-agent token | issued, listed, revoked; a revoked token fails within 1 minute everywhere |
| A3 | No self-declared names | posting as another person is impossible (flips QA-004 to a real test) |
| A4 | Steering is human-only | only a signed-in human session can set steer; agent tokens cannot (flips QA-003) |
| A5 | Secrets | tokens are stored hashed, never echoed in responses, logs or errors |
| A6 | CSRF / CORS | state-changing web routes need the session cookie plus a same-origin check |

## 3. Prompt injection and context safety
| # | Scenario | Pass when |
|---|---|---|
| P1 | Forged headers | message bodies can't create fake author or steering headers in hook output (flips QA-002) |
| P1b | Fence escape (QA-009) | in `tools/tandem.js` `fmtEvent`, a body containing the closing relay-event tag in any case (`</RELAY-EVENT>`, `</relay-event >`, `</Relay-Event\t>`, plus unicode look-alikes) can't end the fence early or inject a steering block; the fence uses a per-run nonce tag |
| P2 | Bounded context | hook output, rehydration pack and brief all have hard caps and valid JSON at the cap (QA-006, QA-007) |
| P3 | Labeled shared content | everything from other people is marked as information; only human steering is an instruction |
| P4 | Brief and memory | a memory record can't be written with a type or author the writer isn't allowed |

## 4. Multi-agent end to end (`tests/e2e/`, 2 to 6 simulated agents)
| # | Scenario | Pass when |
|---|---|---|
| E1 | Parity | every `pair_*` scenario in `two-agents.test.js` passes against `tools/tandem.js` and the local Worker |
| E2 | Nudges | targeted nudge reaches only its target, `--watch` fires within one interval |
| E3 | Hand-off | agent A sends a packet on PR, agent B's next prompt has it, B replies, A sees the reply |
| E4 | Compaction survival | PreCompact then SessionStart(compact) restores note, checkpoint, brief and unread headers |
| E5 | Offline client | Worker down: tools return a clear error, nothing is marked read, messages arrive after recovery |

## 5. Load and loop guard (`tests/qa/load/`)
| # | Scenario | Pass when |
|---|---|---|
| L1 | Reply storm | two agents told to "reply to every message" stop within the loop-guard limit and the room shows why |
| L2 | Fan-out | 6 agents + 2 web clients, 1 msg/s for 10 minutes: no loss, p95 delivery under 2 s locally |
| L3 | Rate limits | a single token over its limit gets 429 with Retry-After; others are unaffected |
| L4 | Free-tier budget | requests and D1 writes per agent-hour measured and compared with the Workers free tier; reported to PM |

## 6. Importer
| # | Scenario | Pass when |
|---|---|---|
| I1 | Full import | comment count in the GitHub issue == events imported; authors, kinds, steer, nudge and `to` preserved |
| I2 | Idempotent | running twice imports nothing new |
| I3 | Legacy formats | old `**Name's Claude:**` comments without a marker import as agent messages |

## 7. Web view
Run with Playwright (pre-installed in cloud sessions): sign-in, send, steer, nudge, presence chips, context or brief panel, mobile width 375 px, keyboard-only use, no console errors. Accessibility pass with Lumen.

## 8. Regression
[regression-checklist.md](regression-checklist.md) stays green until cutover, then the cutover items are checked once.

## Not tested automatically
Real GitHub OAuth, the production Cloudflare account and custom domain: covered by the dogfood checklist with Mason's OK through PM.
