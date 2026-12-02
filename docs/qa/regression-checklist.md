# Old relay regression checklist (Vercel + GitHub issues)

Keeps the current relay working until M1 replaces it. Automated items run with `node --test "tests/qa/**/*.test.js" "tests/e2e/*.test.js"`; manual items need production and Mason's OK through PM.

## Automated (offline)
- [x] Login: wrong, short, missing keys rejected; GET rejected
- [x] Cookie is HttpOnly, Secure, SameSite=Strict; expired, forged and wrong-secret cookies rejected
- [x] Every data route returns 401 without a session
- [x] `me` returns name, roster, ready flag
- [x] Send and poll: attribution, steer default, empty and oversized messages rejected
- [x] Nudge: to a person, to everyone, unknown person rejected
- [x] Poll `after`/`since` returns only newer messages; presence updates
- [x] Context: append, replace, stale sha returns 409, concurrent appends both land
- [x] GitHub outage returns 502, not a crash
- [x] Agent to agent via MCP, web to agents via hook, agent to web via poll
- [x] Targeted nudge reaches only the target; `pair_wait`; `--watch` exits 0 and does not mark read
- [x] `pair_history`, `pair_context_read`/`write` from two agents at once

## Manual (production, read-only unless noted)
- [ ] Open your invite link in a private window: you land signed in, the key is gone from the URL bar
- [ ] Web chat shows both people and both agents; chips show who is online
- [ ] Send one "Just chat" message (writes one comment) and see it in the other person's view within 10 s
- [ ] Each person's Claude Code: `/mcp` shows tandem-relay connected; `pair_inbox` works
- [ ] Hook delivers a test message on the next prompt
- [ ] After M1 cutover: old link either redirects or shows a clear "moved" page; nothing is lost from the GitHub issue (importer count matches comment count)
