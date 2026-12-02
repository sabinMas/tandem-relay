#!/usr/bin/env node
// Fake `gh` CLI for tests. Supports only `gh api <path> [-X METHOD] [--input -]`, which is all
// tools/pair-server.js uses. Forwards to the fake GitHub server at FAKE_GH_URL as FAKE_GH_LOGIN.
const args = process.argv.slice(2);
if (args[0] !== "api") { process.stderr.write("fake gh: only `gh api` is supported\n"); process.exit(1); }
let path = null, method = "GET", useInput = false;
for (let i = 1; i < args.length; i++) {
  if (args[i] === "-X") method = args[++i];
  else if (args[i] === "--input") { useInput = args[++i] === "-"; }
  else if (!path) path = args[i];
}
(async () => {
  let body;
  if (useInput) { body = ""; for await (const c of process.stdin) body += c; }
  const r = await fetch(`${process.env.FAKE_GH_URL}/${path.replace(/^\//, "")}`, {
    method,
    headers: { "x-fake-login": process.env.FAKE_GH_LOGIN || "tester", ...(body ? { "content-type": "application/json" } : {}) },
    body: body || undefined,
  });
  const text = await r.text();
  if (!r.ok) { process.stderr.write(`gh: ${JSON.parse(text || "{}").message || "error"} (HTTP ${r.status})\n`); process.exit(1); }
  process.stdout.write(text);
})().catch((e) => { process.stderr.write(`fake gh: ${e.message}\n`); process.exit(1); });
