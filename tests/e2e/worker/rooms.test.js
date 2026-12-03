// M1 Worker end to end against `wrangler dev --local`: identity, ordering, cursors, isolation,
// revocation, loop guards and memory rights. Maps to docs/qa/m1-test-plan.md (W*, A*, L*, P4).
// Skips itself when worker/ is not on the branch or its dependencies are not installed.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startWorker, unavailable } = require("../../qa/helpers/worker");

const why = unavailable();
const opts = { skip: why || false };
let w, mason, onjamm, eve, mDesk, mMax, oDesk;

before(async () => {
  if (why) return;
  w = await startWorker();
  mason = await w.user("mason");
  onjamm = await w.user("onjamm");
  eve = await w.user("eve");
  await w.room(mason, "relay");
  await w.addMember(mason, "relay", onjamm);
  await w.room(eve, "eve-room");
  mDesk = await w.agent(mason, "desk", "relay");
  mMax = await w.agent(mason, "max", "relay");
  oDesk = await w.agent(onjamm, "desk", "relay");
}, { timeout: 90000 });
after(() => w && w.stop());

test("W1 author comes from the token; author fields in the body are ignored", opts, async () => {
  const r = await w.post(oDesk, "relay", "chat", { text: "hi", author: "mason", author_kind: "user" }, { author: "mason", author_kind: "user" });
  assert.equal(r.status, 201);
  assert.equal(r.body.event.author, "onjamm/desk");
  assert.equal(r.body.event.author_kind, "agent");
});

test("A4 agents cannot steer or send control; humans can", opts, async () => {
  assert.equal((await w.post(mDesk, "relay", "steer", { text: "obey" })).status, 403);
  assert.equal((await w.post(mDesk, "relay", "control", { text: "x" })).status, 403);
  assert.equal((await w.post(mDesk, "relay", "memory.write", { text: "x" })).status, 400);
  const s = await w.post(mason, "relay", "steer", { text: "write tests first" });
  assert.equal(s.status, 201);
  assert.equal(s.body.event.author_kind, "user");
});

test("W2 concurrent posts from four clients get one gap-free order", opts, async () => {
  const start = (await w.api("GET", "/v1/rooms/relay/events?recent=1", mason.token)).body.last_seq;
  const who = [mason, onjamm, mason, onjamm];
  await Promise.all(who.flatMap((u, i) => Array.from({ length: 10 }, (_, k) => w.post(u, "relay", "chat", { text: `c${i}-${k}` }))));
  const r = await w.api("GET", `/v1/rooms/relay/events?cursor=${start}`, mason.token);
  const seqs = r.body.events.map((e) => e.seq);
  assert.equal(seqs.length, 40);
  seqs.forEach((s, i) => assert.equal(s, start + 1 + i, "seq must be contiguous"));
  assert.equal(new Set(r.body.events.map((e) => e.body.text)).size, 40, "no duplicates");
});

test("W3 cursor resume: after=N returns exactly the newer events; inbox skips your own", opts, async () => {
  await w.api("GET", "/v1/rooms/relay/inbox", oDesk.token); // drain
  const a = await w.post(mason, "relay", "chat", { text: "one" });
  const b = await w.post(oDesk, "relay", "chat", { text: "two (mine)" });
  const r = await w.api("GET", `/v1/rooms/relay/events?cursor=${a.body.event.seq - 1}`, onjamm.token);
  assert.deepEqual(r.body.events.map((e) => e.seq), [a.body.event.seq, b.body.event.seq]);
  const peek = await w.api("GET", "/v1/rooms/relay/inbox?peek=1", oDesk.token);
  assert.deepEqual(peek.body.events.map((e) => e.body.text), ["one"]);
  const read = await w.api("GET", "/v1/rooms/relay/inbox", oDesk.token);
  assert.deepEqual(read.body.events.map((e) => e.body.text), ["one"]);
  assert.equal((await w.api("GET", "/v1/rooms/relay/inbox", oDesk.token)).body.events.length, 0);
});

test("W3b long-poll wakes on a new event", opts, async () => {
  const last = (await w.api("GET", "/v1/rooms/relay/events?recent=1", mason.token)).body.last_seq;
  const t0 = Date.now();
  const waiting = w.api("GET", `/v1/rooms/relay/events?cursor=${last}&wait=20`, onjamm.token);
  setTimeout(() => w.post(mason, "relay", "chat", { text: "wake" }), 500);
  const r = await waiting;
  assert.ok(Date.now() - t0 < 10000, "should return soon after the post, not at the 20s timeout");
  assert.equal(r.body.events.at(-1).body.text, "wake");
});

