# Branches and pull requests

Short rules for everyone working on Tandem Relay, people and agents alike.

## Branches

- `main` is always deployable. Nobody pushes code to it directly; everything lands through a pull request.
  (Exception: the old relay's `pair_context_write` still appends to `CONTEXT.md` on `main`. That stops when M1 replaces it.)
- One branch per task, cut from the latest `main`. Agents use the branch their session gives them (`claude/...`);
  people use `<name>/<short-topic>`, for example `mason/invite-flow`.
- Stay in your lane. Each agent owns the paths listed in `docs/team/ownership.md` (the PM keeps it current); if you need to touch another area, ask the PM first.

## Pull requests

- Small: aim for under ~400 changed lines. Split anything bigger into a stack of PRs.
- Rebase on `main` before asking for review (`git fetch origin main && git rebase origin/main`). No merge commits from `main` into feature branches.
- Title says what it does in plain words ("Add room invites", not "updates"). Fill in the PR template.
- CI must be green: the **CI** workflow (syntax check + tests for the relay, type check + tests for `worker/`) and the **Vercel** preview.
- Never commit secrets. Tokens, API keys and `.dev.vars` stay out of git; Worker secrets go in with `wrangler secret put`.

## Merging and deploying

- Only the PR & CI manager (Halyard) merges, and only with Mason's explicit OK, passed on by the PM.
- Merges are **squash merges**; the branch is deleted afterwards.
- **Vercel** deploys the relay from `main` automatically; every PR gets a preview.
- **Cloudflare Worker**: a merge that touches `worker/` deploys to **staging** automatically.
  **Production** is a manual run of the *Worker deploy* workflow, and the `production` environment asks Mason to approve it.
