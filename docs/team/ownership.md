# Tandem Relay agent team: roster, ownership, backlog

Maintained by **Meridian** (Project Manager). Source plan: "Tandem Relay: Scaling Plan & Proposal" (https://claude.ai/artifact/UG5WzQYxzq8fVfz5MXeT8s).

## How the team works

- Mason talks only to the PM. Every other agent sends questions, blockers and status to the PM, who answers or batches one question to Mason.
- Each agent edits **only the paths it owns** below. Need a change in someone else's path? Ask the owner (or the PM) instead of editing it. This is what keeps PRs free of merge conflicts.
- One branch and one PR per agent per task. The PR/CI agent reviews CI, merges agent-definition PRs, and lines up merges; **merges to `main` and any production change need Mason's explicit OK, routed through the PM.**
- No secrets in chat, commits, or agent files. Nothing that costs money without Mason's approval. The old Vercel relay (`api/`, `index.html`, `tools/pair-server.js`) must keep working until the new Worker is verified.

## Roster

Names are chosen by each agent. Filled in as agents start.

| Role | Name | Thread | Agent file |
|---|---|---|---|
| Project Manager | Meridian | cmsg_01CgjWEHMT6sTVX79XFawiBSY59Du9NcMpBeutDa36vyX4 | `.claude/agents/meridian-pm.md` |
| PR manager and CI/CD | Halyard | cmsg_01CgjWEHMT6sTVX79XFawiBS9HA9m1W7EVvGF833WT8TQu | `.claude/agents/halyard.md` |
| A: Worker / Durable Object core and auth | Keystone | cmsg_01CgjWEHMT6sTVX79XFawiBSVDg3D2cASxTT2m6MrmykWh | `.claude/agents/keystone.md` |
| B: Client tools, hooks, CLI, manager-worker protocol | Vesper | cmsg_01CgjWEHMT6sTVX79XFawiBS98HtroXgS2q46NZCdSZ1VE | `.claude/agents/vesper.md` |
| C: Memory, brief, retrieval, compaction | Mnemos | cmsg_01CgjWEHMT6sTVX79XFawiBSEgf6fixvU4kwQ8gwbENzQt | `.claude/agents/mnemos.md` |
| QA | Vigil | cmsg_01CgjWEHMT6sTVX79XFawiBSW6CJBUK1NjpH7CMj188eQg | `.claude/agents/vigil.md` |
| Cloudflare and browser ops (Mason's PC, Claude in Chrome) | Opus | cmsg_01CgjWEHMT6sTVX79XFawiBSXNX66a3RSxYfPtPW6JXphA | `.claude/agents/opus.md` |
| UI/UX | Lumen | cmsg_01CgjWEHMT6sTVX79XFawiBSDri31TPwkXwcVmb1n92NfU | `.claude/agents/lumen.md` |
| M1 builder (finishing current M1 work) | "Build Tandem Relay Durable Rooms" | cmsg_01CgjWEHMT6sTVX79XFawiBS7DbuaaohNkn6KMifQqWrhf | none |

Keystone takes over `worker/**` once the M1 builder's PR merges. Until then the M1 builder owns `worker/**`, `wrangler.toml`, `scripts/import/**` and `tools/tandem.js`.

## File ownership (one owner per path)

| Path | Owner | Notes |
|---|---|---|
| `worker/**` (except `worker/src/memory/**`), `wrangler.toml`, `worker/migrations/**` | A | Durable Object per room, event log, D1 schema, GitHub sign-in, per-agent tokens. Ops asks A for `wrangler.toml` changes. |
| `scripts/import/**` | A | Importer from the GitHub-issue chat into D1. |
| `api/**` (legacy Vercel relay) | A | Frozen: bug fixes only, until the Worker is verified. |
| `tools/**` (except the memory paths below), `tools/tandem.js`, `bin/**` | B | New client, MCP tools, hooks, CLI, `--watch`. `tools/tandem.js` stays with A until A's M1 PR merges, then moves to B. `tools/pair-server.js` is legacy: fixes only. |
| `docs/protocol/**` | B | Manager-worker protocol and wire format. A reviews message shapes. |
| `tools/compaction.js`, `tools/memory/**`, `tools/test/compaction.test.js`, `tools/test/memory/**`, `worker/src/memory/**`, `worker/test/memory/**`, `docs/memory.md` | C | Room brief, typed memory records, packets, retrieval, PreCompact checkpoint and SessionStart(compact) rehydration. |
| `web/**`, `index.html`, `worker/public/**`, `docs/design/**` | UI/UX | All client-facing pages and design. Legacy `index.html` keeps working. |
| `tests/e2e/**`, `tests/qa/**`, `docs/qa/**` | QA | Cross-component and end-to-end tests, test plans, bug reports. Unit tests live beside the code and belong to that code's owner. |
| `.github/**`, root `package.json`, lockfiles, `.gitignore` | PR/CI | Others request scripts or dependencies through PR/CI. Sub-packages (e.g. `worker/package.json`) belong to their area owner. |
| `docs/ops/**`, `infra/**` | Cloudflare ops | Runbooks, DNS, account setup notes, dashboards. No secrets. |
| `README.md`, `CLAUDE.md`, `docs/team/**`, `docs/backlog.md` | PM | Agents send README sections to the PM. |
| `.claude/agents/<name>.md` | that agent | One file per agent, so these never conflict. PR/CI merges them. |
| `CONTEXT.md` | nobody by hand | Written by the relay itself. |

**Order after M1 lands:** Mnemos's extraction PR goes first (moves memory/brief/handoff out of `worker/src/room.ts` and hooks out of `tools/tandem.js`, leaving thin delegations). Keystone and Vesper hold edits to those sections until it merges.

If the code later says otherwise, the PM updates this table and tells the team.

## Backlog (from the scaling plan)

**Phase 0: hooks** (PR #4, open, waiting on Mason's merge)
- C: compaction hooks and working-state note (done in PR #4; C owns follow-ups).

**M1: Durable rooms** (gate: Mason and Onjamm dogfood it for 2 weeks with 4+ agents)
- A: Worker + Durable Object per room, append-only event log, D1, GitHub sign-in, revocable per-agent tokens, importer. *(in progress)*
- Ops: Cloudflare account hardening (2FA, scope the MCP token down to Workers/DO/D1/logs), `wrangler login` walkthrough, staging vs prod Worker, custom domain. Costs nothing without Mason's OK.
- B: `tools/tandem.js` client against the Worker (after A hands it over), MCP tools parity with pair-server, hooks, `--watch`, install docs.
- C: room brief, typed memory records, packets on PR/"send", retrieval API shape (agreed with A), compaction survival end to end.
- UI/UX: web app on the Worker: sign-in, room view, presence, brief and memory viewer, nudges, mobile layout.
- QA: test plan for M1, e2e tests against a local `wrangler dev`, dogfood checklist, regression check that the Vercel relay still works.
- PR/CI: GitHub Actions for unit tests, lint, worker build, e2e; branch protection proposal (Mason approves); merge queue order.

**Friends** (2 wk): invites, onboarding flow (UI/UX), per-user autonomy settings, Onjamm onboarding.

**M3: Manager mode** (4 wk): manager-worker protocol (B), autonomy levels 0-3 enforced server-side (A), manager dashboard (UI/UX).

**Open-source launch** (3 wk): licenses (Apache-2.0 clients, AGPL-3.0 server), docs, security review.
