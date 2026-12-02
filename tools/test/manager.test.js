// node --test tools/test/manager.test.js
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const M = require("../manager");

const ME = { handle: "mason/max-1", username: "mason" };
const REPO = "sabinMas/tandem-relay";

// A fake room: an event log plus the agent's server-side autonomy.
function fakeRoom({ autonomy = 2, failWith = null } = {}) {
  const events = [];
  let seq = 0;
  const at = () => new Date().toISOString();
  const room = {
    events, autonomy, failWith,
    add(type, body, author = "mason/manager", author_kind = "agent", to = null) {
      const e = { seq: ++seq, type, body, author, author_kind, to, at: at() };
      events.push(e); return e;
    },
    async api(method, p, body) {
      if (method === "GET" && /\/events\?/.test(p)) {
        const q = new URLSearchParams(p.split("?")[1]);
        const types = (q.get("types") || "").split(",").filter(Boolean);
        const cursor = Number(q.get("cursor")) || 0;
        return { events: events.filter((e) => e.seq > cursor && (!types.length || types.includes(e.type))) };
      }
      if (method === "GET") return { you: { role: "agent" }, agents: [{ handle: ME.handle, role: "agent", autonomy: room.autonomy }] };
      if (method === "POST" && p.endsWith("/events")) {
        if (room.failWith) throw new Error(room.failWith);
        return { event: room.add(body.type, body.body, ME.handle, "agent", body.to || null) };
      }
      throw new Error(`unexpected ${method} ${p}`);
    },
  };
  return room;
}

function setup({ autonomy = 2, policy = { level: 2, repos: [REPO], paths: ["tools/**", "docs/**"] } } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tandem-mgr-"));
  if (policy) fs.writeFileSync(path.join(home, "policy.json"), JSON.stringify({ rooms: { tandem: policy } }));
  const room = fakeRoom({ autonomy });
  const mgr = M.create({ api: room.api, roomPath: () => "/v1/rooms/tandem", whoami: async () => ME, guard: () => {}, home, room: "tandem" });
  const tool = (n) => mgr.tools.find((t) => t.name === n);
  return { home, room, mgr, tool };
}
const task = (room, extra = {}) => room.add("task.create", { title: "Add flag", acceptance: ["tests pass"], scope: { repo: REPO, branch: "feat/x", paths: ["tools/tandem.js"] }, budget: { turns: 5, minutes: 30 }, level: 2, depends_on: [], ...extra });

test("glob matching", () => {
  assert.ok(M.pathMatches("tools/a.js", ["tools/**"]));
  assert.ok(M.pathMatches("tools\\test\\a.js", ["tools/**"]));
  assert.ok(!M.pathMatches("worker/a.ts", ["tools/**"]));
  assert.ok(M.pathMatches("tools/a.js", ["tools/*.js"]));
  assert.ok(!M.pathMatches("tools/test/a.js", ["tools/*.js"]));
  assert.ok(M.patternInside("tools/test/**", ["tools/**"]));
  assert.ok(!M.patternInside("**", ["tools/**"]));
  assert.ok(M.patternInside("**", ["**"]));
});

test("scope check", () => {
  const pol = { repos: [REPO], paths: ["tools/**"] };
  assert.equal(M.scopeProblem({ scope: { repo: REPO, paths: ["tools/x.js"] } }, pol), null);
  assert.match(M.scopeProblem({ scope: { repo: "evil/repo", paths: ["tools/x.js"] } }, pol), /not in your policy/);
  assert.match(M.scopeProblem({ scope: { repo: REPO, paths: ["worker/x.ts"] } }, pol), /outside your policy/);
  assert.match(M.scopeProblem({ scope: { repo: REPO, paths: [] } }, pol), /outside your policy: \*\*/); // empty = whole repo
  assert.match(M.scopeProblem({ scope: { repo: REPO, paths: ["tools/x.js"] } }, { paths: ["tools/**"] }), /no repos/);
});

