// Starts the M1 Worker locally (`wrangler dev --local`, Miniflare) on a free port with its own
// throwaway state, and gives tests a small API client. No Cloudflare account, no cost, no secrets:
// the admin token is generated per run and only lives in this process and a temp .dev.vars copy.
const { spawn, spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const WORKER = path.join(ROOT, "worker");
const WRANGLER = path.join(WORKER, "node_modules", ".bin", process.platform === "win32" ? "wrangler.cmd" : "wrangler");

// Why the Worker suite can't run here, or null if it can.
function unavailable() {
  if (!fs.existsSync(path.join(WORKER, "wrangler.jsonc"))) return "M1 worker/ is not on this branch";
  if (!fs.existsSync(WRANGLER)) return "run `npm ci` in worker/ first";
  return null;
}

function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  env.WRANGLER_SEND_METRICS = "false";
  return env;
}

async function startWorker() {
  const persist = fs.mkdtempSync(path.join(os.tmpdir(), "tr-worker-"));
  const admin = "qa-admin-" + crypto.randomBytes(24).toString("hex");
  const port = await freePort();
  const inspector = await freePort(); // two suites at once would both grab the default 9229
  const env = cleanEnv();
  // wrangler reads .dev.vars from the worker dir; pass the admin token with --var instead so
  // nothing is written into the repo.
  const mig = spawnSync(WRANGLER, ["d1", "migrations", "apply", "tandem-relay", "--local", "--persist-to", persist], { cwd: WORKER, env, encoding: "utf8", shell: process.platform === "win32" });
  if (mig.status !== 0) throw new Error(`migrations failed: ${mig.stderr || mig.stdout}`);
  const proc = spawn(WRANGLER, ["dev", "--local", "--port", String(port), "--ip", "127.0.0.1", "--persist-to", persist, "--inspector-port", String(inspector), "--var", `ADMIN_TOKEN:${admin}`, "--show-interactive-dev-session=false"],
    { cwd: WORKER, env, shell: process.platform === "win32" });
  let log = "";
  proc.stdout.on("data", (d) => (log += d));
  proc.stderr.on("data", (d) => (log += d));
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60000;
  for (;;) {
    try { if ((await fetch(`${url}/v1/health`)).ok) break; } catch {}
    if (Date.now() > deadline || proc.exitCode !== null) { proc.kill(); throw new Error(`wrangler dev did not start:\n${log.slice(-2000)}`); }
    await new Promise((r) => setTimeout(r, 300));
  }

  async function api(method, p, token, body) {
    const r = await fetch(url + p, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { status: r.status, body: data };
  }

  return {
    url, admin, api,
    log: () => log,
    // Bootstrap a human with the admin token.
    async user(username) {
      const r = await api("POST", "/v1/admin/users", admin, { username });
      if (r.status !== 201) throw new Error(`user ${username}: ${r.status} ${JSON.stringify(r.body)}`);
      return { username: r.body.user.username, token: r.body.token };
    },
    async room(owner, slug) {
      const r = await api("POST", "/v1/rooms", owner.token, { slug, name: slug });
      if (r.status !== 201) throw new Error(`room ${slug}: ${r.status} ${JSON.stringify(r.body)}`);
      return slug;
    },
    // Invite `user` into `slug` (owner creates the invite).
    async addMember(owner, slug, user, role = "member") {
      const inv = await api("POST", `/v1/rooms/${slug}/invites`, owner.token, { role });
      const j = await api("POST", "/v1/join", user.token, { invite: inv.body.invite });
      if (j.status >= 300) throw new Error(`join: ${j.status} ${JSON.stringify(j.body)}`);
    },
    // Create an agent for `owner` and attach it to `slug`.
    async agent(owner, name, slug, extra = {}) {
      const a = await api("POST", "/v1/agents", owner.token, { name });
      if (a.status !== 201) throw new Error(`agent ${name}: ${a.status} ${JSON.stringify(a.body)}`);
      if (slug) {
        const at = await api("POST", `/v1/rooms/${slug}/agents`, owner.token, { agent: name, ...extra });
        if (at.status !== 201) throw new Error(`attach ${name}: ${at.status} ${JSON.stringify(at.body)}`);
      }
      return { name, handle: a.body.agent.handle, token: a.body.token, owner };
    },
    post: (who, slug, type, body, extra = {}) => api("POST", `/v1/rooms/${slug}/events`, who.token, { type, body, ...extra }),
    stop() {
      proc.kill();
      try { fs.rmSync(persist, { recursive: true, force: true }); } catch {}
    },
  };
}

module.exports = { startWorker, unavailable, ROOT, WORKER };
