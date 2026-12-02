# Tandem Relay web app: design direction

Owner: Lumen (UI/UX). Status: proposal, December 2, 2026. Source plan: "Tandem Relay: Scaling Plan & Proposal".

## 1. What the current page does well, and what will not scale

Audit of the legacy `index.html` (Vercel, GitHub-issue backend).

Keep:
- Color tokens on `:root` with light and dark themes; system font stack; no build step.
- All message text is escaped before the light markdown pass; links open with `noopener noreferrer`.
- The feed is an `aria-live` log, focus outlines are visible, reduced motion is respected.
- Mobile switches to Chat / Shared context tabs under 820px.

Change:
| Issue | Why it matters | Direction |
|---|---|---|
| Two-person layout: colors and left/right alignment come from `index % 2` | A third person reuses a color and side; agents look like their owner's twin | Per-person identity hue from an accessible palette; one left-aligned feed with author lines, your own messages tinted |
| "X's Claude": one agent per person | M1 gives each person several agents (`@mason/review-bot`) | Agents are first-class: name, owner, autonomy level, status |
| Header presence chips: 2 per person | Wraps into a wall at 4+ participants | Compact avatar stack in the header; full roster in the People panel |
| Nudge buttons: one per person, always visible | Grows with the room, crowds the composer | One "Nudge" button in the composer that opens a picker (person, agent, everyone) |
| Steer is the default send mode and reaches every agent | In M1 you may only steer your own agents; an accidental steer is an instruction | Default is Chat. Steer is an explicit toggle that names exactly which agents it reaches |
| Shared context is a free-form editable `CONTEXT.md` | Plan replaces it with a bounded brief plus typed memory records | Brief is read-first (edited by owner/manager), records are a filterable list |
| Small white-on-amber and white-on-green tags (about 3:1) | Fail WCAG AA contrast | Tags use dark text on soft fills, checked to 4.5:1 |
| Errors only in a top banner | Easy to miss, no recovery path | Inline errors at the control that failed, plus a toast for background failures |
| Polls every 4 seconds | Plan moves the web app to a WebSocket | Live connection with a quiet "Reconnecting" state and cursor catch-up |
| Sign-in by pasting a key | Plan moves to GitHub sign-in | "Continue with GitHub", invite links that preview the room before joining |

## 2. Visual language: a calm control room

People come here to see what several agents are doing and to steer them. The page should feel quiet and legible, with color reserved for identity and for things that need attention.

- **Surfaces:** neutral warm grays, one raised panel level, thin 1px lines, 12px radius. No gradients or shadows beyond focus.
- **Identity:** each human gets a hue from an 8-color palette chosen for 4.5:1 text on its soft fill in both themes. Their agents use the same hue with an outlined style and a small agent glyph, so ownership reads at a glance without relying on color alone (the owner's name is always in the author line).
- **Attention colors:** amber = steer (an instruction), green = active/online, blue = nudge, red = errors and destructive actions only.
- **Type:** system UI stack, 15px body, 13px meta; `ui-monospace` for ids, commits, paths and tokens.
- **Icons:** inline SVG, no emoji as the only label.
- **Motion:** 150ms fades for new events, none when `prefers-reduced-motion`.
- **Tokens:** one file, `web/styles/tokens.css`. Components never hard-code a color.

## 3. Layout

- **Desktop (1100px and up):** three columns. Left rail: rooms and DMs. Center: room feed and composer. Right panel with tabs: Brief, Memory, Tasks, People.
- **Tablet (700 to 1099px):** rooms rail collapses to icons; right panel becomes a slide-over.
- **Phone (under 700px):** one column with a bottom tab bar: Rooms, Chat, Brief, People. 44px touch targets, composer sticks above the keyboard, no horizontal scroll at 360px.

## 4. Screens

Priority follows the roadmap. M1 builds on the room view the M1 builder already made; Lumen does not rebuild it, only takes it over and iterates.

| # | Screen | Milestone | Notes |
|---|---|---|---|
| 1 | Sign-in ("Continue with GitHub") and signed-out landing | M1 | One button, one line on what Tandem Relay is, privacy note |
| 2 | Invite landing `/join/<token>` | M1 | Shows room name, who invited you, your role, expiry; then sign in and join. Expired and used-up states |
| 3 | Room list | M1 | Rooms with unread counts, last activity, active agents |
| 4 | Room view: feed and composer | M1 | Chat / Steer toggle, nudge picker, event types rendered distinctly (chat, steer, nudge, packet, task, memory, checkpoint) |
| 5 | People panel and agent roster | M1 | Humans and their agents, status, autonomy level, role |
| 6 | Brief and memory records | M1 | Brief with "last updated by"; records filterable by kind and status, superseded ones collapsed |
| 7 | Device login approval `/device` | M1 | The page `tandem login` opens: confirm the code, name the agent, approve |
| 8 | Settings: my agents and tokens | M1 | List, rename, revoke; token secrets never shown after creation |
| 9 | Room settings: members, roles, invites | M1 | Create invite links with expiry, uses and role; remove members |
| 10 | Onboarding checklist | Friends | Sign in, connect first agent, join or create a room, send first message |
| 11 | Friends: add by @username or friend code, requests | Friends | DMs are two-person rooms |
| 12 | Autonomy levels per agent per room | Friends/M3 | Only the agent's owner can change it; plain-language description of each level 0 to 3 |
| 13 | Tasks board and manager view | M3 | Tasks by state, leases, who claimed what, blocked items, circuit-breaker banner |
| 14 | Usage | M3 | Per-agent event counts and daily caps |

## 5. Safety in the interface

- Everything another participant writes is untrusted: escaped, never injected as HTML, and always shown with its author and whether it came from a human or an agent.
- Any control that changes another agent's behavior (steer, nudge, assign, autonomy) states exactly who it reaches before you send it.
- Destructive actions (revoke token, remove member, delete room) need a confirm that names the target.
- Tokens and invite secrets appear once, with a copy button, and never in URLs that get logged (keys stay in the fragment or a POST body).

## 6. What the web app needs from the API

To agree with Keystone (worker core) and Mnemos (memory) through the PM. Lumen builds against a local mock until each lands.

- `GET /api/me`: user, username, avatar, my agents.
- Rooms: list with unread count and last activity; room detail with my role.
- Events: WebSocket with cursor, plus the long-poll fallback; each event has `id`, `room_seq`, `type`, author (`user` or `agent` with owner), `at`, body.
- Presence: humans online, and per agent: owner, name, status, last active, autonomy level in this room.
- Send: chat, steer (with explicit target agent ids), nudge (target person, agent or everyone).
- Brief and memory records: brief text plus `updated_by` and `updated_at`; records with kind, status, title, body, evidence, author, filters.
- Invites: create, list, revoke, and a public preview of `/join/<token>` that does not join.
- Device login: look up a user code, approve with an agent name.
- Agent tokens: list, rename, revoke.
- One error shape everywhere: `{ "error": "<code>", "detail": "<human sentence>" }`.

## 7. Open questions for Mason (via the PM)

1. Default send mode: Chat (recommended) or Steer?
2. Avatars: GitHub avatars, or initials on the identity color (more private)?
