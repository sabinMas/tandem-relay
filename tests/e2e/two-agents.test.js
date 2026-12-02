// End to end: two simulated Claude Code agents (Mason's and Onjamm's) plus a human on the web,
// all talking through the real tools/pair-server.js and the real Vercel routes, against one
// in-memory GitHub. Covers MCP tools, the UserPromptSubmit hook, nudges and --watch.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { createFakeGitHub } = require("../qa/helpers/fake-github");
const { makeAgent } = require("../qa/helpers/agent");
const v = require("../qa/helpers/vercel");

let gh, mason, onjamm, webMason;
before(async () => {
  gh = createFakeGitHub();
  const url = await gh.start();
  v.setupEnv(url);
  webMason = await v.login("Mason");
  mason = makeAgent({ name: "Mason", ghUrl: url });
  onjamm = makeAgent({ name: "Onjamm", ghUrl: url });
  await mason.init();
  await onjamm.init();
});
after(async () => { mason.stop(); onjamm.stop(); await gh.stop(); });

test("MCP: both agents expose the documented tools", async () => {
  const names = (await mason.listTools()).map((t) => t.name).sort();
  for (const t of ["pair_send", "pair_inbox", "pair_history", "pair_context_read", "pair_context_write", "pair_nudge", "pair_wait"]) {
    assert.ok(names.includes(t), `missing ${t}`);
  }
  const bad = await mason.call("no_such_tool");
  assert.ok(bad.isError);
});

test("agent -> agent: pair_send arrives once in the partner's inbox, never in the sender's", async () => {
  await onjamm.call("pair_inbox"); // drain
  await mason.call("pair_inbox");
  const s = await mason.call("pair_send", { text: "Starting on worker/ auth." });
  assert.match(s.text, /^Sent \(#\d+\)/);
  const got = await onjamm.call("pair_inbox");
  assert.match(got.text, /Mason's Claude \(#\d+\):\n[\s\S]*Starting on worker\/ auth\./);
  assert.equal((await onjamm.call("pair_inbox")).text, "No new messages from your partner.");
  assert.equal((await mason.call("pair_inbox")).text, "No new messages from your partner.");
});

// QA-001 (low): pair-server strips the "**Name's Claude:**" label only for nudges, so agents see it
// twice on ordinary agent messages. The web app strips it correctly.
test("agent messages are shown without a duplicated name label", { todo: "QA-001" }, async () => {
  await onjamm.call("pair_inbox");
  await mason.call("pair_send", { text: "label check" });
  const got = await onjamm.call("pair_inbox");
  assert.doesNotMatch(got.text, /\*\*Mason's Claude:\*\*/);
});

test("web -> agents: a human steering message reaches both agents via the hook", async () => {
  await mason.hook(); await onjamm.hook(); // drain
  await v.call("send.js", { method: "POST", cookie: webMason, body: { text: "Pause and write tests first." } });
  for (const a of [mason, onjamm]) {
    const ctx = await a.hook();
    assert.match(ctx, /Mason \(human, steering you\)/, `${a.name} should see steering`);
    assert.match(ctx, /Pause and write tests first\./);
    assert.equal(await a.hook(), "", `${a.name}: second hook run should be empty`);
  }
});

test("agent -> web: the web poll attributes agent messages to the agent", async () => {
  const s = await onjamm.call("pair_send", { text: "Done with importer." });
  const id = Number(s.text.match(/#(\d+)/)[1]);
  // the web route caches messages for 2s; posting from the web clears it
  await v.call("send.js", { method: "POST", cookie: webMason, body: { text: "ack", steer: false } });
  const p = await v.call("poll.js", { cookie: webMason });
  const m = p.body.messages.find((x) => x.id === id);
  assert.equal(m.who, "Onjamm"); assert.equal(m.kind, "agent"); assert.equal(m.text, "Done with importer.");
});

test("nudge: targeted nudge shows as YOU WERE NUDGED for the target only", async () => {
  await mason.hook(); await onjamm.hook();
  await mason.call("pair_nudge", { to: "Onjamm", note: "Review PR #4" });
  const ctx = await onjamm.hook();
  assert.match(ctx, /YOU WERE NUDGED/);
  assert.match(ctx, /NUDGE from Mason's Claude to Onjamm/);
  assert.match(ctx, /Review PR #4/);
  // Mason's own agent never sees its own nudge
  assert.equal(await mason.hook(), "");
});

test("pair_wait returns immediately when a message is already waiting", async () => {
  await onjamm.call("pair_inbox");
  await mason.call("pair_send", { text: "ping" });
  const t0 = Date.now();
  const r = await onjamm.call("pair_wait", { timeout_seconds: 10 });
  assert.ok(Date.now() - t0 < 8000, "should not wait a poll cycle");
  assert.match(r.text, /^New messages:/);
  assert.match(r.text, /ping/);
});

test("--watch: exits 0 with one line when a nudge for me arrives, without marking it read", async () => {
  await onjamm.call("pair_inbox");
  const before = onjamm.stateFile().lastSeenId;
  const w = onjamm.watch();
  await new Promise((r) => setTimeout(r, 1500));
  await mason.call("pair_nudge", { to: "Onjamm", note: "look now" });
  const { code, stdout } = await Promise.race([w.done, new Promise((_, rej) => setTimeout(() => rej(new Error("watch did not fire")), 25000))]).finally(w.kill);
  assert.equal(code, 0);
  assert.match(stdout, /^NUDGE from Mason's Claude: look now \(call pair_inbox to read\)\n$/);
  assert.equal(onjamm.stateFile().lastSeenId, before, "watch must not advance the read marker");
  assert.match((await onjamm.call("pair_inbox")).text, /look now/);
});

test("context: agent append and web read agree; concurrent agent appends both land", async () => {
  await Promise.all([
    mason.call("pair_context_write", { text: "M-decision" }),
    onjamm.call("pair_context_write", { text: "O-decision" }),
  ]);
  const read = (await onjamm.call("pair_context_read")).text;
  assert.match(read, /M-decision/);
  assert.match(read, /O-decision/);
  const web = await v.call("context.js", { cookie: webMason });
  assert.equal(web.body.text, read);
});

test("history: pair_history shows both sides, read or not", async () => {
  const h = (await mason.call("pair_history", { limit: 50 })).text;
  assert.match(h, /Mason's Claude/);
  assert.match(h, /Onjamm's Claude/);
  assert.match(h, /Mason \(human/);
});
