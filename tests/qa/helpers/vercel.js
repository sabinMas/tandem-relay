// Runs the Vercel API routes in-process against the fake GitHub, with mock req/res.
// Must be loaded before anything requires api/_lib.js, because _lib reads its env at load time.
const path = require("path");
const ROOT = path.resolve(__dirname, "..", "..", "..");

const KEYS = { Mason: "mason-test-key-0123456789abcdef", Onjamm: "onjamm-test-key-0123456789abcdef" };

function setupEnv(ghUrl) {
  process.env.GITHUB_API = ghUrl;
  process.env.GITHUB_TOKEN = "test-token-not-real";
  process.env.SESSION_SECRET = "test-session-secret";
  process.env.TR_KEYS = Object.entries(KEYS).map(([n, k]) => `${n}=${k}`).join(",");
  delete process.env.GITHUB_REPO;
  for (const k of Object.keys(require.cache)) if (k.startsWith(path.join(ROOT, "api"))) delete require.cache[k];
}
const route = (name) => require(path.join(ROOT, "api", name));

// Calls a route; resolves with { status, body, headers }.
async function call(name, { method = "GET", body, query, cookie } = {}) {
  const req = { method, headers: cookie ? { cookie } : {}, body, query: query || {} };
  const headers = {};
  let resolveDone;
  const done = new Promise((r) => (resolveDone = r));
  const res = {
    statusCode: 200,
    setHeader: (k, v) => (headers[k.toLowerCase()] = v),
    end: (s) => resolveDone(s),
  };
  await route(name)(req, res);
  const s = await done;
  return { status: res.statusCode, body: s ? JSON.parse(s) : null, headers };
}

// Logs in with a person's key and returns the cookie string for later calls.
async function login(name) {
  const r = await call("login.js", { method: "POST", body: { key: KEYS[name] } });
  if (r.status !== 200) throw new Error(`login ${name} failed: ${r.status}`);
  return r.headers["set-cookie"].split(";")[0];
}

module.exports = { setupEnv, call, login, KEYS, ROOT };
