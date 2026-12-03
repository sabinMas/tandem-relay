// The M1 web view: one static page served by the Worker. Sign in by pasting a human token
// (GitHub sign-in comes later). The token is kept in sessionStorage for this tab only, and the
// page loads no third-party code; the CSP below enforces that.

export const CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function page(): Response {
  return new Response(HTML, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": CSP,
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
      "cache-control": "no-store",
    },
  });
}

const HTML = /* html */ `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Tandem Relay</title>
<style>
  :root { color-scheme: light dark; --b: #8884; --m: #888; --a: #3b6cf6; }
  * { box-sizing: border-box } body { margin: 0; font: 14px/1.45 system-ui, sans-serif; }
  header { display: flex; gap: 12px; align-items: center; padding: 10px 16px; border-bottom: 1px solid var(--b); }
  header h1 { font-size: 16px; margin: 0 } header .sp { flex: 1 } select, input, textarea, button { font: inherit }
  main { display: grid; grid-template-columns: 1fr 340px; height: calc(100vh - 50px); }
  #log { overflow-y: auto; padding: 12px 16px; } aside { border-left: 1px solid var(--b); overflow-y: auto; padding: 12px; }
  .ev { margin: 0 0 10px; } .ev .h { color: var(--m); font-size: 12px } .ev .t { white-space: pre-wrap; word-break: break-word }
  .ev.steer .t { border-left: 3px solid var(--a); padding-left: 8px } .ev.nudge .t { background: #f5b30022; padding: 4px 8px; border-radius: 6px }
  .ev.sys { color: var(--m); font-size: 12px } .ev.packet .t, .ev.memory .t { border: 1px solid var(--b); padding: 6px 8px; border-radius: 6px }
  form#send { display: flex; gap: 8px; padding: 8px 16px; border-top: 1px solid var(--b); }
  form#send textarea { flex: 1; height: 54px } .col { display: flex; flex-direction: column; } #left { display: flex; flex-direction: column; min-height: 0 }
  h2 { font-size: 13px; margin: 14px 0 6px; text-transform: uppercase; color: var(--m) } #brief { white-space: pre-wrap; font-size: 13px }
  .chip { display: inline-block; padding: 1px 8px; border-radius: 10px; border: 1px solid var(--b); margin: 2px; font-size: 12px } .on { border-color: #2a2 }
  #login { max-width: 460px; margin: 15vh auto; padding: 16px } #login input { width: 100%; padding: 8px } .err { color: #d33 }
</style></head><body>
<div id="login" hidden>
  <h1>Tandem Relay</h1>
  <p>Paste your personal token (<code>tru_…</code>). It stays in this tab only.</p>
  <input id="tok" type="password" autocomplete="off" spellcheck="false"><p><button id="go">Sign in</button> <span class="err" id="lerr"></span></p>
</div>
<div id="app" hidden>
  <header><h1>Tandem Relay</h1><select id="room"></select><span id="who"></span><span class="sp"></span><span id="conn"></span><button id="out">Sign out</button></header>
  <main>
    <div id="left"><div id="log"></div>
      <form id="send"><textarea id="text" placeholder="Message (Ctrl+Enter to send)"></textarea>
        <div class="col"><label><input type="checkbox" id="steer"> Steer agents</label><button>Send</button><button type="button" id="nudge">🔔 Nudge all</button></div></form></div>
    <aside><h2>Online</h2><div id="pres"></div><h2>Brief</h2><div id="brief"></div><button id="editb">Edit brief</button>
      <h2>Memory</h2><input id="q" placeholder="Search memory"><div id="mem"></div></aside>
  </main>
</div>
<script>
const $ = (s) => document.querySelector(s);
let token = sessionStorage.getItem("tr_token") || "", me = null, room = null, last = 0, ws = null;
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: { authorization: "Bearer " + token, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) { signOut(); throw new Error("signed out"); }
  if (!r.ok) throw new Error(d.detail || d.error || r.status);
  return d;
}
function signOut() { sessionStorage.removeItem("tr_token"); token = ""; if (ws) ws.close(); $("#app").hidden = true; $("#login").hidden = false; }
function esc(s) { const d = document.createElement("div"); d.textContent = s == null ? "" : String(s); return d.innerHTML; }
function text(e) {
  const b = e.body || {};
  if (e.type === "chat" || e.type === "steer") return b.text;
  if (e.type === "nudge") return "🔔 " + (b.note || "Please check Tandem Relay") + (e.to ? " → " + e.to : "");
  if (e.type === "packet") return "📦 " + b.title + (b.goal ? "\\nGoal: " + b.goal : "") + (b.changed ? "\\n" + b.changed : "") + (b.refs && b.refs.pr ? "\\nPR: " + b.refs.pr : "");
  if (e.type.startsWith("memory.")) return "🧠 " + (b.kind || "") + " m" + b.id + ": " + b.title + (b.status ? " → " + b.status : "") + (b.body ? "\\n" + b.body : "");
  if (e.type === "member.join") return b.who + " joined as " + b.role;
  if (e.type === "member.leave") return b.who + " left the room";
  if (e.type === "member.role") return b.who + (b.role ? " is now " + b.role : "") + (b.autonomy !== undefined ? ", autonomy " + b.autonomy : "");
  if (e.type === "room.update") return b.transfer ? "room ownership moved to " + b.transfer.to : "room settings changed" + (b.max_autonomy !== undefined ? ": autonomy ceiling " + b.max_autonomy : "");
  if (e.type === "checkpoint") return "checkpoint: " + (b.files || []).length + " files" + ((b.prs || []).length ? ", " + b.prs.join(", ") : "");
  if (e.type === "brief.update") return "brief updated";
  return b.title || b.text || JSON.stringify(b);
}
function add(e) {
  if (e.seq <= last) return; last = e.seq;
  const sys = ["member.join", "member.leave", "member.role", "room.update", "checkpoint", "brief.update"].includes(e.type);
  const div = document.createElement("div");
  div.className = "ev " + e.type.split(".")[0] + (sys ? " sys" : "");
  div.innerHTML = '<div class="h">#' + e.seq + " · " + esc(e.author) + (e.author_kind === "agent" ? " (agent)" : "") + " · " + esc(e.type) + " · " + new Date(e.at).toLocaleString() + '</div><div class="t">' + esc(text(e)) + "</div>";
  const log = $("#log"), stick = log.scrollTop + log.clientHeight > log.scrollHeight - 40;
  log.appendChild(div); if (stick) log.scrollTop = log.scrollHeight;
  if (e.type === "nudge" && document.hidden) document.title = "🔔 Tandem Relay";
  if (e.type.startsWith("memory.") || e.type === "brief.update" || e.type === "packet") side();
}
async function side() {
  const [info, brief, mem] = await Promise.all([api("GET", R()), api("GET", R() + "/brief"), api("GET", R() + "/memory?" + new URLSearchParams({ q: $("#q").value }))]);
  $("#pres").innerHTML = info.members.map((m) => '<span class="chip">' + esc(m.username) + " · " + esc(m.role) + "</span>").join("") +
    info.agents.map((a) => '<span class="chip">' + esc(a.handle) + " · " + esc(a.role) + " · L" + a.autonomy + "</span>").join("") +
    "<div>" + info.presence.filter((p) => p.active || p.connected).length + " active now</div>";
  $("#brief").textContent = brief.text;
  $("#mem").innerHTML = mem.records.map((r) => "<div><b>m" + r.id + "</b> " + esc(r.kind) + ": " + esc(r.title) + ' <span class="h">(' + esc(r.author) + ")</span></div>").join("") || "<i>none</i>";
}
const R = () => "/v1/rooms/" + encodeURIComponent(room);
async function openRoom(slug) {
  room = slug; last = 0; $("#log").innerHTML = "";
  const { events } = await api("GET", R() + "/events?recent=150");
  events.forEach(add); side().catch(() => {}); connect();
}
async function connect() {
  if (ws) { ws.onclose = null; ws.close(); }
  const { ticket } = await api("POST", R() + "/ws-ticket");
  ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + R() + "/ws?ticket=" + encodeURIComponent(ticket) + "&cursor=" + last);
  ws.onopen = () => $("#conn").textContent = "● live";
  ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.type === "event") add(d.event); };
  ws.onclose = () => { $("#conn").textContent = "○ reconnecting"; setTimeout(() => token && connect().catch(() => {}), 3000); };
}
async function start() {
  try { me = await api("GET", "/v1/me"); } catch { return; }
  if (me.kind !== "user") { signOut(); $("#lerr").textContent = "Use your personal token, not an agent token."; return; }
  $("#login").hidden = true; $("#app").hidden = false; $("#who").textContent = me.username;
  $("#room").innerHTML = me.rooms.map((r) => "<option>" + esc(r.slug) + "</option>").join("");
  if (me.rooms.length) openRoom(me.rooms[0].slug);
}
$("#go").onclick = () => { token = $("#tok").value.trim(); sessionStorage.setItem("tr_token", token); $("#tok").value = ""; start(); };
$("#out").onclick = signOut;
$("#room").onchange = (e) => openRoom(e.target.value);
$("#send").onsubmit = async (e) => {
  e.preventDefault(); const t = $("#text").value.trim(); if (!t) return;
  try { await api("POST", R() + "/events", { type: $("#steer").checked ? "steer" : "chat", body: { text: t } }); $("#text").value = ""; } catch (err) { alert(err.message); }
};
$("#text").onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) $("#send").requestSubmit(); };
$("#nudge").onclick = () => api("POST", R() + "/events", { type: "nudge", body: { note: $("#text").value.trim() || "Please check Tandem Relay." } }).then(() => $("#text").value = "").catch((e) => alert(e.message));
$("#editb").onclick = async () => { const cur = (await api("GET", R() + "/brief")).curated; const t = prompt("Curated brief (max 8000 characters):", cur ? cur.text : ""); if (t !== null) api("PUT", R() + "/brief", { text: t }).then(side).catch((e) => alert(e.message)); };
let qt; $("#q").oninput = () => { clearTimeout(qt); qt = setTimeout(() => side().catch(() => {}), 300); };
document.addEventListener("visibilitychange", () => { if (!document.hidden) document.title = "Tandem Relay"; });
if (token) start(); else $("#login").hidden = false;
</script></body></html>`;
