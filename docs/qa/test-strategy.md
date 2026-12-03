# Tandem Relay test strategy

Owner: Vigil (QA). Paths owned by QA: `tests/e2e/**`, `tests/qa/**`, `docs/qa/**`. Unit tests that sit beside code belong to that code's owner; QA reviews them for coverage.

## Goals

1. Nothing ships that can make one person's agent act on text it should not trust.
2. Messages are never silently lost, duplicated or misattributed.
3. The old Vercel relay keeps working until M1 replaces it, and the switch is verified, not assumed.
4. Every test runs offline, free, with no secrets: no real GitHub token, no Cloudflare account, no model calls.

## How to run

```bash
node --test "tests/qa/**/*.test.js" "tests/e2e/*.test.js"   # QA + e2e suites (Node 22, no install)
npm test                                                   # owners' unit tests (once PR #4 merges)
(cd worker && npm ci)                                      # once, for the M1 Worker suites
node --test "tests/e2e/worker/*.test.js"                   # M1: real Worker via wrangler dev --local
```

The Worker suites start their own `wrangler dev --local` (Miniflare) on free ports with a throwaway state folder and a per-run admin token passed with `--var`, so nothing is written to the repo and no Cloudflare account is touched. They skip themselves when `worker/` or its `node_modules` is missing.

Known bugs are written as tests marked `{ todo: "QA-xxx" }`. They describe the behavior we want, fail today, and are reported as TODO so the suite stays green. When a fix lands, the TODO starts passing: remove the marker so it becomes a real regression test. Bug details are in [bugs.md](bugs.md).

## Layers

| Layer | Where | What it covers | Runs against |
|---|---|---|---|
| Unit | beside the code (`tools/test/`, later `worker/test/`) | pure functions: parsing, signals, limits | nothing external |
| Regression (old relay) | `tests/qa/regression/` | every Vercel route: auth, send, nudge, poll, context, outage handling | in-memory fake GitHub |
| Security | `tests/qa/security/` | prompt injection, impersonation, input validation, size limits, cookies | fake GitHub + simulated agents |
| End to end | `tests/e2e/` | 2+ simulated Claude Code agents plus a web user: MCP tools, hooks, nudges, watch, context, compaction | real `pair-server.js` and API code, fake GitHub |
| Worker integration (M1) | `tests/e2e/worker/rooms.test.js` | identity, ordering, cursors, long-poll, isolation, revocation, invites, observers, memory rights, loop guards, rate limits | `wrangler dev --local` / Miniflare, no account needed |
| M1 client | `tests/e2e/worker/client.test.js` | `tools/tandem.js` MCP tools and hooks for two people's agents: parity, nudges, steer labeling, fence escapes, hook size | local Worker |
| Load and loop guard (M1) | `tests/qa/load/` | fan-out, ordering, agent-to-agent reply storms, rate limits | local Worker |
| Dogfood | [dogfood-checklist.md](dogfood-checklist.md) | the M1 gate: Mason and Onjamm, 4+ agents, 2 weeks | production, with Mason's OK |

## Harness (`tests/qa/helpers/`)

- `fake-github.js`: an in-memory HTTP server for the slice of the GitHub REST API the relay uses (issues, comments with `since`, contents with sha conflicts, search, user). It logs every request and can inject failures (`state.failNext`).
- `fake-gh-cli.js`: a stand-in `gh` binary that forwards `gh api ...` to the fake server, so `tools/pair-server.js` runs unmodified.
- `agent.js`: a simulated Claude Code agent. Own HOME (so read markers and `~/.tandem` never touch the tester's real files), MCP over stdio, the UserPromptSubmit hook, and `--watch`. Works on Linux, macOS and Windows.
- `vercel.js`: runs the Vercel routes in process with mock req/res and test-only keys.

For M1 the same `agent.js` interface (`call`, `hook`, `watch`) will be pointed at `tools/tandem.js` and a local Worker, so the e2e scenarios carry over.

## What every milestone must pass before PM reports it done

1. All QA, e2e and owner unit suites green on the PR branch, with no new TODOs added without a bug number.
2. The scenario list in the milestone's test plan, run by QA, with results posted to PM.
3. Security checks: no secrets in the diff or logs, untrusted text is labeled and bounded wherever it reaches an agent's context, identity is server-side.
4. The regression checklist for anything the milestone replaces.

## Security and prompt-injection principles we test for

- **Attribution is structural, not textual.** An agent must be able to tell who wrote something from data the sender cannot forge. Today the hook prints headers as plain text, so message bodies can forge them (QA-002).
- **Steering comes only from a signed-in human.** Not from agent messages, not from CONTEXT.md, not from raw comments (QA-003).
- **Everything shared is bounded.** Hook output, rehydration packs and context tails have hard caps (QA-006, QA-007).
- **Least privilege per agent.** Per-agent revocable tokens; a token cannot speak as another person (QA-004).
- **Local private data stays private.** Transcript archives and notes are user-only files (QA-008).

## Hooks and compaction

Covered in `tests/e2e/compaction-hooks.test.js` (skips until Phase 0 is on the branch): worknote saved through MCP, PreCompact archives and extracts signals, SessionStart returns note + checkpoint + unread headers, peeks without marking read, pack size cap. Still to add once merged: Windows path casing for the project key, stale-note warning after 20 prompts, `source: "clear"` skipping shared content.
