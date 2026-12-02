// Run with: npm test   (node's built-in test runner, no dependencies)
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const c = require("../compaction");

const SERVER = path.join(__dirname, "..", "pair-server.js");
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tandem-test-"));

function user(text, ts) { return { type: "user", timestamp: ts, message: { role: "user", content: text } }; }
let nextId = 0;
function toolUse(name, input, ts) { return { type: "assistant", timestamp: ts, message: { role: "assistant", content: [{ type: "tool_use", id: `t${++nextId}`, name, input }] } }; }
function toolResult(text, ts) { return { type: "user", timestamp: ts, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: text }] } }; }
const jsonl = (entries) => entries.map((e) => JSON.stringify(e)).join("\n") + "\n";

const SAMPLE = [
  user("Fix the login bug", "2026-12-02T10:00:00Z"),
  toolUse("Edit", { file_path: "/repo/api/login.js" }, "2026-12-02T10:01:00Z"),
  toolUse("Write", { file_path: "/repo/api/new.js" }, "2026-12-02T10:02:00Z"),
  toolUse("Bash", { command: "git commit -m 'fix login'\necho done" }, "2026-12-02T10:03:00Z"),
  toolResult("[claude/fix 1a2b3c4] fix login\n 1 file changed", "2026-12-02T10:03:01Z"),
  toolResult("Created https://github.com/sabinMas/tandem-relay/pull/7", "2026-12-02T10:04:00Z"),
  user("<system-reminder>meta</system-reminder>", "2026-12-02T10:05:00Z"),
  user("Now add a test", "2026-12-02T10:06:00Z"),
];

test("extractSignals finds files, commands, commits, PRs and human turns", () => {
  const s = c.extractSignals(SAMPLE);
  assert.deepStrictEqual(s.files, ["/repo/api/login.js", "/repo/api/new.js"]);
  assert.deepStrictEqual(s.commands, ["git commit -m 'fix login'"]);
  assert.deepStrictEqual(s.commits, ["1a2b3c4 (claude/fix) fix login"]);
  assert.deepStrictEqual(s.prs, ["https://github.com/sabinMas/tandem-relay/pull/7"]);
  assert.strictEqual(s.turns, 2);
});

test("parseLines skips a half-written line", () => {
  assert.strictEqual(c.parseLines('{"a":1}\n{"b":').length, 1);
});

test("preCompact archives only lines since the last checkpoint", () => {
  const home = tmp(), cwd = "/work/proj";
  const tp = path.join(home, "t.jsonl");
  fs.writeFileSync(tp, jsonl(SAMPLE.slice(0, 3)));
  const a = c.preCompact({ session_id: "s1", transcript_path: tp, cwd, trigger: "auto" }, home);
  assert.strictEqual(a.lines, 3);
  assert.ok(fs.existsSync(a.archive));
  fs.appendFileSync(tp, jsonl(SAMPLE.slice(3)));
  const b = c.preCompact({ session_id: "s1", transcript_path: tp, cwd }, home);
  assert.strictEqual(b.lines, SAMPLE.length - 3);
  assert.deepStrictEqual(b.files, []);
  assert.strictEqual(b.prs.length, 1);
  assert.strictEqual(fs.readFileSync(b.archive, "utf8").trim().split("\n").length, SAMPLE.length - 3);
});

test("working-state note round-trips and goes stale after many prompts", () => {
  const home = tmp(), cwd = "/work/proj2";
  c.writeNote(home, cwd, "Goal: ship Phase 0");
  assert.strictEqual(c.readNote(home, cwd).text, "Goal: ship Phase 0");
  const tp = path.join(home, "t.jsonl");
  const later = new Date(Date.now() + 60000).toISOString();
  fs.writeFileSync(tp, jsonl(Array.from({ length: c.STALE_TURNS + 1 }, (_, i) => user(`prompt ${i}`, later))));
  const cp = c.preCompact({ session_id: "s2", transcript_path: tp, cwd }, home);
  assert.strictEqual(cp.noteStale, true);
  const pack = c.sessionStartPack({ session_id: "s2", cwd, source: "compact" }, home);
  assert.match(pack, /may be stale/);
});

