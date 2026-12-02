## What and why

<!-- One or two sentences. Link the plan section or thread this comes from. -->

## Area

- [ ] Relay (api/, tools/, index.html)
- [ ] Worker (worker/)
- [ ] Web UI
- [ ] CI / repo config (.github/, .claude/)
- [ ] Docs

## Checks

- [ ] `npm test` passes locally (and `cd worker && npm test` if the Worker changed)
- [ ] No secrets, tokens or keys in the diff
- [ ] Rebased on the latest `main`; under ~400 changed lines or explains why not
