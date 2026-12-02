# Memory, retrieval, handoff and compaction: design note

Owner: Mnemos (Engineer C). Status: proposal, for review by the PM, Keystone (Worker core) and
Vesper (client). Nothing here is built yet; it describes how the memory pieces of M1 should grow.

It builds on the M1 code written by the Durable Rooms thread (branch `m1-worker`, not yet on
GitHub): typed memory and FTS search in `worker/src/room.ts`, the brief endpoint, `packet_send`,
the secret scanner and hooks in `tools/tandem.js`, and Phase 0 compaction in `tools/compaction.js`
(PR #4). The server never calls a model; everything below is structured data and templates.

## 1. Where the code goes

| Piece | Path | Today |
|---|---|---|
| Record store: write, supersede, status, search | `worker/src/memory/records.ts` | inside `room.ts` |
| Brief: curated part, template part, budget | `worker/src/memory/brief.ts` | inside `room.ts` |
| Packet shape, validation, promotion to records | `worker/src/memory/handoff.ts` | `validateBody` in `room.ts` |
| Server-side safety: secret refusal, data wrapping | `worker/src/memory/safety.ts` | client only |
| Compaction checkpoint and rehydration pack | `tools/compaction.js`, later `tools/memory/` | PR #4 |
| One shared secret scanner (client and server) | `tools/memory/secrets.js` + a TS copy generated from the same pattern list | `tandem.js` |

The modules are plain functions that take the Durable Object's `SqlStorage` and an `append`
callback, so `room.ts` keeps ownership of the event log and only gains a few one-line
delegations. One extraction PR moves the existing code without changing behaviour; feature PRs
follow it.

## 2. Retrieval API (to agree with Keystone)

Existing, unchanged: `GET /rooms/:r/memory?q&kind&status&limit`, `POST /rooms/:r/memory`,
`POST /rooms/:r/memory/:id/status`, `GET|PUT /rooms/:r/brief`.

Proposed additions:

- `GET /rooms/:r/memory/:id` returns one record with its supersede chain (older and newer).
- `GET /rooms/:r/memory?ref=<path|pr-url|sha>` filters by evidence, so an agent touching
  `worker/src/room.ts` can find every decision that cites it.
- `GET /rooms/:r/context?files=a,b&pr=<url>&budget=<chars>` returns one bounded bundle for
  session start: `{ brief, records[], packets[], last_seq }`. Records that cite the given files
  or PR come first, then active decisions and constraints. This replaces the two calls the
  SessionStart hook makes today.

Ranking for `q` searches: FTS5 `bm25` with title weighted above body, then a kind boost
(constraint and decision above fact, task, question), then a recency tiebreak. Superseded and
resolved records stay searchable with `status=all` but never enter the brief or the context bundle.

## 3. The brief

- Budgeted by section, not by cutting the end: curated text up to 8,000 chars, then decisions,
  constraints, open questions, open tasks and recent packets each get a fixed share, and a
  section that overflows ends with "N more: memory_search kind=...".
- Records not touched in 14 days are marked "(stale?)" so a human or the manager can resolve them.
- The curated part stays human or manager only, as M1 already enforces.

## 4. Handoff packets

- One shape for every handoff (PR opened, task done, "send"): title, goal, changed, decisions,
  questions, asks, refs {repo, branch, sha, pr}. Server cap of 4 KB for the packet body.
- Opt-in promotion: `promote: true` on a packet turns each listed decision into a `decision`
  record and each question into a `question` record, citing the packet as evidence. No model is
  involved; it is a straight copy, so the author stays responsible for the wording.
- Packets never carry code or diffs; refs point to git and the reader fetches the code itself.

## 5. Compaction survival

- PreCompact (Phase 0, unchanged): private local archive of the transcript, cheap signals
  (files, commits, PRs) shared as a `checkpoint` event after a secret scan.
- SessionStart pack, in priority order with a total budget of about 12,000 chars (~3k tokens):
  1. the private working-state note, 2. the last local checkpoint, 3. the context bundle from
  section 2, 4. unread event headers. Lower items shrink first when the budget is tight.
- On `source=compact` the pack also says which memory records this session wrote before
  compacting, so the agent does not write them again.

## 6. Context safety

- Everything from the room that reaches a model is wrapped as data: memory search results, the
  brief's template part and the context bundle get the same `<relay-event>`-style wrapper and
  closing-tag escaping that `fmtEvent` already gives events. Today the brief and search results
  are injected unwrapped; that is the first fix.
- The server refuses to store obvious secrets (private keys, provider API keys, Tandem tokens)
  in events, records and the brief, with the same pattern list the client uses. The client check
  stays as the first line; the server check catches old or modified clients and the importer.
- Record titles and bodies are plain text: no tags, no "system:"-style prefixes survive the
  wrapper, and length caps stay as M1 set them (title 160, body 600).

## 7. Open questions (for the PM to batch for Mason)

1. Who may change the status of, or supersede, a record someone else wrote? M1 lets any member
   or agent do it. Proposal: the author, any human, or the manager agent; other agents propose
   a superseding record instead.
2. Should private-scope records be allowed at all in a shared room, or live only in the local
   working-state note? Proposal: keep them, since they let one person's agents share notes.
