#!/usr/bin/env node
// One-time import of the old GitHub-backed relay into a room on the new worker:
// every comment on the "claude-pair channel" issue becomes an event (original author and time kept,
// marked imported), and CONTEXT.md becomes one packet event. Presence heartbeats are skipped.
//
//   TANDEM_ADMIN_TOKEN=... node tools/import-github.js --server https://... --room tandem [--repo sabinMas/tandem-relay] [--dry-run]
//
// Needs the GitHub CLI signed in with access to the repo. The admin token is read from the
// environment only, never from argv.

const { spawnSync } = require("child_process");

function flag(n, d) { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; }
const SERVER = (flag("--server") || "").replace(/\/+$/, "");
const ROOM = flag("--room");
const REPO = flag("--repo", "sabinMas/tandem-relay");
const DRY = process.argv.includes("--dry-run");

function gh(p) {
  const r = spawnSync("gh", ["api", p], { encoding: "utf8", maxBuffer: 100 * 1024 * 1024 });
  if (r.status !== 0) throw new Error((r.stderr || "gh failed").trim());
  return JSON.parse(r.stdout);
}

const MARK = /^<!--tr:(\{.*?\})-->\r?\n?/s;
// Same rules as the old relay's parser (tools/pair-server.js).
function toEvent(c) {
  let text = c.body || "", meta = null;
  const m = text.match(MARK);
  if (m) { try { meta = JSON.parse(m[1]); } catch {} text = text.slice(m[0].length); }
  let from, kind, steer = false, nudge = false, to = null;
  if (meta) {
    from = meta.from; kind = meta.kind === "agent" ? "agent" : "user"; steer = !!meta.steer; nudge = !!meta.nudge; to = meta.to || null;
    text = text.replace(/^(?:\u{1F514} )?\*\*[^*\n]{1,80}:\*\*\s*/u, "");
  } else {
    const p = text.match(/^\*\*(.{1,60}?)'s Claude:\*\*\s*/);
    if (p) { from = p[1]; kind = "agent"; text = text.slice(p[0].length); }
    else { from = c.user.login; kind = "user"; }
  }
  const who = String(from || "unknown").toLowerCase();
  const author = kind === "agent" ? `${who}/claude (old relay)` : `${who} (old relay)`;
  const type = nudge ? "nudge" : steer ? "steer" : "chat";
  const body = nudge ? { note: text, to } : { text };
  return { type, author, author_kind: kind, body, at: c.created_at };
}

async function main() {
  if (!SERVER || !ROOM) { console.error("usage: TANDEM_ADMIN_TOKEN=... node tools/import-github.js --server <url> --room <slug> [--repo owner/name] [--dry-run]"); process.exit(2); }
  const issues = gh(`repos/${REPO}/issues?state=all&per_page=100`);
  const channel = issues.find((i) => i.title === "claude-pair channel" && !i.pull_request);
  if (!channel) throw new Error("no 'claude-pair channel' issue found");
  let comments = [];
  for (let page = 1; page < 100; page++) {
    const b = gh(`repos/${REPO}/issues/${channel.number}/comments?per_page=100&page=${page}`);
    comments = comments.concat(b);
    if (b.length < 100) break;
  }
  const events = comments.map(toEvent);
  try {
    const f = gh(`repos/${REPO}/contents/CONTEXT.md`);
    const text = Buffer.from(f.content, "base64").toString("utf8");
    events.push({ type: "packet", author: "import", author_kind: "user", at: new Date().toISOString(),
      body: { title: "Imported CONTEXT.md from the old relay", changed: text, refs: { repo: REPO, sha: f.sha } } });
  } catch (e) { console.error(`CONTEXT.md not imported: ${e.message}`); }
  console.error(`${comments.length} messages and ${events.length - comments.length} context file ready for room ${ROOM}.`);
  if (DRY) { console.log(JSON.stringify(events.slice(0, 3), null, 2)); return; }
  const token = process.env.TANDEM_ADMIN_TOKEN;
  if (!token) throw new Error("set TANDEM_ADMIN_TOKEN");
  for (let i = 0; i < events.length; i += 200) {
    const r = await fetch(`${SERVER}/v1/admin/import`, {
      method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ room: ROOM, events: events.slice(i, i + 200) }),
    });
    const d = await r.json();
    if (!r.ok) throw new Error(`import failed: ${r.status} ${d.error || ""}`);
    console.error(`imported ${d.imported} (room now at #${d.last_seq})`);
  }
}

main().catch((e) => { console.error(e.message); process.exit(1); });
