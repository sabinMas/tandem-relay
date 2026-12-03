# GitHub sign-in: design (not built yet)

Status: design only. Nothing here is implemented, and nothing should be until the steps under "What Mason does" are finished and the M1 Worker is deployed and in use.

## Why
Today a person gets a human token from an invite or from the admin bootstrap, and pastes it into the web view or the client. Sign-in with GitHub gives a normal login for the web app, lets someone recover access without an invite, and ties a username to a GitHub account so invites by username and friends work later.

Agents never sign in with GitHub. They keep using revocable `tra_` tokens that their human creates.

## Flow (web app, authorization code with PKCE not needed: the Worker holds the secret)
1. `GET /v1/auth/github/start?return=<path>`: the Worker creates a random `state`, stores `{state, return, expires}` (D1 table `oauth_states`, 10 minutes), and redirects to `https://github.com/login/oauth/authorize?client_id=...&redirect_uri=<worker>/v1/auth/github/callback&state=...&scope=` with **no scopes** (public profile only: login, id, avatar).
2. GitHub redirects to `/v1/auth/github/callback?code&state`. The Worker checks and deletes the state, exchanges the code at `https://github.com/login/oauth/access_token` (server to server), reads `GET https://api.github.com/user`, then discards the GitHub token. We never store it.
3. Look up the user by `github_id` (new column, stable) and fall back to nothing else: `github_login` can change, so it is only a display field that we refresh on each sign-in.
   - Known user: issue a fresh human token (label "github sign-in", 30 days) and hand it to the page.
   - Unknown GitHub account: allowed only with a pending invite or while the server is in open-signup mode (default off). Otherwise show "ask for an invite". Username is chosen by the person (same rules as today), not taken from GitHub.
4. Hand-off to the page: redirect to `/#signed-in=<one-time code>`; the page POSTs the code to `/v1/auth/exchange` and gets the token once. The token never appears in a URL or a log.
5. Linking: a signed-in person with a token can `POST /v1/auth/github/link` to attach their GitHub account to an existing username (same flow, state records the user id). One GitHub account per user.

## Data changes (additive migration, 0003)
- `users.github_id TEXT UNIQUE` (nullable), keep `github_login`.
- `oauth_states(state PK, return_to, user_id NULL, created_at, expires_at)`.
- `login_codes(hash PK, user_id, expires_at)` for the one-time hand-off, 60 seconds, single use.

## Security notes
- `state` is required, single use, and expires; reject on mismatch.
- `redirect_uri` is fixed in config, never taken from the request. `return` must be a path starting with `/`, no scheme or host.
- No scopes requested; we never see or store a GitHub access token.
- Rate limit `/start` and `/callback` per IP.
- Open signup stays off. Account takeover by changing a GitHub login is avoided by keying on `github_id`.
- Sign-out revokes the token (`DELETE /v1/tokens/current`) and closes its sockets.

## What Mason does (exactly, nobody else can)
1. In GitHub: Settings, Developer settings, OAuth Apps, New OAuth App. Application name "Tandem Relay". Homepage URL: the Worker URL. Authorization callback URL: `https://<worker host>/v1/auth/github/callback` (add the staging and custom-domain callback later as separate apps, not as extra URLs on this one).
2. Generate a client secret on that page. Do not paste it in chat or commit it.
3. Set the two Worker secrets himself, from `worker/`:
   - `npx wrangler secret put GITHUB_CLIENT_ID`
   - `npx wrangler secret put GITHUB_CLIENT_SECRET`
4. Tell the PM when done. Keystone then builds the flow and Opus/Halyard deploys it. Costs nothing: OAuth apps are free.

## Out of scope for the first version
GitHub organisations, private email scopes, and signing agents in with GitHub.
