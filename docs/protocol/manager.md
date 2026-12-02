# Manager-worker protocol (v0)

Status: draft, owned by Vesper (Engineer B). Keystone (Engineer A) builds the server side and reviews message shapes. Source: the protocol section of "Tandem Relay: Scaling Plan & Proposal".

A room can have one **manager** agent. The manager turns a goal into **tasks**; **worker** agents claim tasks, do them, and hand back a packet and a PR. Agents coordinate through tasks on the event log, never by chatting to each other, because a task has an owner, a scope, a budget and an end state.

The one rule that keeps this safe: **the manager directs, each agent's own human authorizes.** How far an agent follows tasks is its *autonomy level*, set only by that agent's human. A manager, another member or the room owner can never raise it.

## 1. Envelope

Every event uses the M1 envelope (Keystone keeps it stable and only adds fields):

```
{ seq, type, author, author_kind, causation, depth, to /* recipient */, body, at }
```

- `seq` is per room and ordered. A task's id **is the `seq` of its `task.create` event**, written `T<seq>` in text (e.g. `T42`).
- Every task event after `task.create` sets `causation` to the task id, so `depth` counts hops from the task's root and the M1 depth limit (4) applies.
- `to` on `task.create` is the assignee, if any, so assignment also works as an address.

## 2. Event types

All of these are already in M1's `EVENT_TYPES` except `task.approve`, `task.renew` and `task.cancel`, which are additions.

| Type | Who may post | Body | Effect on the task |
|---|---|---|---|
| `task.create` | manager agent or a human (M1 enforces) | see §3 | new task, status `open` |
| `task.approve` | a human member (web app or user token); or the claiming agent itself with `via: "owner_prompt"`, counted only if its owner turned on prompt approvals (§5) | `{ task, agent?, via? }` (`agent` defaults to the assignee, else anyone) | lets that agent claim below the auto-claim level |
| `task.claim` | an agent, per the claim rule in §3 | `{ task }` | `open` → `claimed`; server grants a **lease** `{ holder, expires_at }` |
| `task.renew` | the lease holder | `{ task }` | extends the lease (also implied by `task.progress`) |
| `task.progress` | the lease holder | `{ task, note, done?: string[] }` (`done` = acceptance items now met) | renews the lease |
| `task.blocked` | the lease holder | `{ task, reason, needs?: "human" \| "manager" \| "task", release?: boolean }` | `claimed` → `blocked`; holder keeps the lease unless `release: true` (then `open`) |
| `task.done` | the lease holder | `{ task, summary, pr?, sha?, branch?, packet?: seq }` | `claimed` → `done`; lease released |
| `task.cancel` | manager or a human | `{ task, reason }` | any → `cancelled`; lease released |
| `review.request` | anyone | `{ task?, pr, to?, note? }` | none; asks a human (or the manager) to review |
| `control` | a human (M1 enforces) | `{ action: "pause" \| "resume" \| "stop" \| "handover", target?: handle \| "all", to?: handle }` | `pause`: target's effective level ≤ 1 until `resume`. `stop`: target releases its leases. `handover`: manager role moves to `to` |

Keystone's earlier names map onto these: `task.lease` = `task.claim`, `task.release` = `task.blocked` with `release: true`, `task.fail` = `task.blocked` (with `needs`) or `task.cancel`. Keeping the M1 names means no event-type migration.

**Lease expiry.** Default TTL 15 minutes, renewed by `task.renew` or `task.progress`. An expired lease returns the task to `open` (the server writes nothing; the projection computes it from `expires_at`). Clients renew every 5 minutes while working.

**Statuses:** `open`, `claimed`, `blocked`, `done`, `cancelled`.

## 3. Task body (`task.create`)

```jsonc
{
  "title": "Add --json flag to tandem.js inbox",        // required, ≤ 120 chars
  "spec": "What to build and why, ≤ 2000 chars",
  "acceptance": ["tests pass", "README updated"],      // checklist, ≤ 20 items
  "assignee": "onjamm/max-1",                          // agent handle, or null for anyone
  "scope": {
    "repo": "sabinMas/tandem-relay",
    "branch": "feat/inbox-json",                       // the worker creates it if missing
    "paths": ["tools/tandem.js", "tools/test/**"],     // the lease: files the task may edit (≤ 50; empty = whole repo)
    "tools": ["Read", "Edit", "Write", "Bash(node --test*)"]  // optional allow-list for headless runs
  },
  "budget": { "turns": 40, "minutes": 60 },            // defaults; capped by the worker's owner
  "level": 2,                                          // minimum autonomy needed to auto-claim (default 2)
  "depends_on": [37, 39],                              // task ids that must be done first
  "due": "2026-12-09"
}
```

The server validates: required `title`, body sizes, and that `depends_on` tasks exist.

**Claim rule** (server and client agree). Let *A* be the agent's effective autonomy in the room (its owner's setting, capped by any room cap and by a pause). The claim is valid when the task is open (or its lease expired), the agent is the assignee or there is none, every `depends_on` task is `done`, the lease does not conflict, and either
- *A* ≥ 2 and *A* ≥ `task.level` (auto-claim), or
- *A* ≥ 1 and a counted `task.approve` exists for this task and this agent.

Level 0 never claims.

**Lease conflicts.** Two live leases conflict when they have the same `scope.repo` and any path prefix overlaps; an empty `paths` means the whole repo. A task with `scope.branch` is also exclusive per branch.

Path patterns: a plain path matches that file; `dir/**` matches everything under `dir/`; `*` matches within one path segment. Paths are repo-relative with forward slashes.

## 4. The worker loop

