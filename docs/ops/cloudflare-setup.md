# Cloudflare setup (ops runbook)

No secrets belong in this file.

## Account state (2026-12-02)

- Account id: `abe5a424b780e3a5983117e0f1dcc05a`, signs in with Google.
- workers.dev subdomain: `masonsabin.workers.dev`. The Worker will be served at `tandem-relay.masonsabin.workers.dev`. `workers_dev: true` in `worker/wrangler.jsonc` switches it on. The name `tandem-relay` is taken as a subdomain, so changing it means picking another name at Workers & Pages > Subdomain.
- D1 database `tandem-relay` exists, id `cbb52f1a-b102-42be-b73d-869a7b4925f0`, matching `worker/wrangler.jsonc`.
- No Workers deployed yet.
- Two-factor is off. Turn it on under My Profile > Authentication (needs a phone or security key).

## Deploy token

- Name: `tandem-relay-worker-deploy`, expires 2027-03-02.
- Permissions: Workers Scripts Edit, D1 Edit, Account Settings Read. Nothing else.
- Held by Mason only. Never commit it, paste it in chat, or save it in project memory.
- Rotate or replace at My Profile > API Tokens. Wrangler reads it from `CLOUDFLARE_API_TOKEN`.

## First deploy (Mason's PC)

1. `cd worker && npm ci`
2. Set `CLOUDFLARE_API_TOKEN` in the shell for this session only.
3. `npx wrangler d1 migrations apply tandem-relay --remote`
4. `npx wrangler secret put ADMIN_TOKEN`
5. `npm run deploy`

Ask Keystone for any `worker/wrangler.jsonc` change.
