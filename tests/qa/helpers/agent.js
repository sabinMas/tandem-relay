// Simulated Claude Code agent: runs tools/pair-server.js the way Claude Code would
// (MCP over stdio, the UserPromptSubmit hook, the --watch mode), with its own HOME so
// read markers and state files don't leak between agents or onto the tester's machine.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SERVER = path.join(ROOT, "tools", "pair-server.js");
const FAKE_GH = path.join(__dirname, "fake-gh-cli.js");
const REPO = "sabinMas/tandem-relay";

function makeAgent({ name, login = name.toLowerCase(), ghUrl }) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), `tr-${name}-`));
  const bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  if (process.platform === "win32") {
    fs.writeFileSync(path.join(bin, "gh.cmd"), `@"${process.execPath}" "${FAKE_GH}" %*\r\n`);
  } else {
    fs.writeFileSync(path.join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_GH}" "$@"\n`, { mode: 0o755 });
  }
  const env = {
    ...process.env,
    HOME: home, USERPROFILE: home,
    PATH: bin + path.delimiter + process.env.PATH,
    FAKE_GH_URL: ghUrl, FAKE_GH_LOGIN: login,
  };
  // node --test sets this for its own workers; children that inherit it act like test files.
  delete env.NODE_TEST_CONTEXT;
  const argv = (extra = []) => [SERVER, ...extra, "--repo", REPO, "--name", name];

  let proc = null, buf = "", nextId = 1;
  const pending = new Map();
  function ensureMcp() {
    if (proc) return;
    proc = spawn(process.execPath, argv(), { env, stdio: ["pipe", "pipe", "pipe"] });
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line);
        const p = pending.get(msg.id);
        if (p) { pending.delete(msg.id); p(msg); }
      }
    });
  }
  function rpc(method, params, timeoutMs = 20000) {
    ensureMcp();
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { pending.delete(id); reject(new Error(`${name}: ${method} timed out`)); }, timeoutMs);
      pending.set(id, (m) => { clearTimeout(t); resolve(m); });
      proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  return {
    name, login, home, env,
    rpc,
    async init() { return (await rpc("initialize", { protocolVersion: "2025-06-18" })).result; },
    async listTools() { return (await rpc("tools/list", {})).result.tools; },
    // Calls an MCP tool and returns { text, isError }.
    async call(tool, args = {}, timeoutMs) {
      const r = await rpc("tools/call", { name: tool, arguments: args }, timeoutMs);
      if (r.error) return { text: r.error.message, isError: true, rpcError: r.error };
      return { text: r.result.content.map((c) => c.text).join("\n"), isError: !!r.result.isError };
    },
    // Runs the UserPromptSubmit hook once; resolves with additionalContext ("" when nothing new).
    // Async on purpose: the fake GitHub lives in this process, so spawnSync here would deadlock.
    async hook() {
      const out = await this.hookRaw();
      return out ? JSON.parse(out).hookSpecificOutput.additionalContext : "";
    },
    // Same, but resolves with the raw stdout so tests can check it is valid JSON.
    hookRaw() {
      return new Promise((resolve, reject) => {
        const h = spawn(process.execPath, argv(["--hook"]), { env });
        let out = "", err = "";
        h.stdout.on("data", (d) => (out += d));
        h.stderr.on("data", (d) => (err += d));
        h.on("close", (code) => {
          if (code !== 0) return reject(new Error(`hook exited ${code}: ${err}`));
          if (err) return reject(new Error(`hook reported an error: ${err}`));
          resolve(out);
        });
        h.stdin.end("{}");
      });
    },
    // Starts --watch; resolves with { code, stdout } when it exits.
    watch(extra = []) {
      const w = spawn(process.execPath, argv(["--watch", "--interval", "10", ...extra]), { env });
      let out = "";
      w.stdout.on("data", (d) => (out += d));
      const done = new Promise((r) => w.on("exit", (code) => r({ code, stdout: out })));
      return { proc: w, done, kill: () => w.kill() };
    },
    stateFile() {
      const f = path.join(home, ".claude-pair", `${REPO.replace("/", "__")}.json`);
      try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return {}; }
    },
    stop() {
      if (proc) { proc.kill(); proc = null; }
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

module.exports = { makeAgent, ROOT };