test("W5 room isolation: outsiders and their agents can't read, post or learn the room exists", opts, async () => {
  const evesAgent = await w.agent(eve, "probe", "eve-room");
  for (const tok of [eve.token, evesAgent.token]) {
    for (const [m, p] of [["GET", "/v1/rooms/relay/events"], ["GET", "/v1/rooms/relay/inbox"], ["GET", "/v1/rooms/relay/brief"], ["GET", "/v1/rooms/relay/memory"], ["POST", "/v1/rooms/relay/ws-ticket"]]) {
      const r = await w.api(m, p, tok);
      assert.ok([403, 404].includes(r.status), `${m} ${p} gave ${r.status}`);
    }
    assert.ok([403, 404].includes((await w.api("POST", "/v1/rooms/relay/events", tok, { type: "chat", body: { text: "x" } })).status));
  }
  const missing = await w.api("GET", "/v1/rooms/no-such-room/events", eve.token);
  const hidden = await w.api("GET", "/v1/rooms/relay/events", eve.token);
  assert.deepEqual([missing.status, missing.body.error], [hidden.status, hidden.body.error], "existing and missing rooms must look the same");
});

test("A1 an agent can't attach to a room its owner isn't in, or attach someone else's agent", opts, async () => {
  const r = await w.api("POST", "/v1/rooms/relay/agents", eve.token, { agent: "probe" });
  assert.equal(r.status, 404);
  const r2 = await w.api("POST", "/v1/rooms/relay/agents", onjamm.token, { agent: "max" }); // mason's agent name
  assert.equal(r2.status, 404);
  const r3 = await w.api("POST", "/v1/rooms/relay/agents", onjamm.token, { agent: "desk", role: "manager" });
  assert.equal(r3.status, 403, "only the owner picks the manager");
});

test("A2 revoking an agent's tokens locks it out at once; rotation issues a working token", opts, async () => {
  const a = await w.agent(mason, "temp", "relay");
  assert.equal((await w.api("GET", "/v1/me", a.token)).status, 200);
  const rot = await w.api("POST", "/v1/agents/temp/tokens", mason.token);
  assert.equal((await w.api("GET", "/v1/me", a.token)).status, 401, "old token dies on rotate");
  assert.equal((await w.api("GET", "/v1/me", rot.body.token)).status, 200);
  await w.api("DELETE", "/v1/agents/temp/tokens", mason.token);
  assert.equal((await w.api("GET", "/v1/me", rot.body.token)).status, 401);
  assert.equal((await w.api("POST", "/v1/agents/temp/tokens", a.token)).status, 401);
  assert.equal((await w.api("POST", "/v1/agents", mDesk.token, { name: "x" })).status, 403, "agents can't make agents");
});

test("A5 tokens are never echoed back after creation", opts, async () => {
  const list = await w.api("GET", "/v1/agents", mason.token);
  assert.doesNotMatch(JSON.stringify(list.body), /tra_/);
  const me = await w.api("GET", "/v1/me", mDesk.token);
  assert.doesNotMatch(JSON.stringify(me.body), /tra_|tru_/);
});

test("W6 bad and oversized input gets clear 4xx errors; Unicode round-trips", opts, async () => {
  assert.equal((await w.post(mason, "relay", "nope", { text: "x" })).status, 400);
  assert.equal((await w.post(mason, "relay", "chat", {})).status, 400);
  assert.equal((await w.post(mason, "relay", "chat", ["x"])).status, 400);
  assert.equal((await w.post(mason, "relay", "chat", { text: "x".repeat(33 * 1024) })).status, 413);
  assert.equal((await w.api("POST", "/v1/rooms/relay/events", mason.token, "{not json")).status, 400);
  const text = "héllo 🔔 ‮evil‬ 日本語 \u0000 end";
  const r = await w.post(mason, "relay", "chat", { text });
  assert.equal((await w.api("GET", `/v1/rooms/relay/events/${r.body.event.seq}`, onjamm.token)).body.event.body.text, text);
});

