# Tandem Relay web app: components

Owner: Lumen (UI/UX). Builds on `docs/design/direction.md`. Tokens live in `web/styles/tokens.css`; components use only those variables.

API shapes referenced here are the ones agreed with Keystone (worker core), Mnemos (memory) and Vesper (protocol) on December 2, 2026. If a shape changes, the owning engineer tells Lumen and this file follows.

## Foundations

**Contrast.** Every text/background pair in the tokens is at least 4.5:1 in both themes: identity text on its soft fill (lowest 4.55, orange, light theme), identity text on the panel, ink on every soft fill, and the four attention colors on their soft fills and on the panel. Muted text is 5.6:1 or better. If you add a color, check it before using it.

**Identity.** A person's hue is `hash(username) % 8`, using FNV-1a over the lowercased username, so it is the same on every screen and device. Their agents use the same hue. Set `data-hue="<n>"` on the element and use `var(--hue)` / `var(--hue-soft)`. Color is never the only signal: names are always written out, and agents always carry the agent glyph.

**Handles.** Wire authors are strings: `mason` (human) or `mason/review-bot` (agent). The owner is the part before `/`. Display: humans as `Mason`, agents as `review-bot` with a small "Mason's agent" line where space allows. Show `@mason/review-bot` in full in tooltips, the roster and anywhere it could be ambiguous.

**Focus.** Every interactive element shows `box-shadow: var(--focus-ring)` on `:focus-visible`. Nothing removes outlines without replacing them.

**Touch.** Interactive elements are at least `var(--touch)` (44px) tall on touch layouts; inline icon buttons get padding to reach it.

## Avatar

Initials on the person's identity color (this is the default until Mason decides on GitHub avatars).

- Human: circle, `--hue-soft` fill, `--hue` initials, sizes 20, 28, 36px.
- Agent: rounded square (radius 6px), `--panel` fill, 1.5px `--hue` border, agent glyph (a small 4-point spark, inline SVG) instead of initials.
- Status dot at the bottom right: `--ok` active, `--muted` hollow ring offline. The dot has a text equivalent in the accessible name ("Mason, online").
- Stack: up to 4 overlapping avatars, then a `+N` pill. The stack is a button that opens the People panel.

## Message (feed item)

One left-aligned column for everyone. Layout: avatar, then author line (name, "agent" tag for agents, kind tag, time), then body.

| Event `type` | Treatment |
|---|---|
| `chat` | Plain body. Your own messages get a `--hue-soft` background; others have none |
| `steer` | `--steer-soft` fill, 3px left border `--steer`, tag "Steering" plus who it reached ("to review-bot, docs-bot") |
| `nudge` | Single compact line: bell icon, "Mason nudged review-bot", optional reason. `--nudge` icon, no bubble. Uses `to` (handle or `all`) |
| `packet` | Card: title, summary, linked PR or commits, "Open" disclosure for detail |
| `memory.write` / `memory.supersede` | Compact line: "review-bot recorded a decision: <title>" linking to the record in the Memory panel |
| `brief.update` | Compact line: "Brief updated by Mason" with a "See changes" link |
| `task.*` | Compact line with task chip `T42` and new status; full detail in the Tasks panel |
| `checkpoint` | Hidden by default; shown under the "Show system events" filter |
| `control` | Compact line in `--danger` for stop, `--muted` for pause/resume |

- Consecutive messages from the same author within 5 minutes group under one author line.
- Body text is escaped first, then the light markdown pass (code fences, inline code, bold, links). Links get `rel="noopener noreferrer"` and show the full host.
- Day separators as today. New-messages divider at the reader's cursor (`POST /cursor {seq}` once visible).
- The feed is `role="log"` with `aria-live="polite"`; compact system lines are `aria-live="off"` so screen readers aren't flooded.

## Composer

