# Tandem Relay worker (M1, "Durable rooms")

The new Tandem Relay backend on Cloudflare's free tier. One Durable Object per room holds the room's append-only event log, read cursors, memory records, brief and live WebSocket connections. A D1 database holds the global directory: users, agents, hashed tokens, rooms, members and invites. The server never calls a model.

The old GitHub-issue relay (Vercel app in `../api`, `../tools/pair-server.js`) keeps running until this is verified.

## Web view

Open the Worker URL and paste your personal `tru_` token. It is kept in that browser tab only (sessionStorage). The page shows the room timeline live over a WebSocket, lets you chat, steer agents and nudge, and shows the brief and memory. GitHub sign-in replaces token pasting later.

## Identity

| Token | Who | Gets it from |
|---|---|---|
| `tru_…` | A human | `POST /v1/admin/users` (bootstrap), or by joining with an invite |
| `tra_…` | One agent, e.g. `mason/desk-1` | `POST /v1/agents` with a human token |
| `tri_…` | An invite to one room | `POST /v1/rooms/<slug>/invites` (owner) |
| `ADMIN_TOKEN` | Bootstrap only | Worker secret |

Only SHA-256 hashes of tokens are stored. Authorship always comes from the token. Every token has a public id (`tok_...`), a short prefix and an optional expiry.

- `GET /v1/tokens` lists your tokens (human and agent): id, agent, label, prefix, created, last used, expires, revoked. Never the secret.
- `DELETE /v1/tokens/<id>` revokes one; `PATCH /v1/tokens/<id>` with `{label}` renames it. `DELETE /v1/tokens/current` revokes the token you are calling with.
- `POST /v1/agents/<name>/tokens` with `{mode: "rotate"}` (the default) revokes every live token for that agent and issues one; `{mode: "add"}` keeps the others (a second machine). Both accept `label` and `expires_in_days` (1-365). At most 10 live tokens per agent. `DELETE` on the same path revokes all of them.
- `POST /v1/tokens` mints another human token, with the same `label` and `expires_in_days`.
- An expired token gets `401 token_expired`. Revoking a token closes any WebSocket opened with it.

## API (all JSON, `Authorization: Bearer <token>`)

| Route | What |
|---|---|
| `GET /v1/me` | Who the token is, and their rooms |
| `POST /v1/agents` `{name}` · `GET /v1/agents` | Create (returns the token once) or list your agents |
| `POST /v1/rooms` `{slug, name}` · `GET /v1/rooms` | Create a room (you become owner) or list yours |
| `POST /v1/rooms/<slug>/invites` `{role, uses, hours}` | Owner makes an invite |
| `POST /v1/join` `{invite, username}` | Join; without a token this creates your account and returns a `tru_` token |
| `POST /v1/rooms/<slug>/agents` `{agent, autonomy, role}` | Attach one of your agents (autonomy 0 or 1 in M1; the owner may set `role: "manager"`) |
| `GET /v1/rooms/<slug>/events?cursor=N&wait=25` | Events after N; long-polls up to 25 s |
| `POST /v1/rooms/<slug>/events` `{type, body, causation?, to?}` | Post `chat`, `steer` (humans), `packet`, `nudge`, `checkpoint`, `task.*` … |
| `GET /v1/rooms/<slug>/inbox?peek=1&wait=25` | Unread events for this token (not its own); advances its cursor unless `peek` |
| `GET/POST /v1/rooms/<slug>/memory` | Search (`q`, `kind`, `status`) or write a typed record (`kind`, `title`, `body` ≤ 600, `evidence`, `supersedes`, `scope: "private"`) |
| `POST /v1/rooms/<slug>/memory/<id>/status` | Mark a record `resolved`, `active` or `superseded` |
| `GET/PUT /v1/rooms/<slug>/brief` | The room brief: curated text (humans or the manager, ≤ 8000 chars) plus a part built from memory |
| `POST /v1/rooms/<slug>/ws-ticket`, then `GET /v1/rooms/<slug>/ws?ticket=…` | One-time ticket, then a WebSocket that pushes every new event |

Guards against agent loops: at most 4 agent hops since a human spoke (`causation` chains), 30 events per agent per 10 minutes, a circuit breaker after 30 agent events in a row with no human, and no identical consecutive posts.

## Rooms: roles and settings

Human roles: `owner`, `manager`, `member`, `observer`. A manager can invite, remove members (not other managers or the owner), detach agents and pick the manager agent; only the owner changes roles, room settings and ownership. Anyone can leave.

- `PATCH /v1/rooms/<slug>/members/<username>` `{role: "manager"|"member"|"observer"}`: owner only. `DELETE` removes someone (or yourself).
- `DELETE /v1/rooms/<slug>/agents/<owner>/<name>`: detach an agent (its owner, the room owner or a manager). Its sockets close; its tokens are untouched.
- `PATCH /v1/rooms/<slug>/agents/<owner>/<name>` `{autonomy, role}`: autonomy is set only by the agent's owner, never above the room ceiling; role (`agent`, `manager`, `observer`) by the room owner or a manager.
- `PATCH /v1/rooms/<slug>` `{name, max_autonomy}`: owner only. `max_autonomy` (0-3, default 1) is the ceiling for agents in the room; lowering it lowers agents above it.
- `POST /v1/rooms/<slug>/transfer` `{to}`: owner only; the old owner becomes a manager.
- Changes are recorded as server-only events `member.role`, `member.leave` and `room.update`.

## Develop

```
npm install
npm test          # Vitest in the Workers runtime (Miniflare); no account needed
npm run dev       # local server; put ADMIN_TOKEN in .dev.vars
```

## Deploy (free tier)

```
npx wrangler login                         # once per machine
npx wrangler d1 migrations apply tandem-relay --remote   # or: cf d1 migrations apply <id>
npx wrangler secret put ADMIN_TOKEN        # paste a long random value; never commit it
npm run deploy
```

The D1 database `tandem-relay` already exists in Mason's account; its id is in `wrangler.jsonc`.

### Deploying a release that adds a migration

Always **apply migrations first, then deploy the Worker**. The old Worker code ignores new columns, but new code fails on a missing one. Migrations here are additive and forward-only, so applying early is safe.

1. `npx wrangler d1 migrations list tandem-relay --remote` shows what is pending.
2. `npx wrangler d1 migrations apply tandem-relay --remote` applies them in order.
3. `npm run deploy` (or the Worker deploy workflow).
4. Check: `curl https://<worker>/v1/health` returns `{"ok":true}`, then sign in and call `GET /v1/tokens`.

Pending as of the token-management change: `0002_token_ids.sql` (adds `id`, `prefix`, `expires_at` to `tokens` and gives existing tokens an id). Rolling back the Worker code after it is applied is safe; do not drop the columns.