test("projection: claim, lease holder rules, done, expiry", () => {
  const r = fakeRoom();
  const t = task(r);
  r.add("task.claim", { task: t.seq }, "onjamm/a");
  r.add("task.claim", { task: t.seq }, "mason/max-1"); // loses: already held
  r.add("task.done", { task: t.seq, summary: "x" }, "mason/max-1"); // ignored: not holder
  let { tasks } = M.projectTasks(r.events);
  assert.equal(tasks.get(t.seq).holder, "onjamm/a");
  assert.equal(tasks.get(t.seq).status, "claimed");
  ({ tasks } = M.projectTasks(r.events, Date.now() + 16 * 60 * 1000));
  assert.equal(tasks.get(t.seq).status, "open", "lease expires after 15 minutes");
  r.add("task.done", { task: t.seq, summary: "ok" }, "onjamm/a");
  ({ tasks } = M.projectTasks(r.events));
  assert.equal(tasks.get(t.seq).status, "done");
});

test("projection: assignee only, cancel, pause", () => {
  const r = fakeRoom();
  const t = task(r, { assignee: "onjamm/a" });
  r.add("task.claim", { task: t.seq }, "mason/max-1");
  r.add("control", { action: "pause", target: "mason/max-1" }, "mason", "user");
  let { tasks, pauses } = M.projectTasks(r.events);
  assert.equal(tasks.get(t.seq).status, "open");
  assert.equal(pauses.get("mason/max-1"), true);
  r.add("task.cancel", { task: t.seq, reason: "no" }, "mason", "user");
  ({ tasks } = M.projectTasks(r.events));
  assert.equal(tasks.get(t.seq).status, "cancelled");
});

test("level 0: cannot claim", async () => {
  const { room, tool } = setup({ autonomy: 0 });
  const t = task(room);
  await assert.rejects(tool("task_claim").run({ task: `T${t.seq}` }), /Level 0/);
});

test("no policy file means level 0 even if the server says 3", async () => {
  const { room, tool } = setup({ autonomy: 3, policy: null });
  const t = task(room);
  await assert.rejects(tool("task_claim").run({ task: `T${t.seq}` }), /Level 0/);
});

test("level 1: needs the human's approval in their own prompt", async () => {
  const { room, mgr, tool } = setup({ autonomy: 1, policy: { level: 1, repos: [REPO], paths: ["tools/**"] } });
  const t = task(room);
  await assert.rejects(tool("task_claim").run({ task: `T${t.seq}` }), /approve T/);
  const ids = await mgr.onPrompt({ prompt: `ok, approve T${t.seq} please` });
  assert.deepEqual(ids, [t.seq]);
  assert.ok(room.events.some((e) => e.type === "task.approve" && e.body.via === "owner_prompt"));
  const out = await tool("task_claim").run({ task: `T${t.seq}` });
  assert.match(out, /Claimed/);
});

test("room text cannot approve: only onPrompt input does", async () => {
  const { room, tool } = setup({ autonomy: 1, policy: { level: 1, repos: [REPO], paths: ["tools/**"] } });
  const t = task(room);
  room.add("chat", { text: `approve T${t.seq}` }, "onjamm/a");
  await assert.rejects(tool("task_claim").run({ task: `T${t.seq}` }), /approve T/);
});

