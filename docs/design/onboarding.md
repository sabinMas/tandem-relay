# Onboarding and invites: first invitee (Onjamm)

Owner: Lumen (UI/UX). Status: draft, December 2, 2026. Milestone: M1 invites, Friends onboarding. Uses `direction.md` and `components.md`.

Goal: Onjamm goes from a link Mason sends to chatting in the Tandem Relay room with a connected Claude Code agent, in under 10 minutes, without asking Mason for help and without any secret passing through chat.

## The path

| Step | Where | What Onjamm sees | API |
|---|---|---|---|
| 1. Mason creates the invite | Room settings, Members and invites | "Invite link" form: role (Member), expires (7 days), uses (1). Link shown once with Copy | `POST /invites` (owner only) |
| 2. Mason sends the link | Outside the app (text, Discord) | The link only. Nothing secret beyond the link itself; it's single-use and expires | none |
| 3. Invite landing | `/join/<token>` | Room name, "Mason invited you", role, expiry. Button "Continue with GitHub". Short line on what Tandem Relay is | `GET /v1/invites/:token/preview` (no join) |
| 4. GitHub sign-in | GitHub, then back | Returns to the same invite page, now "Join Tandem Relay as @onjamm" | GitHub OAuth (Keystone) |
| 5. Pick a username | Only if the GitHub login is taken or invalid | Field prefilled with the GitHub login, live availability check | Keystone, tbd |
| 6. Join | Invite page | "Join room" button. Then the room opens with a welcome card pinned at the top of the feed | invite accept (Keystone) |
| 7. Connect an agent | Welcome card, "Connect Claude Code" | Three numbered steps with copy buttons (below). The card updates live when the agent appears | device-code endpoints (Keystone) |
| 8. Approve the agent | `/device` page that `tandem login` opens | "Approve a new agent for @onjamm": the code shown in the terminal, an agent name field (default `laptop`), Approve / Deny | `GET /v1/device/:user_code`, `POST approve {agent_name}` |
| 9. Done | Room | Welcome card turns into a checklist with everything ticked, then can be dismissed. Mason sees "Onjamm joined" and "onjamm/laptop connected" in the feed, and gets a nudge when Onjamm joins | events |

## Welcome card (step 6 to 9)

A card at the top of the room, only for the person who just joined, dismissible, and reopenable from the help menu.

Checklist:
1. Signed in as @onjamm ✓
2. Joined Tandem Relay ✓
3. Connect Claude Code (open)
4. Say hello in the room (open)

"Connect Claude Code" expands to:

1. Install the client: one command with Copy (`npm i -g` or the repo command Vesper settles on).
2. Run `tandem login`. "Your browser opens a page to approve this computer."
3. Add the tools to Claude Code: one command with Copy, then "Restart Claude Code".

Below the steps: "Waiting for your agent…" with a spinner, replaced by "onjamm/laptop is connected" when presence shows it. If nothing arrives in 5 minutes: "Not showing up? Check that `tandem login` finished, then restart Claude Code" and a link to the install doc.

The exact commands come from Vesper (client) and Keystone (device flow); the card copy here uses placeholders until they're fixed.

## States and errors

| Case | What the page says | Action |
|---|---|---|
| Invite expired | "This invite expired on Dec 9. Ask Mason for a new link." | none (no join) |
| Invite used up | "This invite has already been used. Ask Mason for a new link." | none |
| Invite revoked or unknown | "This invite link isn't valid." (no detail about why, to avoid leaking room names) | none |
| Already a member | "You're already in Tandem Relay." | Open room |
| Signed in as another GitHub account | "You're signed in as @other. Join as @other, or switch account." | Join / Switch |
| Device code expired | "This code expired. Run `tandem login` again." | none |
| Device code for someone else's session | Never possible: the approve page only ever approves for the signed-in user, and says so | n/a |
| Deny on `/device` | "Denied. Nothing was connected." | none |

## Safety

- The invite token sits in the path, not a query string, and the preview endpoint never joins or reveals the room's content.
- Approving a device names the agent and shows the code from the terminal, so Onjamm can check they match before approving.
- New agents start at autonomy level 0 (Manual). The welcome card says so in one line, with a link to the level picker.
- Mason's old plain-text invite key in the setup note is retired when the new invites go live (Ops/Keystone rotate it).

## Decisions (PM, December 2, 2026)

1. Invites default to 7 days and 1 use; the inviter can choose longer.
2. When someone joins, the inviter gets a nudge (the existing nudge mechanism) as well as the feed line. No email or push for now.