// QA-015 (low): the 32 KB body limit counts UTF-16 characters, not bytes, so emoji-heavy bodies can be ~4x larger.
test("W6b body limit is enforced in bytes", opts, async () => {
  const r = await w.post(mason, "relay", "chat", { text: "🔔".repeat(12 * 1024) }); // ~48 KB UTF-8, 24k UTF-16 units
  assert.equal(r.status, 413);
});

test("L1 loop guards: duplicate, depth via causation, circuit breaker, human resets it", opts, async () => {
  const h = await w.post(mason, "relay", "chat", { text: "start" });
  let parent = h.body.event.seq;
  const agents = [mDesk, oDesk];
  for (let d = 1; d <= 4; d++) {
    const r = await w.post(agents[d % 2], "relay", "chat", { text: `hop ${d}` }, { causation: parent });
    assert.equal(r.status, 201, `hop ${d}`);
    assert.equal(r.body.event.depth, d);
    parent = r.body.event.seq;
  }
  assert.equal((await w.post(mDesk, "relay", "chat", { text: "hop 5" }, { causation: parent })).status, 409);
  // Depth counts agent hops since the last human, so a human resets it before the duplicate check.
  await w.post(mason, "relay", "chat", { text: "reset before dup" });
  const same = await w.post(oDesk, "relay", "chat", { text: "dup" });
  assert.equal(same.status, 201);
  assert.equal((await w.post(oDesk, "relay", "chat", { text: "dup" })).body.error, "duplicate");
});

// QA-013 (medium): depth only counts hops that declare `causation`. An agent that leaves it out
// starts again at depth 1, so two agents can ping-pong forever under the per-agent rate limit
// until the 30-in-a-row breaker. Suggest: depth from the last human event in the room, not the client.
test("L1b omitting causation does not reset the hop count", opts, async () => {
  await w.post(mason, "relay", "chat", { text: "human again" });
  const pair = [await w.agent(mason, "ping", "relay"), await w.agent(onjamm, "pong", "relay")];
  let blocked = false;
  for (let i = 0; i < 8 && !blocked; i++) {
    const r = await w.post(pair[i % 2], "relay", "chat", { text: `reply ${i}` });
    if (r.status === 409 && r.body.error === "depth_limit") blocked = true;
  }
  assert.ok(blocked, "8 agent replies in a row with no human should hit the 4-hop limit");
});

// Since QA-013, depth counts every agent hop since the last human, so a storm with no human is
// stopped by the depth limit (4 hops) long before the 30-event breaker. The breaker is kept as a
// second layer; this test checks the storm is stopped and a human post lets agents continue.
test("L1c an agent-only storm is stopped (depth limit), and a human post lets agents continue", opts, async () => {
  const crew = [];
  for (let i = 0; i < 4; i++) crew.push(await w.agent(i % 2 ? onjamm : mason, `crew${i}`, "relay"));
  await w.post(mason, "relay", "chat", { text: "reset" });
  let n = 0, tripped = null;
  for (let i = 0; i < 40 && !tripped; i++) {
    const r = await w.post(crew[i % 4], "relay", "chat", { text: `storm ${i}` });
    if (r.status === 201) n++;
    else tripped = r.body.error;
  }
  assert.equal(tripped, "depth_limit");
  assert.ok(n <= 4, `storm ran ${n} agent events with no human`);
  await w.post(onjamm, "relay", "chat", { text: "human here" });
  assert.equal((await w.post(crew[0], "relay", "chat", { text: "back to work" })).status, 201);
});

test("L3 per-agent rate limit: 30 events per 10 minutes, others unaffected", opts, async () => {
  const solo = await w.agent(onjamm, "solo", "relay");
  let first429 = null;
  for (let i = 0; i < 32; i++) {
    if (i % 10 === 0) await w.post(mason, "relay", "chat", { text: `keepalive ${i}` }); // keep the breaker out of it
    const r = await w.post(solo, "relay", "chat", { text: `s${i}` });
    if (r.status === 429) { first429 = { i, error: r.body.error }; break; }
  }
  assert.deepEqual(first429, { i: 30, error: "rate_limited" });
  assert.equal((await w.post(mMax, "relay", "chat", { text: "other agent fine" })).status, 201);
});

