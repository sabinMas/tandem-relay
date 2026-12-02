// Tandem Relay M1 Worker: authentication, the global directory (D1) and routing to room objects.
//
// Credentials (Authorization: Bearer <token>):
//   tru_...  a human's token          tra_...  one agent's token
//   ADMIN_TOKEN (Worker secret)       only for bootstrap: creating the first users
// Only SHA-256 hashes of tokens are stored. Identity always comes from the token, never the body.

import { Room, cursorKey, type Principal } from "./room";
import { page } from "./web";
import { HttpError, checkName, errorResponse, json, newToken, now, randomId, readJson, sha256, str, timingSafeEqual } from "./util";

export { Room };

type Caller = { kind: "user" | "agent"; userId: string; username: string; agentId?: string; agentName?: string; handle: string };

const ROOM_ROUTE = /^\/v1\/rooms\/([^/]+)(\/.*)?$/;

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    try {
      return await route(req, env, ctx);
    } catch (e) {
      return errorResponse(e);
    }
  },
} satisfies ExportedHandler<Env>;

async function route(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const m = req.method;

  if (path === "/" && m === "GET") return page();
  if (path === "/v1") return json({ service: "tandem-relay", version: 1, docs: "https://github.com/sabinMas/tandem-relay/tree/main/worker" });
  if (path === "/v1/health") return json({ ok: true });

  // ----- bootstrap (admin secret) -----
  if (path === "/v1/admin/users" && m === "POST") {
    requireAdmin(req, env);
    const b = await readJson(req);
    const username = checkName(b.username, "username");
    const user = await createUser(env, username, b.github_login ? checkName(b.github_login, "github_login") : null);
    const token = await issueToken(env, "user", user.id, null, "bootstrap");
    return json({ user, token }, 201);
  }
  if (path === "/v1/admin/import" && m === "POST") {
    requireAdmin(req, env);
    const b = await readJson(req, 4 * 1024 * 1024);
    const room = await roomBySlug(env, str(b.room, "room", 64));
    const items = Array.isArray(b.events) ? b.events : [];
    return json(await roomStub(env, room.id).importEvents(items));
  }

  // ----- joining with an invite (may create the account) -----
  if (path === "/v1/join" && m === "POST") return join(req, env);

  // ----- WebSocket: browsers cannot send headers here, so the one-time ticket from
  // POST /v1/rooms/<slug>/ws-ticket (an authenticated call) is the credential. -----
  const wsm = path.match(/^\/v1\/rooms\/([^/]+)\/ws$/);
  if (wsm && m === "GET") {
    const room = await env.DB.prepare("SELECT id FROM rooms WHERE slug = ?").bind(decodeURIComponent(wsm[1]).toLowerCase()).first<{ id: string }>();
    if (!room) throw new HttpError(401, "bad_ticket");
    return roomStub(env, room.id).fetch(req);
  }

  const caller = await authenticate(req, env, ctx);

  if (path === "/v1/me" && m === "GET") {
    const rooms = await myRooms(env, caller);
    return json({ ...caller, rooms });
  }

  // ----- agents and tokens (humans manage their own agents) -----
  if (path === "/v1/agents" && m === "GET") {
    requireHuman(caller);
    const { results } = await env.DB.prepare(
      `SELECT a.id, a.name, a.created_at,
              (SELECT COUNT(*) FROM tokens t WHERE t.agent_id = a.id AND t.revoked_at IS NULL) AS live_tokens
       FROM agents a WHERE a.owner_id = ? ORDER BY a.created_at`,
    ).bind(caller.userId).all();
    return json({ agents: results.map((a: any) => ({ ...a, handle: `${caller.username}/${a.name}` })) });
  }
  if (path === "/v1/agents" && m === "POST") {
    requireHuman(caller);
    const b = await readJson(req);
    const name = checkName(b.name, "agent name");
    const id = randomId("ag_");
    try {
      await env.DB.prepare("INSERT INTO agents (id, owner_id, name, created_at) VALUES (?, ?, ?, ?)").bind(id, caller.userId, name, now()).run();
    } catch (e: any) {
      if (/UNIQUE/i.test(String(e?.message))) throw new HttpError(409, "exists", `you already have an agent named ${name}`);
      throw e;
    }
    const token = await issueToken(env, "agent", caller.userId, id, str(b.label, "label", 80, false) || null);
    return json({ agent: { id, name, handle: `${caller.username}/${name}` }, token }, 201);
  }
  let am = path.match(/^\/v1\/agents\/([^/]+)\/tokens$/);
  if (am) {
    requireHuman(caller);
    const agent = await ownAgent(env, caller, am[1]);
    if (m === "POST") {
      // Rotate: revoke every live token for this agent and issue a new one.
      await env.DB.prepare("UPDATE tokens SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL").bind(now(), agent.id).run();
      const token = await issueToken(env, "agent", caller.userId, agent.id, "rotated");
      return json({ agent: { id: agent.id, name: agent.name, handle: `${caller.username}/${agent.name}` }, token }, 201);
    }
    if (m === "DELETE") {
      const r = await env.DB.prepare("UPDATE tokens SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL").bind(now(), agent.id).run();
      return json({ revoked: r.meta.changes });
    }
  }
  if (path === "/v1/tokens" && m === "POST") {
    // A human mints an extra token for themselves (e.g. a second browser or the CLI).
    requireHuman(caller);
    const b = await readJson(req);
    return json({ token: await issueToken(env, "user", caller.userId, null, str(b.label, "label", 80, false) || null) }, 201);
  }
  if (path === "/v1/tokens/current" && m === "DELETE") {
    const r = await env.DB.prepare("UPDATE tokens SET revoked_at = ? WHERE hash = ? AND revoked_at IS NULL").bind(now(), await sha256(bearer(req)!)).run();
    return json({ revoked: r.meta.changes });
  }

  // ----- rooms -----
  if (path === "/v1/rooms" && m === "GET") return json({ rooms: await myRooms(env, caller) });
  if (path === "/v1/rooms" && m === "POST") {
    requireHuman(caller);
    const b = await readJson(req);
    const slug = checkName(b.slug, "room slug").toLowerCase();
    const name = str(b.name, "name", 80, false) || slug;
    const id = randomId("rm_");
    const at = now();
    try {
      await env.DB.batch([
        env.DB.prepare("INSERT INTO rooms (id, slug, name, owner_id, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, slug, name, caller.userId, at),
        env.DB.prepare("INSERT INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, 'owner', ?)").bind(id, caller.userId, at),
      ]);
    } catch (e: any) {
      if (/UNIQUE/i.test(String(e?.message))) throw new HttpError(409, "exists", `room ${slug} already exists`);
      throw e;
    }
    const stub = roomStub(env, id);
    await stub.init({ id, slug, name });
    await stub.system("member.join", { who: caller.username, role: "owner" });
    return json({ room: { id, slug, name, role: "owner" } }, 201);
  }

  const rm = path.match(ROOM_ROUTE);
  if (rm) return roomRoute(req, env, caller, decodeURIComponent(rm[1]), rm[2] || "/", url);

  throw new HttpError(404, "not_found");
}

// ---------- room routes ----------
async function roomRoute(req: Request, env: Env, caller: Caller, slug: string, sub: string, url: URL): Promise<Response> {
  const room = await roomBySlug(env, slug);
  const p = await principalFor(env, caller, room.id);
  const stub = roomStub(env, room.id);
  const m = req.method;
  const qp = url.searchParams;

  if (sub === "/" && m === "GET") {
    const { results: members } = await env.DB.prepare(
      "SELECT u.username, rm.role FROM room_members rm JOIN users u ON u.id = rm.user_id WHERE rm.room_id = ? ORDER BY rm.joined_at",
    ).bind(room.id).all();
    const { results: agents } = await env.DB.prepare(
      `SELECT u.username || '/' || a.name AS handle, ra.role, ra.autonomy FROM room_agents ra
       JOIN agents a ON a.id = ra.agent_id JOIN users u ON u.id = a.owner_id WHERE ra.room_id = ? ORDER BY ra.attached_at`,
    ).bind(room.id).all();
    return json({ room: { id: room.id, slug: room.slug, name: room.name }, you: p, members, agents, presence: await stub.presence() });
  }
  if (sub === "/events" && m === "GET") {
    const types = qp.get("types")?.split(",").filter(Boolean);
    if (qp.has("recent")) return json(await stub.recent(p, Number(qp.get("recent")) || 100));
    return json(await stub.list(p, { cursor: Number(qp.get("cursor")) || 0, wait: Number(qp.get("wait")) || 0, limit: Number(qp.get("limit")) || undefined, types }));
  }
  if (sub === "/events" && m === "POST") return json({ event: await stub.post(p, await readJson(req)) }, 201);
  let em = sub.match(/^\/events\/(\d+)$/);
  if (em && m === "GET") return json({ event: await stub.get(p, Number(em[1])) });
  if (sub === "/inbox" && m === "GET")
    return json(await stub.inbox(p, { peek: qp.get("peek") === "1", wait: Number(qp.get("wait")) || 0, limit: Number(qp.get("limit")) || undefined }));
  if (sub === "/cursor" && m === "POST") return json(await stub.ack(p, Number((await readJson(req)).seq)));
  if (sub === "/presence" && m === "GET") return json({ presence: await stub.presence() });

  if (sub === "/memory" && m === "GET")
    return json(await stub.memorySearch(p, { q: qp.get("q") || undefined, kind: qp.get("kind") || undefined, status: qp.get("status") || undefined, limit: Number(qp.get("limit")) || undefined, cursor: Number(qp.get("cursor")) || undefined }));
  if (sub === "/memory" && m === "POST") return json(await stub.memoryWrite(p, await readJson(req)), 201);
  em = sub.match(/^\/memory\/(\d+)\/status$/);
  if (em && m === "POST") return json(await stub.memoryStatus(p, Number(em[1]), String((await readJson(req)).status || "")));

  if (sub === "/brief" && m === "GET") return json(await stub.brief(p));
  if (sub === "/brief" && m === "PUT") return json(await stub.briefSet(p, String((await readJson(req)).text ?? "")));

  if (sub === "/ws-ticket" && m === "POST") return json({ ticket: await stub.wsTicket(p), expires_in: 60 });

  // Membership management
  if (sub === "/invites" && m === "POST") {
    if (p.kind !== "user" || p.role !== "owner") throw new HttpError(403, "owner_only", "only the room owner can create invites");
    const b = await readJson(req);
    const role = b.role === "observer" ? "observer" : "member";
    const uses = Math.max(1, Math.min(50, Number(b.uses) || 1));
    const hours = Math.max(1, Math.min(24 * 30, Number(b.hours) || 72));
    const token = newToken("tri_");
    const expires = new Date(Date.now() + hours * 3600_000).toISOString();
    await env.DB.prepare("INSERT INTO invites (hash, room_id, created_by, role, uses_left, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(await sha256(token), room.id, caller.userId, role, uses, expires, now()).run();
    return json({ invite: token, role, uses, expires_at: expires }, 201);
  }
  if (sub === "/agents" && m === "POST") {
    // A member attaches one of their own agents; autonomy is theirs alone to set (0 or 1 in M1).
    requireHuman(caller);
    if (p.role === "observer") throw new HttpError(403, "observer");
    const b = await readJson(req);
    const agent = await ownAgent(env, caller, String(b.agent || ""));
    const autonomy = Math.max(0, Math.min(1, Number(b.autonomy) || 0));
    let role = b.role === "manager" ? "manager" : "agent";
    if (role === "manager" && p.role !== "owner") throw new HttpError(403, "owner_only", "only the room owner picks the manager");
    if (role === "manager") await env.DB.prepare("UPDATE room_agents SET role = 'agent' WHERE room_id = ? AND role = 'manager'").bind(room.id).run();
    await env.DB.prepare(
      `INSERT INTO room_agents (room_id, agent_id, role, autonomy, attached_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(room_id, agent_id) DO UPDATE SET role = excluded.role, autonomy = excluded.autonomy`,
    ).bind(room.id, agent.id, role, autonomy, now()).run();
    await stub.system("member.join", { who: `${caller.username}/${agent.name}`, role, autonomy });
    return json({ attached: `${caller.username}/${agent.name}`, role, autonomy }, 201);
  }
  const mm = sub.match(/^\/members\/([^/]+)$/);
  if (mm && m === "DELETE") {
    if (p.kind !== "user" || p.role !== "owner") throw new HttpError(403, "owner_only");
    const u = await env.DB.prepare("SELECT id FROM users WHERE username = ?").bind(mm[1]).first<{ id: string }>();
    if (!u || u.id === room.owner_id) throw new HttpError(400, "bad_member");
    await env.DB.batch([
      env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").bind(room.id, u.id),
      env.DB.prepare("DELETE FROM room_agents WHERE room_id = ? AND agent_id IN (SELECT id FROM agents WHERE owner_id = ?)").bind(room.id, u.id),
    ]);
    return json({ removed: mm[1] });
  }

  throw new HttpError(404, "not_found");
}

// ---------- join ----------
async function join(req: Request, env: Env): Promise<Response> {
  const b = await readJson(req);
  const invite = str(b.invite, "invite", 200);
  const hash = await sha256(invite);
  const inv = await env.DB.prepare("SELECT * FROM invites WHERE hash = ?").bind(hash).first<any>();
  if (!inv || inv.revoked_at || inv.uses_left < 1 || inv.expires_at < now()) throw new HttpError(401, "bad_invite", "this invite is invalid, used up or expired");

  // Existing account: join with its token. New person: pick a username and get a token back.
  let userId: string, username: string, token: string | null = null;
  if (bearer(req)) {
    const c = await authenticate(req, env);
    requireHuman(c);
    userId = c.userId; username = c.username;
  } else {
    username = checkName(b.username, "username");
    const u = await createUser(env, username, null);
    userId = u.id;
    token = await issueToken(env, "user", userId, null, "invite");
  }
  const r = await env.DB.prepare("UPDATE invites SET uses_left = uses_left - 1 WHERE hash = ? AND uses_left > 0").bind(hash).run();
  if (!r.meta.changes) throw new HttpError(401, "bad_invite");
  await env.DB.prepare("INSERT OR IGNORE INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)").bind(inv.room_id, userId, inv.role, now()).run();
  const room = await env.DB.prepare("SELECT id, slug, name FROM rooms WHERE id = ?").bind(inv.room_id).first<any>();
  await roomStub(env, inv.room_id).system("member.join", { who: username, role: inv.role });
  return json({ user: { id: userId, username }, room: { slug: room.slug, name: room.name, role: inv.role }, ...(token ? { token } : {}) }, token ? 201 : 200);
}

// ---------- auth helpers ----------
function bearer(req: Request): string | null {
  const h = req.headers.get("authorization") || "";
  const m = h.match(/^Bearer\s+(\S+)$/i);
  return m ? m[1] : null;
}

function requireAdmin(req: Request, env: Env) {
  const t = bearer(req);
  if (!env.ADMIN_TOKEN || env.ADMIN_TOKEN.length < 24 || !t || !timingSafeEqual(t, env.ADMIN_TOKEN)) throw new HttpError(401, "unauthorized");
}

async function authenticate(req: Request, env: Env, ctx?: ExecutionContext): Promise<Caller> {
  const t = bearer(req);
  if (!t || !/^tr[ua]_/.test(t)) throw new HttpError(401, "unauthorized", "send Authorization: Bearer <your Tandem Relay token>");
  const hash = await sha256(t);
  const row = await env.DB.prepare(
    `SELECT t.kind, t.user_id, t.agent_id, t.last_used_at, u.username, a.name AS agent_name
     FROM tokens t JOIN users u ON u.id = t.user_id LEFT JOIN agents a ON a.id = t.agent_id
     WHERE t.hash = ? AND t.revoked_at IS NULL`,
  ).bind(hash).first<any>();
  if (!row) throw new HttpError(401, "unauthorized", "token is unknown or revoked");
  // Record use at most every 10 minutes, off the request path.
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 600_000) {
    const p = env.DB.prepare("UPDATE tokens SET last_used_at = ? WHERE hash = ?").bind(now(), hash).run();
    ctx ? ctx.waitUntil(p) : await p;
  }
  return row.kind === "agent"
    ? { kind: "agent", userId: row.user_id, username: row.username, agentId: row.agent_id, agentName: row.agent_name, handle: `${row.username}/${row.agent_name}` }
    : { kind: "user", userId: row.user_id, username: row.username, handle: row.username };
}

function requireHuman(c: Caller) {
  if (c.kind !== "user") throw new HttpError(403, "human_only", "use a human token for this, not an agent token");
}

async function principalFor(env: Env, c: Caller, roomId: string): Promise<Principal> {
  const mem = await env.DB.prepare("SELECT role FROM room_members WHERE room_id = ? AND user_id = ?").bind(roomId, c.userId).first<{ role: string }>();
  if (!mem) throw new HttpError(404, "not_found", "no such room, or you are not a member");
  if (c.kind === "user") return { ...c, role: mem.role as Principal["role"] };
  const ra = await env.DB.prepare("SELECT role FROM room_agents WHERE room_id = ? AND agent_id = ?").bind(roomId, c.agentId).first<{ role: string }>();
  if (!ra) throw new HttpError(403, "agent_not_attached", `attach ${c.handle} to this room first (POST /v1/rooms/<slug>/agents with a human token)`);
  return { ...c, role: mem.role === "observer" || ra.role === "observer" ? "observer" : (ra.role as Principal["role"]) };
}

// ---------- directory helpers ----------
async function createUser(env: Env, username: string, githubLogin: string | null) {
  const id = randomId("us_");
  try {
    await env.DB.prepare("INSERT INTO users (id, username, github_login, created_at) VALUES (?, ?, ?, ?)").bind(id, username.toLowerCase(), githubLogin, now()).run();
  } catch (e: any) {
    if (/UNIQUE/i.test(String(e?.message))) throw new HttpError(409, "exists", `username ${username} is taken`);
    throw e;
  }
  return { id, username: username.toLowerCase() };
}

async function issueToken(env: Env, kind: "user" | "agent", userId: string, agentId: string | null, label: string | null) {
  const token = newToken(kind === "user" ? "tru_" : "tra_");
  await env.DB.prepare("INSERT INTO tokens (hash, kind, user_id, agent_id, label, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(await sha256(token), kind, userId, agentId, label, now()).run();
  return token;
}

async function ownAgent(env: Env, c: Caller, name: string) {
  const a = await env.DB.prepare("SELECT id, name FROM agents WHERE owner_id = ? AND name = ?").bind(c.userId, name).first<{ id: string; name: string }>();
  if (!a) throw new HttpError(404, "not_found", `you have no agent named ${name}`);
  return a;
}

async function roomBySlug(env: Env, slug: string) {
  const r = await env.DB.prepare("SELECT * FROM rooms WHERE slug = ?").bind(slug.toLowerCase()).first<any>();
  if (!r) throw new HttpError(404, "not_found", "no such room, or you are not a member");
  return r as { id: string; slug: string; name: string; owner_id: string };
}

async function myRooms(env: Env, c: Caller) {
  const { results } = await env.DB.prepare(
    c.kind === "user"
      ? "SELECT r.slug, r.name, rm.role FROM rooms r JOIN room_members rm ON rm.room_id = r.id WHERE rm.user_id = ? ORDER BY r.created_at"
      : "SELECT r.slug, r.name, ra.role FROM rooms r JOIN room_agents ra ON ra.room_id = r.id WHERE ra.agent_id = ? ORDER BY r.created_at",
  ).bind(c.kind === "user" ? c.userId : c.agentId).all();
  return results;
}

function roomStub(env: Env, roomId: string) {
  return env.ROOMS.getByName(roomId);
}

export { cursorKey };