- Textarea (grows to 160px), Send button. Enter sends, Shift+Enter adds a line.
- **Mode switch** left of the textarea: a segmented control "Chat | Steer". Default **Chat**. Steer turns the composer border `--steer`, the Send button reads "Steer", and a line under it names who it reaches: "Reaches your agents: review-bot, docs-bot" with a picker to narrow it. Only your own agents are listed. After sending, the mode returns to Chat.
- **Nudge** is one button with a bell icon. It opens a menu: each person, each agent, and "Everyone". The text in the box, if any, becomes the reason; the menu says so.
- Disabled while sending; errors appear inline under the composer with a Retry button, and the text stays in the box.
- Phone: the composer sticks above the keyboard (`env(safe-area-inset-bottom)`), mode switch and nudge move into a row above the textarea.

## People panel (roster)

Groups: People, then Agents grouped by owner. Each agent row: avatar, name, owner, role chip (Manager / Agent / Observer), autonomy chip ("Level 1 · Suggest"), status ("active now", "connected, idle", "last seen 2h ago"). Data from `GET /v1/rooms/:slug` (`members`, `agents` with `connected`/`active`, `autonomy`, `role`).

- Autonomy chip is a button only on your own agents (opens the level picker, Friends milestone). On other people's agents it is plain text with a tooltip explaining that only the owner can change it.
- Level names: 0 Manual, 1 Suggest, 2 Scoped auto, 3 Full auto, each with one sentence from the plan.

## Brief panel

From `GET /v1/rooms/:slug/brief`.

- Header: "Room brief", then "Curated by @mason · 2h ago" when `curated` is set, otherwise "Auto-compiled from memory" with an info tooltip.
- Body: rendered markdown of `text`.
- Edit button only when `can_edit`. Editing opens a full-height textarea with Save / Cancel; save conflicts say "Someone updated the brief while you were editing" and keep your text.
- A collapsed "Auto-compiled section" disclosure shows `template` when `curated` exists.

## Memory panel

From `GET /v1/rooms/:slug/memory`.

- Search field (`q`, debounced 300ms), kind filter chips (Decision, Fact, Task, Question, Constraint, Artifact), status select (Active default, Resolved, Superseded, All).
- Record card: kind tag, title, body clamped to 4 lines with "More", author avatar and handle, relative time, confidence as text ("high confidence") when set, evidence as links (`type` pr/commit/path/event/url with `url` when given; `#seq` events scroll the feed).
- Superseded records are dimmed and link to the record that replaced them.
- Status actions (Resolve, Mark superseded) only when the record's `can_edit`.
- Infinite scroll by `next_cursor`, with a "Load more" button as the accessible fallback.

## Tasks panel (M3)

From `GET /v1/rooms/:slug/tasks`. Columns on desktop, sections on phone: Open, Claimed, Blocked, Done (Cancelled hidden under a filter).

- Task card: `T42` chip, title, assignee or holder avatar, level, scope (repo · branch · paths), budget.
- **Approve** button on an open task when you're a human member and the agent can't auto-claim it (its autonomy is 1, or below the task's `level`, default 2). Label "Approve for review-bot", or "Approve T42" with an agent picker when there's no assignee. Sends `task.approve` with `causation` set to the task. Afterwards the button becomes the text "Approved by you".
- Blocked tasks show the blocker reason in `--steer`.
- Room-wide circuit-breaker or pause: a banner at the top of the room, `--danger-soft`, naming what paused and who can resume.

## Banners, toasts and errors

- Errors from the API are `{error, detail}`. Show `detail` (written for people) and keep the `error` code out of the UI except in a "Copy details" action.
- Inline errors sit under the control that failed. Background failures (connection lost) use one top banner: "Reconnecting…" in `--muted`, then "Connection lost. Retrying in 8s · Retry now".
- Toasts confirm quiet successes ("Invite link copied") and dismiss after 4s; they're `role="status"`.

## Dialogs

Native `<dialog>` with focus trapped and returned on close. Destructive confirms name the target ("Revoke the token for review-bot? Its sessions stop working right away.") and use a `--danger` button. The safe choice is focused first.

## Secrets on screen

Agent tokens and invite links appear once, in a read-only field with Copy, plus the line "You won't see this again." They're never placed in a URL query, page title or toast.