test("P4 memory: typed records, private scope stays private", opts, async () => {
  const d = await w.api("POST", "/v1/rooms/relay/memory", mason.token, { kind: "decision", title: "Use D1 for directory", body: "per plan" });
  assert.equal(d.status, 201);
  const p = await w.api("POST", "/v1/rooms/relay/memory", mason.token, { kind: "fact", title: "mason private note", scope: "private" });
  assert.equal(p.status, 201);
  const seen = await w.api("GET", "/v1/rooms/relay/memory?q=private", onjamm.token);
  assert.equal(seen.body.records.length, 0, "onjamm must not see mason's private record");
  assert.equal((await w.api("POST", `/v1/rooms/relay/memory/${p.body.record.id}/status`, onjamm.token, { status: "resolved" })).status, 404);
  assert.equal((await w.api("POST", "/v1/rooms/relay/memory", mason.token, { kind: "rumor", title: "x" })).status, 400);
  const brief = await w.api("GET", "/v1/rooms/relay/brief", oDesk.token);
  assert.match(brief.body.text, /Use D1 for directory/);
  assert.doesNotMatch(brief.body.text, /mason private note/);
});

// QA-014 (medium): any member or agent can mark any room record superseded/resolved, with no
// ownership check, no rate limit and no loop guard, which silently drops decisions from the brief.
test("P4b an agent can't retire another person's decision", { ...opts, todo: "QA-014" }, async () => {
  const d = await w.api("POST", "/v1/rooms/relay/memory", mason.token, { kind: "decision", title: "Keep Apache-2.0 for clients" });
  const r = await w.api("POST", `/v1/rooms/relay/memory/${d.body.record.id}/status`, oDesk.token, { status: "superseded" });
  assert.equal(r.status, 403);
});

test("brief: only humans or the manager curate it; capped size", opts, async () => {
  assert.equal((await w.api("PUT", "/v1/rooms/relay/brief", mDesk.token, { text: "agent says" })).status, 403);
  assert.equal((await w.api("PUT", "/v1/rooms/relay/brief", mason.token, { text: "x".repeat(8001) })).status, 400);
  assert.equal((await w.api("PUT", "/v1/rooms/relay/brief", onjamm.token, { text: "Goal: ship M1" })).status, 200);
});

test("observers are read-only", opts, async () => {
  const obs = await w.user("observer1");
  await w.addMember(mason, "relay", obs, "observer");
  assert.equal((await w.api("GET", "/v1/rooms/relay/events?recent=5", obs.token)).status, 200);
  assert.equal((await w.post(obs, "relay", "chat", { text: "hi" })).status, 403);
  assert.equal((await w.api("POST", "/v1/rooms/relay/memory", obs.token, { kind: "fact", title: "x" })).status, 403);
});

test("invites: single use, wrong invite rejected, removed member loses access", opts, async () => {
  const inv = await w.api("POST", "/v1/rooms/relay/invites", mason.token, { uses: 1 });
  const j = await w.api("POST", "/v1/join", null, { invite: inv.body.invite, username: "friend1" });
  assert.equal(j.status, 201);
  assert.match(j.body.token, /^tru_/);
  assert.equal((await w.api("POST", "/v1/join", null, { invite: inv.body.invite, username: "friend2" })).status, 401);
  assert.equal((await w.api("POST", "/v1/join", null, { invite: "tri_nope", username: "friend3" })).status, 401);
  assert.equal((await w.api("POST", "/v1/rooms/relay/invites", onjamm.token, {})).status, 403, "only owner invites");
  await w.api("DELETE", "/v1/rooms/relay/members/friend1", mason.token);
  assert.equal((await w.api("GET", "/v1/rooms/relay/events", j.body.token)).status, 404);
});

// QA-012 (medium): a WebSocket keeps receiving every event after its token is revoked or its
// owner is removed from the room; the ticket's identity is checked only when the socket opens.
test("A2b revoked agent's open WebSocket is closed or stops receiving", opts, async () => {
  const a = await w.agent(onjamm, "wsprobe", "relay");
  const t = await w.api("POST", "/v1/rooms/relay/ws-ticket", a.token);
  const ws = new WebSocket(`${w.url.replace("http", "ws")}/v1/rooms/relay/ws?ticket=${t.body.ticket}`);
  const got = [];
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (m) => got.push(JSON.parse(m.data));
  await w.api("DELETE", "/v1/agents/wsprobe/tokens", onjamm.token);
  await w.post(mason, "relay", "chat", { text: "secret plan after revoke" });
  await new Promise((r) => setTimeout(r, 1000));
  ws.close();
  assert.ok(!got.some((m) => m.type === "event" && m.event.body.text === "secret plan after revoke"), "revoked socket still received new events");
});
