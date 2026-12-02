// In-memory stand-in for the slice of the GitHub REST API that Tandem Relay uses.
// Lets the Vercel routes (via GITHUB_API) and pair-server.js (via the fake `gh` CLI) run
// with no network, no token and no cost. Not a full GitHub emulator: only what the app calls.
const http = require("http");
const crypto = require("crypto");

function createFakeGitHub({ owner = "sabinMas", repo = "tandem-relay", login = "tester" } = {}) {
  const state = {
    issues: [],          // { number, title, body, state, pull_request? }
    comments: [],        // { id, issue, body, user: {login}, created_at, updated_at }
    files: {},           // path -> { content (utf8), sha }
    requests: [],        // log of { method, path, login } for assertions
    nextIssue: 1,
    nextComment: 1000,
    clock: Date.parse("2026-12-01T00:00:00Z"),
    failNext: [],        // queue of { match: RegExp, status } to inject errors
  };
  const tick = () => new Date((state.clock += 1000)).toISOString();
  const sha = (s) => crypto.createHash("sha1").update(s).digest("hex");

  function send(res, code, body) {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(body === undefined ? "" : JSON.stringify(body));
  }

  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      const p = url.pathname;
      const who = req.headers["x-fake-login"] || login;
      state.requests.push({ method: req.method, path: p + url.search, login: who });
      const inj = state.failNext.findIndex((f) => f.match.test(`${req.method} ${p}`));
      if (inj >= 0) { const [f] = state.failNext.splice(inj, 1); return send(res, f.status, { message: "injected failure" }); }
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; } catch { return send(res, 400, { message: "bad json" }); }
      const base = `/repos/${owner}/${repo}`;

      if (req.method === "GET" && p === "/user") return send(res, 200, { login: who });

      if (req.method === "GET" && p === "/search/issues") {
        const q = url.searchParams.get("q") || "";
        const t = (q.match(/"([^"]+)"/) || [])[1];
        return send(res, 200, { items: state.issues.filter((i) => !t || i.title.includes(t)) });
      }
      if (!p.startsWith(base)) return send(res, 404, { message: "Not Found" });
      const rest = p.slice(base.length);
      let m;

      if (rest === "/issues" && req.method === "GET") {
        const page = Number(url.searchParams.get("page") || 1), per = Number(url.searchParams.get("per_page") || 30);
        const open = state.issues.filter((i) => i.state === "open");
        return send(res, 200, open.slice((page - 1) * per, page * per));
      }
      if (rest === "/issues" && req.method === "POST") {
        const issue = { number: state.nextIssue++, title: data.title, body: data.body || "", state: "open" };
        state.issues.push(issue);
        return send(res, 201, issue);
      }
      if ((m = rest.match(/^\/issues\/(\d+)\/comments$/))) {
        const n = Number(m[1]);
        if (!state.issues.some((i) => i.number === n)) return send(res, 404, { message: "Not Found" });
        if (req.method === "POST") {
          const at = tick();
          const c = { id: state.nextComment++, issue: n, body: data.body, user: { login: who }, created_at: at, updated_at: at };
          state.comments.push(c);
          return send(res, 201, c);
        }
        const since = url.searchParams.get("since");
        const page = Number(url.searchParams.get("page") || 1), per = Number(url.searchParams.get("per_page") || 30);
        let list = state.comments.filter((c) => c.issue === n);
        if (since) list = list.filter((c) => c.updated_at >= since);
        return send(res, 200, list.slice((page - 1) * per, page * per));
      }
      if ((m = rest.match(/^\/issues\/comments\/(\d+)$/)) && req.method === "PATCH") {
        const c = state.comments.find((x) => x.id === Number(m[1]));
        if (!c) return send(res, 404, { message: "Not Found" });
        c.body = data.body; c.updated_at = tick();
        return send(res, 200, c);
      }
      if ((m = rest.match(/^\/contents\/(.+)$/))) {
        const f = state.files[m[1]];
        if (req.method === "GET") {
          if (!f) return send(res, 404, { message: "Not Found" });
          return send(res, 200, { content: Buffer.from(f.content).toString("base64"), sha: f.sha, encoding: "base64" });
        }
        if (req.method === "PUT") {
          if (f && data.sha !== f.sha) return send(res, 409, { message: "sha does not match" });
          if (!f && data.sha) return send(res, 422, { message: "sha given for new file" });
          const content = Buffer.from(data.content, "base64").toString("utf8");
          state.files[m[1]] = { content, sha: sha(content + Math.random()) };
          return send(res, f ? 200 : 201, { content: { sha: state.files[m[1]].sha } });
        }
      }
      send(res, 404, { message: "Not Found" });
    });
  });

  return {
    state,
    async start() {
      await new Promise((r) => server.listen(0, "127.0.0.1", r));
      this.url = `http://127.0.0.1:${server.address().port}`;
      return this.url;
    },
    stop: () => new Promise((r) => server.close(r)),
    channelComments() {
      const ch = state.issues.find((i) => i.title === "claude-pair channel");
      return ch ? state.comments.filter((c) => c.issue === ch.number) : [];
    },
    // Post a raw comment as if someone wrote it directly on GitHub (bypassing the app).
    rawComment(title, body, who = login) {
      let issue = state.issues.find((i) => i.title === title);
      if (!issue) { issue = { number: state.nextIssue++, title, body: "", state: "open" }; state.issues.push(issue); }
      const at = tick();
      const c = { id: state.nextComment++, issue: issue.number, body, user: { login: who }, created_at: at, updated_at: at };
      state.comments.push(c);
      return c;
    },
  };
}

module.exports = { createFakeGitHub };