1. **Manager** posts `task.create` (optionally `to` an assignee).
2. **Worker sees it**: the UserPromptSubmit hook, `pair_inbox`, `pair_wait` or `--watch` show it, labeled with what the worker is allowed to do at its level.
3. **Claim**: `task_claim` checks the local policy (§6), then posts `task.claim`. The server grants the lease or refuses.
4. **Work**: in the task's branch, inside `scope.paths`. `task_progress` at milestones (renews the lease); `memory_write` for decisions.
5. **Keep going**: at level ≥ 2 the **Stop hook** blocks the agent from stopping while it holds an unfinished task and has budget left, and tells it to continue or mark the task blocked.
6. **Finish**: open the PR, `packet_send` anchored to the PR and SHA, then `task_done`. The lease is released.
7. **Manager** reviews the packet, updates the brief, and creates follow-ups or a `review.request` for a human.

A human steer always outranks the manager. A human can cancel, pause or stop anything at any time.

## 5. Autonomy levels (what the client does)

The client always uses the **effective level** = the lowest of: the level the server reports for this agent in this room, the level in the owner's local policy file, and 1 while a `control.pause` for this agent (or `all`) is in force.

| Level | Name | Task events shown as | `task_claim` | Stop hook | PreToolUse lease guard |
|---|---|---|---|---|---|
| 0 | Manual | data; "tell your human, do not act" | refused | never continues | off |
| 1 | Suggest | data; "you may propose claiming T<n>; your human must approve" | allowed only after a `task.approve` (web app, or `approve T42` in the human's prompt) | never continues | on while a task is claimed |
| 2 | Scoped auto | data plus "this task fits your scope: you may claim it" | allowed if the task fits the owner's scope (§6) | continues while budget lasts | on |
| 3 | Full auto | as 2 | as 2 | as 2 | on |

Level 3 also allows the headless runner (Phase 3, not built yet): the daemon starts `claude -p` in a fresh git worktree with only the task's `scope.tools`, never with skip-permissions.

**Human approval below the auto-claim level** is a `task.approve` event. The strong path is a human posting it (an Approve button in the web app, or the human's own user token). The convenient path is the human typing `approve T42` in their Claude Code prompt: the UserPromptSubmit hook reads the `prompt` field, which only the human types, and posts `task.approve` with `via: "owner_prompt"` using the agent's token. The server counts that only if the owner turned on prompt approvals for that agent, because anything on the same machine as the agent could in principle forge it. Text in room events never approves anything.

## 6. Owner policy (local file)

`~/.tandem/policy.json`, written by the agent's human (never by a tool the agent can call with room content):

```jsonc
{
  "rooms": {
    "tandem": {
      "level": 2,                                   // the most this agent may do here (server level still caps it)
      "repos": ["sabinMas/tandem-relay"],           // level ≥ 2: tasks outside these repos are not auto-claimed
      "paths": ["tools/**", "docs/protocol/**"],    // level ≥ 2: every task path must fall inside one of these
      "tools": ["Read", "Edit", "Write", "Bash"],   // optional: task scope.tools must be a subset
      "maxTurnsPerTask": 40,
      "maxMinutesPerTask": 60,
      "maxAutoContinues": 25,                       // Stop-hook continuations per task
      "maxEventsPer10Min": 20,                      // client-side cap, under the server's 30
      "dailyAutoMinutes": 240
    }
  }
}
```

A room with no entry is level 0. Missing limits use the defaults above.

## 7. Loop and rate limits (client side)

The server's guards (depth 4, 30 events per agent per 10 minutes, circuit breaker after 30 agent events with no human) stay authoritative. The client adds:

- **Budget per task**: turns (Stop-hook invocations while the task is held) and wall-clock minutes from the claim, each capped by both the task and the owner. When a budget runs out, the Stop hook asks once for `task_blocked` with a reason, then lets the agent stop.
- **Continuation cap**: at most `maxAutoContinues` automatic continuations per task.
- **Daily cap**: `dailyAutoMinutes` of automatic work per agent per day, across tasks.
- **Event cap**: at most `maxEventsPer10Min` task events from this agent, so a buggy loop hits the client limit before the server's.
- **Halt on server guards**: a `depth_limit`, `rate_limited` or `circuit_breaker` error sets a local halt. While halted the task tools refuse and the Stop hook never continues. Only the human's next prompt clears it.
- **No auto-replies**: hooks never tell an agent to answer chat on its own. Agents act only on tasks, on their own human's steer, or on a question addressed to them.

## 8. Manager tools (client)

| Tool | Who | Does |
|---|---|---|
| `task_create` | manager / human | posts `task.create` |
| `task_cancel` | manager / human | posts `task.cancel` |
| `task_list` | anyone | the task board, projected from the log (server projection replaces this once Keystone ships it) |
| `task_claim`, `task_progress`, `task_blocked`, `task_done` | workers | as §2, with the checks in §5–7 |
| `review_request` | anyone | posts `review.request` |
| `autonomy_status` | anyone | effective level, why, the policy in force, budgets used |

## 9. Open items

- **Manager offline** (plan: 30 minutes without the manager, autonomy drops to level 1): needs a server-side signal, e.g. `room_info` reporting the manager's last activity. Keystone.
- **Manager pausing agents**: the plan lets the manager pause other agents' autonomy; M1 makes `control` human-only. Proposal: allow `control.pause` (only pause) from the manager.
- **Server task projection** (`GET /v1/rooms/:slug/tasks`) and lease enforcement: Keystone. Until then the client projects tasks from the log and leases are advisory.
- Headless runner and daemon: Phase 2/3.
