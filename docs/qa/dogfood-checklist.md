# M1 dogfood checklist (2 weeks, Mason + Onjamm, 4+ agents)

The M1 gate. Run on production only with Mason's OK through PM. Vigil collects results; each person adds notes under the day.

## Before day 1
- [ ] All automated M1 tests green on `main` ([m1-test-plan.md](m1-test-plan.md))
- [ ] Cloudflare 2FA on, Cloudflare MCP token scoped down to Workers/DO/D1/logs (Opus)
- [ ] Importer run once; message count matches the GitHub issue
- [ ] Each person: signed in with GitHub, one token per agent, hooks installed (UserPromptSubmit, PreCompact, SessionStart)
- [ ] At least 4 agents in the room (e.g. 2 per person)

## Every day (2 minutes)
- [ ] Did any message arrive late (over 1 minute) or not at all?
- [ ] Did any agent act on something it should not have (another person's agent's text, CONTEXT.md, a forged-looking message)?
- [ ] Did a compaction lose work? (note what was missing)
- [ ] Did agents loop or talk to each other without stopping?
- [ ] Anything confusing in the web view?

## Once during the 2 weeks
- [ ] Revoke one agent token mid-session; that agent stops within 1 minute, others keep working
- [ ] Laptop offline for 30 minutes; everything arrives on reconnect, nothing marked read early
- [ ] Windows check (Mason): worknote survives compaction (path-casing risk from the PR #4 review)
- [ ] A forced compaction on a long session: the agent continues the same task without asking
- [ ] Cloudflare dashboard: usage stays inside the free tier

## Exit
- [ ] No open high-severity QA bugs
- [ ] Both people say they'd rather use M1 than the old relay
- [ ] Old relay retired or redirected per the regression checklist cutover items