test("notes are kept per project", () => {
  const home = tmp();
  c.writeNote(home, "/a/x", "note A");
  assert.strictEqual(c.readNote(home, "/b/x"), null);
});

test("sessionStartPack includes note, checkpoint, unread headers and context tail", () => {
  const home = tmp(), cwd = "/work/proj3";
  const tp = path.join(home, "t.jsonl");
  fs.writeFileSync(tp, jsonl(SAMPLE));
  c.writeNote(home, cwd, "Goal: finish tests\nNext: run npm test");
  c.preCompact({ session_id: "s3", transcript_path: tp, cwd }, home);
  const big = "# Shared context\n" + Array.from({ length: 400 }, (_, i) => `\n## entry ${i}\n\nsome text ${i}`).join("");
  const pack = c.sessionStartPack({ session_id: "s3", cwd, source: "compact" }, home,
    { headers: ["Onjamm's Claude, 2026-12-02: PR ready"], context: big });
  assert.match(pack, /just compacted/);
  assert.match(pack, /Goal: finish tests/);
  assert.match(pack, /api\/login\.js/);
  assert.match(pack, /pull\/7/);
  assert.match(pack, /PR ready/);
  assert.match(pack, /entry 399/);
  assert.doesNotMatch(pack, /entry 5\b/);
  assert.ok(pack.length < 12000, `pack is ${pack.length} chars`);
});

test("sessionStartPack without anything saved asks for a note", () => {
  const pack = c.sessionStartPack({ session_id: "x", cwd: "/nothing", source: "startup" }, tmp());
  assert.match(pack, /None saved yet/);
});

test("hook modes run end to end through pair-server.js", () => {
  const home = tmp(), cwd = tmp();
  const tp = path.join(home, "t.jsonl");
  fs.writeFileSync(tp, jsonl(SAMPLE));
  const env = { ...process.env, TANDEM_HOME: home, PAIR_REPO: "" };
  const pre = spawnSync(process.execPath, [SERVER, "--precompact"], { input: JSON.stringify({ session_id: "e2e", transcript_path: tp, cwd, trigger: "manual" }), env, encoding: "utf8" });
  assert.strictEqual(pre.status, 0, pre.stderr);
  assert.match(pre.stderr, /checkpoint saved \(8 lines, 2 files\)/);
  const start = spawnSync(process.execPath, [SERVER, "--session-start"], { input: JSON.stringify({ session_id: "e2e", cwd, source: "compact" }), env, encoding: "utf8" });
  assert.strictEqual(start.status, 0, start.stderr);
  const out = JSON.parse(start.stdout);
  assert.strictEqual(out.hookSpecificOutput.hookEventName, "SessionStart");
  assert.match(out.hookSpecificOutput.additionalContext, /api\/new\.js/);
});

test("worknote tools work over MCP without a repo", () => {
  const home = tmp(), cwd = tmp();
  const reqs = [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pair_worknote_write", arguments: { text: "Goal: test MCP" } } },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "pair_worknote_read", arguments: {} } },
  ];
  const r = spawnSync(process.execPath, [SERVER], { input: reqs.map((x) => JSON.stringify(x)).join("\n") + "\n", cwd, env: { ...process.env, TANDEM_HOME: home, PAIR_REPO: "" }, encoding: "utf8", timeout: 10000 });
  const lines = r.stdout.trim().split("\n").map((l) => JSON.parse(l));
  const byId = Object.fromEntries(lines.map((l) => [l.id, l]));
  assert.match(byId[2].result.content[0].text, /saved/);
  assert.match(byId[3].result.content[0].text, /Goal: test MCP/);
});

test("extractSignals ignores non-conversation copies and repeated tool ids", () => {
  const dup = { type: "assistant", message: { content: [{ type: "tool_use", id: "x1", name: "Bash", input: { command: "ls" } }] } };
  const blob = { type: "api-request-blob", message: { content: [{ type: "tool_use", id: "x1", name: "Bash", input: { command: "cd /r && ls" } }] } };
  const s = c.extractSignals([dup, blob, dup]);
  assert.deepStrictEqual(s.commands, ["ls"]);
});