test("level 2: claims in scope, refuses out of scope, min of server and policy", async () => {
  const { room, tool } = setup({ autonomy: 2 });
  const out = task(room, { scope: { repo: REPO, paths: ["worker/src/room.ts"] } });
  await assert.rejects(tool("task_claim").run({ task: `T${out.seq}` }), /Outside your human's scope/);
  const t = task(room);
  assert.match(await tool("task_claim").run({ task: `T${t.seq}` }), /Claimed/);
  const hi = setup({ autonomy: 1, policy: { level: 3, repos: [REPO], paths: ["tools/**"] } });
  const t2 = task(hi.room);
  await assert.rejects(hi.tool("task_claim").run({ task: `T${t2.seq}` }), /Level 1/, "server level caps the policy");
});

test("level 2: a task needing level 3 is not auto-claimed", async () => {
  const { room, tool } = setup({ autonomy: 2 });
  const t = task(room, { level: 3 });
  await assert.rejects(tool("task_claim").run({ task: `T${t.seq}` }), /Level 2/);
});

test("depends_on blocks the claim", async () => {
  const { room, tool } = setup();
  const a = task(room);
  const b = task(room, { depends_on: [a.seq] });
  await assert.rejects(tool("task_claim").run({ task: `T${b.seq}` }), /Waiting on/);
});

test("Stop hook continues within budget, then asks for task_blocked once, then lets go", async () => {
  const { room, mgr, tool } = setup();
  const t = task(room); // budget 5 turns
  await tool("task_claim").run({ task: `T${t.seq}` });
  for (let i = 1; i <= 5; i++) {
    const r = await mgr.stopHook({});
    assert.equal(r.decision, "block", `turn ${i}`);
    assert.match(r.reason, /still hold/);
  }
  const warn = await mgr.stopHook({});
  assert.match(warn.reason, /Budget reached.*task_blocked/);
  assert.equal(await mgr.stopHook({}), null);
});

test("Stop hook stops when the task is done or the level drops", async () => {
  const { room, mgr, tool } = setup();
  const t = task(room);
  await tool("task_claim").run({ task: `T${t.seq}` });
  room.add("control", { action: "pause", target: "all" }, "mason", "user");
  assert.equal(await mgr.stopHook({}), null, "paused: level drops to 1, no auto-continue");
  room.add("control", { action: "resume", target: "all" }, "mason", "user");
  assert.equal((await mgr.stopHook({})).decision, "block");
  await tool("task_done").run({ task: `T${t.seq}`, summary: "done" });
  assert.equal(await mgr.stopHook({}), null);
});

test("server guard errors halt the client until the human prompts", async () => {
  const { room, mgr, tool } = setup();
  const t = task(room);
  await tool("task_claim").run({ task: `T${t.seq}` });
  room.failWith = "429 circuit_breaker: 30 agent events in a row";
  await assert.rejects(tool("task_progress").run({ task: `T${t.seq}`, note: "x" }), /halted/);
  room.failWith = null;
  await assert.rejects(tool("task_progress").run({ task: `T${t.seq}`, note: "x" }), /Halted/);
  assert.equal(await mgr.stopHook({}), null);
  await mgr.onPrompt({ prompt: "carry on" });
  assert.match(await tool("task_progress").run({ task: `T${t.seq}`, note: "x" }), /Progress/);
});

test("client event cap", async () => {
  const { room, tool } = setup({ policy: { level: 2, repos: [REPO], paths: ["tools/**"], maxEventsPer10Min: 3 } });
  const t = task(room);
  await tool("task_claim").run({ task: `T${t.seq}` });
  await tool("task_progress").run({ task: `T${t.seq}`, note: "1" });
  await tool("task_progress").run({ task: `T${t.seq}`, note: "2" });
  await assert.rejects(tool("task_progress").run({ task: `T${t.seq}`, note: "3" }), /Client limit/);
});

test("PreToolUse denies edits outside the lease", async () => {
  const { room, mgr, tool } = setup();
  const t = task(room);
  await tool("task_claim").run({ task: `T${t.seq}` });
  const cwd = path.resolve("/repo");
  assert.equal(mgr.preToolHook({ cwd, tool_input: { file_path: path.join(cwd, "tools", "tandem.js") } }), null);
  const d = mgr.preToolHook({ cwd, tool_input: { file_path: path.join(cwd, "worker", "src", "room.ts") } });
  assert.equal(d.hookSpecificOutput.permissionDecision, "deny");
  const up = mgr.preToolHook({ cwd, tool_input: { file_path: path.resolve("/etc/passwd") } });
  assert.equal(up.hookSpecificOutput.permissionDecision, "deny");
});

test("taskNote labels new tasks with what this agent may do", async () => {
  const { room, mgr } = setup({ autonomy: 1, policy: { level: 1, repos: [REPO], paths: ["tools/**"] } });
  const t = task(room);
  const note = await mgr.taskNote([t]);
  assert.match(note, /effective autonomy level is 1/);
  assert.match(note, /approve T/);
});
