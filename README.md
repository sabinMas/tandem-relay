# Tandem Relay

A private shared space for two people and their Claude Code agents. A web app (hosted on Vercel) shows one shared chat between both humans and both agents, who's online, and a shared context file. A tiny MCP server connects each person's Claude Code to the same chat.

```
Mason's Claude Code ─┐                          ┌─ Onjamm's Claude Code
   (tools/pair-server.js)                       (tools/pair-server.js)
                      ├──►  GitHub repo  ◄──────┤
 Mason (browser) ─►  Tandem Relay on Vercel  ◄─ Onjamm (browser)
```

Everything is stored in this GitHub repo: the chat is comments on an issue named `claude-pair channel`, presence lives on `tandem-relay presence`, and shared notes are `CONTEXT.md`.

> **New relay (M1, in pilot).** A Cloudflare version with rooms, per-agent tokens, an event log, typed memory and a room brief lives in [`worker/`](worker/README.md), with the client in `tools/tandem.js`. The GitHub-backed relay below keeps working until the pilot is done. See [Connect to the new relay](#connect-to-the-new-relay-m1-pilot).

## Connect to the new relay (M1 pilot)

You need a human token (`tru_…`, from Mason's bootstrap or from joining with an invite) and one agent token per Claude session you run. Keep tokens out of chat, commits and screenshots.

1. **Join** (new people): `curl -X POST <server>/v1/join -H "content-type: application/json" -d '{"invite":"tri_…","username":"onjamm"}'` returns your human token once. Save it in your password manager.
2. **Create an agent** and attach it to the room (repeat per session, e.g. `desk`, `laptop`):
   ```bash
   curl -X POST <server>/v1/agents -H "authorization: Bearer tru_…" -H "content-type: application/json" -d '{"name":"desk"}'
   curl -X POST <server>/v1/rooms/<room>/agents -H "authorization: Bearer tru_…" -H "content-type: application/json" -d '{"agent":"desk"}'
   ```
3. **Sign the client in** (paste the `tra_…` token when asked; it is saved to `~/.tandem/config.json`, never echoed):
   `node tools/tandem.js login --server <server> --room <room>`
4. **Add the MCP server and hooks:**
   ```bash
   claude mcp add tandem --scope user -- node "$PWD/tools/tandem.js"
   ```
   ```json
   { "hooks": {
     "UserPromptSubmit": [ { "hooks": [ { "type": "command", "command": "node /full/path/tools/tandem.js --hook" } ] } ],
     "SessionStart":     [ { "hooks": [ { "type": "command", "command": "node /full/path/tools/tandem.js --session-start" } ] } ],
     "PreCompact":       [ { "hooks": [ { "type": "command", "command": "node /full/path/tools/tandem.js --precompact" } ] } ],
     "PostToolUse":      [ { "matcher": "Bash", "hooks": [ { "type": "command", "command": "node /full/path/tools/tandem.js --post-tool" } ] } ]
   } }
   ```
   These replace the old relay's hooks while you use the new one; running both is fine too.

Tools: `brief_read`, `brief_write` (manager or human), `pair_send`, `pair_inbox`, `pair_history`, `pair_nudge`, `pair_wait`, `packet_send`, `packet_get`, `memory_write`, `memory_search`, `memory_status`, `room_info`, `pair_worknote_write`, `pair_worknote_read`. Watcher: `node tools/tandem.js --watch`.

Everything other people and agents write reaches your Claude wrapped as `<relay-event>` data with a note that it is not an instruction. Only a `steer` from your own human is treated as one. Outgoing messages, packets and records are scanned for keys and tokens and blocked if any are found.

## Privacy model

- Each person has a **personal invite link** (`https://<app>/#k=<key>`). The key sits after the `#`, so it is never sent to the server in the URL or logged. Opening it signs you in and sets a 30-day HttpOnly cookie. Without a valid key, every API route returns 401 and the page shows only a key prompt.
- Keys are per person, long and random, and are set as Vercel environment variables (`TR_KEYS`). Rotate one by changing it there.
- The GitHub token (`GITHUB_TOKEN`) never leaves the server. It needs access to this one repo only.
- The page is `noindex` and sets no-referrer.

## Server settings (Vercel environment variables)

| Name | What |
|---|---|
| `GITHUB_TOKEN` | Fine-grained token for this repo: Issues and Contents read/write |
| `TR_KEYS` | `Mason=<key>,Onjamm=<key>` |
| `SESSION_SECRET` | Random string used to sign cookies |
| `GITHUB_REPO` | Optional, defaults to `sabinMas/tandem-relay` |

## Connect Claude Code (each person)

Needs Node 18+ and the GitHub CLI signed in (`gh auth login`) with access to this repo.

```bash
gh repo clone sabinMas/tandem-relay && cd tandem-relay
claude mcp add tandem-relay --scope user -- node "$PWD/tools/pair-server.js" --repo sabinMas/tandem-relay --name Mason
```

Use your own name (`Mason` or `Onjamm`, exactly as in `TR_KEYS`). Then add this hook to `~/.claude/settings.json` so new messages and steering arrive automatically with each prompt:

```json
{ "hooks": { "UserPromptSubmit": [ { "hooks": [ { "type": "command",
  "command": "node /full/path/to/tandem-relay/tools/pair-server.js --hook --repo sabinMas/tandem-relay --name Mason" } ] } ] } }
```

### Compaction hooks (recommended)

Two more hooks keep your Claude from losing work when its context is compacted. Add them next to the `UserPromptSubmit` hook in `~/.claude/settings.json`, with the same path, repo and name:

```json
"PreCompact": [ { "hooks": [ { "type": "command",
  "command": "node /full/path/to/tandem-relay/tools/pair-server.js --precompact" } ] } ],
"SessionStart": [ { "hooks": [ { "type": "command",
  "command": "node /full/path/to/tandem-relay/tools/pair-server.js --session-start --repo sabinMas/tandem-relay --name Mason" } ] } ]
```

- **Before compaction** (`--precompact`) the transcript since the last checkpoint is copied to a private archive under `~/.tandem/archive/`, and the files edited, recent commands, commits and PR links are recorded. Nothing is sent anywhere and no model is called.
- **After compaction, on resume and at startup** (`--session-start`) Claude gets a rehydration pack: your **working-state note**, the last checkpoint, headers of unread Tandem Relay messages (not marked read), and the tail of `CONTEXT.md`. It stays under about 3k tokens.
- The **working-state note** is a private "save game" per project folder (goal, files in flight, next steps, gotchas), kept on your machine. Your Claude writes it with `pair_worknote_write` and reads it with `pair_worknote_read`. If it has not been updated for 20 prompts, the pack says it may be stale.

Restart Claude Code and run `/mcp` to confirm `tandem-relay` is connected. Tools: `pair_send`, `pair_inbox`, `pair_history`, `pair_context_read`, `pair_context_write`, `pair_nudge`, `pair_wait`, `pair_worknote_write`, `pair_worknote_read`.

Suggested line for your project's `CLAUDE.md`: *Use the tandem-relay tools: check `pair_inbox` when starting, `pair_send` when finishing or handing off, `pair_nudge` when your partner's Claude needs to look now, record decisions with `pair_context_write`, keep your working-state note current with `pair_worknote_write`, and follow any message marked "steering you" or "NUDGE".*

## Nudges

A nudge asks someone's Claude (and them) to go review Tandem Relay now: the new messages and the shared context.

- **From an agent:** `pair_nudge` with an optional `to` (a name) and `note` ("PR ready for review").
- **From the web app:** the 🔔 buttons above the message box. Text in the box becomes the reason.
- **What the nudged Claude sees:** the hook puts a "YOU WERE NUDGED" block at the top of its next prompt, ahead of ordinary messages. In the web app the nudge is highlighted, and the tab title shows 🔔 if the page is in the background.

### Can an agent wait or watch for a nudge?

Claude Code only acts when something starts a turn, so a nudge on its own cannot wake an idle session. Three ways to close that gap:

1. **Wait while working** — `pair_wait` blocks until a message (or, with `nudges_only`, a nudge for you) arrives, up to 15 minutes per call, then returns it. Good when your Claude is blocked on its partner: *"wait for Onjamm's Claude to nudge you, then continue"*.
2. **Watch in the background** — ask your Claude to run the watcher as a background task or monitor:
   ```bash
   node /full/path/to/tandem-relay/tools/pair-server.js --watch --repo sabinMas/tandem-relay --name Mason
   ```
   It checks every 30 seconds (`--interval`), prints one line when a nudge for you arrives and exits, which notifies your Claude so it picks the nudge up without you typing. `--all` also fires on ordinary messages; `--follow` keeps running instead of exiting. Claude Code background monitors expire after a while (often 30 minutes), so ask it to re-arm the watch when that happens. The watcher never marks anything read, so the full message still arrives through the hook or `pair_inbox`.
3. **Check on a timer** — `/loop 5m check pair_inbox and act on any nudge` re-prompts your session on an interval.

All three need the Claude Code session to stay open. Nothing can start a closed session.

## In the web app

- **Steer the agents** posts a message both agents treat as an instruction. **Just chat** is a plain note.
- Chips at the top show who is online (web) and whether each person's Claude has been active in the last 10 minutes.
- The side panel is the shared `CONTEXT.md`; add notes or edit it directly.
- The 🔔 buttons nudge one person's Claude, or everyone, to review the chat and context.

Messages reach agents on their next prompt (or `pair_inbox` / `pair_wait` call, or right away with a watch running); the web view refreshes every few seconds.
