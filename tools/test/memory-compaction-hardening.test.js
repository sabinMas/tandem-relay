// QA follow-ups on Phase 0 compaction (QA-008 and lows from docs/qa/pr4-review.md). Owner: Mnemos.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const c = require("../compaction");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "tandem-harden-"));
const bash = (command, ts) => ({ type: "assistant", timestamp: ts, message: { role: "assistant", content: [{ type: "tool_use", id: "x" + ts, name: "Bash", input: { command } }] } });
const human = (text, ts) => ({ type: "user", timestamp: ts, message: { role: "user", content: text } });

test("archive, checkpoint and note files are private to the user (QA-008)", { skip: process.platform === "win32" }, () => {
  const base = tmp();
  const cwd = tmp();
  const transcript = path.join(tmp(), "t.jsonl");
  fs.writeFileSync(transcript, [human("go", "2026-12-02T10:00:00Z"), bash("ls", "2026-12-02T10:01:00Z")].map((e) => JSON.stringify(e)).join("\n") + "\n");
  const old = process.umask(0o022);
  try {
    c.preCompact({ session_id: "s1", transcript_path: transcript, cwd, trigger: "auto" }, base);
  } finally { process.umask(old); }
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? [path.join(d, e.name), ...walk(path.join(d, e.name))] : [path.join(d, e.name)]));
  const all = walk(base);
  assert.ok(all.some((f) => f.endsWith(".jsonl")), "an archive file was written");
  for (const f of all) {
    const mode = fs.statSync(f).mode & 0o777;
    assert.strictEqual(mode & 0o077, 0, `${path.relative(base, f)} is ${mode.toString(8)}`);
  }
  assert.strictEqual(fs.statSync(base).mode & 0o077, 0);
});

test("project key ignores path case on Windows only", () => {
  assert.strictEqual(c.normalizeCwd("C:\\Users\\Mason\\repo", "win32"), c.normalizeCwd("c:\\users\\mason\\repo\\", "win32"));
  assert.notStrictEqual(c.normalizeCwd("/home/Mason/repo", "linux"), c.normalizeCwd("/home/mason/repo", "linux"));
  assert.strictEqual(c.projectKey("/a/b/../repo"), c.projectKey("/a/repo"));
});

test("recent commands are redacted before they are saved", () => {
  const tok = "gh" + "p_" + "a".repeat(36);
  const s = c.extractSignals([
    bash(`curl -H "Authorization: Bearer ${"z".repeat(24)}" https://api.example.com`, "2026-12-02T10:00:00Z"),
    bash(`GITHUB_TOKEN=${tok} gh api user`, "2026-12-02T10:01:00Z"),
    bash("npm test", "2026-12-02T10:02:00Z"),
  ]);
  const text = s.commands.join("\n");
  assert.ok(!text.includes("z".repeat(24)), text);
  assert.ok(!text.includes(tok), text);
  assert.ok(text.includes("[redacted]"));
  assert.ok(s.commands.includes("npm test"));
});
