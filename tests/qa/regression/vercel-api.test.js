// Regression suite for the current (Vercel + GitHub issues) relay. Proves the old relay still
// works while M1 replaces it. Runs fully offline against tests/qa/helpers/fake-github.js.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { createFakeGitHub } = require("../helpers/fake-github");
const v = require("../helpers/vercel");

let gh, mason, onjamm;
before(async () => {
  gh = createFakeGitHub();
  v.setupEnv(await gh.start());
  mason = await v.login("Mason");
  onjamm = await v.login("Onjamm");
});
after(() => gh.stop());

test("login: wrong, short and missing keys are rejected", async () => {
  assert.equal((await v.call("login.js", { method: "POST", body: { key: "x".repeat(40) } })).status, 401);
  assert.equal((await v.call("login.js", { method: "POST", body: { key: "short" } })).status, 401);
  assert.equal((await v.call("login.js", { method: "POST", body: {} })).status, 401);
  assert.equal((await v.call("login.js", { method: "GET" })).status, 405);
});

test("login: cookie is HttpOnly, Secure, SameSite=Strict", async () => {
  const r = await v.call("login.js", { method: "POST", body: { key: v.KEYS.Mason } });
  assert.equal(r.body.name, "Mason");
  for (const attr of ["HttpOnly", "Secure", "SameSite=Strict"]) assert.match(r.headers["set-cookie"], new RegExp(attr));
});

test("every data route returns 401 without a valid session", async () => {
  const bad = "tr_session=eyJuIjoiTWFzb24iLCJlIjo5OTk5OTk5OTk5OTk5fQ.forged";
  for (const [route, method] of [["poll.js", "GET"], ["send.js", "POST"], ["context.js", "GET"], ["me.js", "GET"]]) {
    assert.equal((await v.call(route, { method })).status, 401, `${route} with no cookie`);
    assert.equal((await v.call(route, { method, cookie: bad })).status, 401, `${route} with forged cookie`);
  }
});

test("expired cookie is rejected", async () => {
  const crypto = require("crypto");
  const payload = Buffer.from(JSON.stringify({ n: "Mason", e: Date.now() - 1000 })).toString("base64url");
  const sig = crypto.createHmac("sha256", process.env.SESSION_SECRET).update(payload).digest("base64url");
  assert.equal((await v.call("me.js", { cookie: `tr_session=${payload}.${sig}` })).status, 401);
});

test("me: returns the signed-in name and the roster", async () => {
  const r = await v.call("me.js", { cookie: mason });
  assert.deepEqual(r.body, { name: "Mason", people: ["Mason", "Onjamm"], ready: true });
});

test("send + poll: a message from one person reaches the other with correct attribution", async () => {
  const s = await v.call("send.js", { method: "POST", cookie: mason, body: { text: "hello from Mason", steer: false } });
  assert.equal(s.status, 200);
  const p = await v.call("poll.js", { cookie: onjamm });
  const m = p.body.messages.find((x) => x.id === s.body.message.id);
  assert.equal(m.who, "Mason");
  assert.equal(m.kind, "human");
  assert.equal(m.steer, false);
  assert.equal(m.text, "hello from Mason");
});

test("send: steering is the default when steer is omitted (documented behavior)", async () => {
  const s = await v.call("send.js", { method: "POST", cookie: mason, body: { text: "do the thing" } });
  assert.equal(s.body.message.steer, true);
  assert.equal(s.body.message.text, "do the thing");
});

test("send: empty and oversized messages are rejected", async () => {
  assert.equal((await v.call("send.js", { method: "POST", cookie: mason, body: { text: "   " } })).status, 400);
  assert.equal((await v.call("send.js", { method: "POST", cookie: mason, body: { text: "a".repeat(20001) } })).status, 400);
});

test("nudge: to a named person, to everyone, and unknown person rejected", async () => {
  const a = await v.call("send.js", { method: "POST", cookie: mason, body: { nudge: true, to: "Onjamm", text: "PR ready" } });
  assert.equal(a.status, 200);
  assert.equal(a.body.message.nudge, true);
  assert.equal(a.body.message.to, "Onjamm");
  assert.equal(a.body.message.text, "PR ready");
  const b = await v.call("send.js", { method: "POST", cookie: mason, body: { nudge: true } });
  assert.equal(b.body.message.to, null);
  assert.match(b.body.message.text, /Please check Tandem Relay/);
  assert.equal((await v.call("send.js", { method: "POST", cookie: mason, body: { nudge: true, to: "Mallory" } })).status, 400);
});

test("poll ?after= returns only newer messages", async () => {
  const first = await v.call("poll.js", { cookie: mason });
  const last = first.body.messages.at(-1);
  const s = await v.call("send.js", { method: "POST", cookie: onjamm, body: { text: "newer", steer: false } });
  const p = await v.call("poll.js", { cookie: mason, query: { after: String(last.id), since: last.at } });
  assert.deepEqual(p.body.messages.map((m) => m.id), [s.body.message.id]);
});

test("poll: marks the web user present", async () => {
  const p = await v.call("poll.js", { cookie: onjamm });
  const me = p.body.presence.find((x) => x.name === "Onjamm" && x.kind === "web");
  assert.ok(me && me.online);
});

test("context: append adds a dated entry; replace with stale sha returns 409", async () => {
  const a = await v.call("context.js", { method: "POST", cookie: mason, body: { text: "Decision: use D1" } });
  assert.equal(a.status, 200);
  assert.match(a.body.text, /## \d{4}-\d\d-\d\d \d\d:\d\d UTC, Mason\n\nDecision: use D1/);
  const g = await v.call("context.js", { cookie: onjamm });
  assert.equal(g.body.text, a.body.text);
  const ok = await v.call("context.js", { method: "PUT", cookie: onjamm, body: { text: "# fresh", sha: g.body.sha } });
  assert.equal(ok.status, 200);
  const stale = await v.call("context.js", { method: "PUT", cookie: mason, body: { text: "# clobber", sha: g.body.sha } });
  assert.equal(stale.status, 409);
});

test("context: two concurrent appends both land (retry on conflict)", async () => {
  const [a, b] = await Promise.all([
    v.call("context.js", { method: "POST", cookie: mason, body: { text: "entry-A" } }),
    v.call("context.js", { method: "POST", cookie: onjamm, body: { text: "entry-B" } }),
  ]);
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  const g = await v.call("context.js", { cookie: mason });
  assert.match(g.body.text, /entry-A/);
  assert.match(g.body.text, /entry-B/);
});

test("GitHub outage surfaces as 502, not a crash", async () => {
  // Sending clears the 2-second message cache so the poll really hits GitHub.
  await v.call("send.js", { method: "POST", cookie: mason, body: { text: "bust cache", steer: false } });
  gh.state.failNext.push({ match: /GET .*\/comments$/, status: 500 });
  const p = await v.call("poll.js", { cookie: mason });
  assert.equal(p.status, 502);
  assert.equal(p.body.error, "github");
  gh.state.failNext.length = 0;
});
