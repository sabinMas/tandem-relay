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

type Caller = { kind: "user" | "agent"; userId: string; username: string; agentId?: string; agentName?: string; handle: string; tokenHash?: string };

const MAX_LIVE_AGENT_TOKENS = 10;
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
      // mode "rotate" (default): revoke every live token for this agent and issue a new one.
      // mode "add": keep the existing tokens and issue another (a second machine for the same agent).
      const b = await readJson(req);
      const mode = b.mode === undefined ? "rotate" : b.mode;
      if (mode !== "rotate" && mode !== "add") throw new HttpError(400, "bad_mode", 'mode must be "rotate" or "add"');
      const label = str(b.label, "label", 80, false) || (mode === "add" ? null : "rotated");
      const expires = expiryFrom(b.expires_in_days);
      if (mode === "rotate") await revokeAgentTokens(env, agent.id);
      else {
        const live = await env.DB.prepare("SELECT COUNT(*) AS n FROM tokens WHERE agent_id = ? AND revoked_at IS NULL").bind(agent.id).first<{ n: number }>();
        if ((live?.n ?? 0) >= MAX_LIVE_AGENT_TOKENS) throw new HttpError(409, "too_many_tokens", `an agent can have at most ${MAX_LIVE_AGENT_TOKENS} live tokens; revoke one first`);
      }
      const t = await issueTokenRow(env, "agent", caller.userId, agent.id, label, expires);
      return json({ agent: { id: agent.id, name: agent.name, handle: `${caller.username}/${agent.name}` }, token: t.token, token_id: t.id, expires_at: expires }, 201);
    }
    if (m === "DELETE") {
      return json({ revoked: await revokeAgentTokens(env, agent.id) });
    }
  }
  if (path === "/v1/tokens" && m === "POST") {
    // A human mints an extra token for themselves (e.g. a second browser or the CLI).
    requireHuman(caller);
    const b = await readJson(req);
    const expires = expiryFrom(b.expires_in_days);
    const t = await issueTokenRow(env, "user", caller.userId, null, str(b.label, "label", 80, false) || null, expires);
    return json({ token: t.token, token_id: t.id, expires_at: expires }, 201);
  }
  if (path === "/v1/tokens" && m === "GET") {
    // Every token you own, human and agent, newest first. Never the secret or its hash.
    requireHuman(caller);
    const { results } = await env.DB.prepare(
      `SELECT t.id, t.kind, t.label, t.prefix, t.created_at, t.last_used_at, t.expires_at, t.revoked_at, a.name AS agent_name
       FROM tokens t LEFT JOIN agents a ON a.id = t.agent_id WHERE t.user_id = ? ORDER BY t.created_at DESC, t.rowid DESC LIMIT 200`,
    ).bind(caller.userId).all<any>();
    return json({
      tokens: results.map((t) => ({
        id: t.id, kind: t.kind, agent: t.agent_name ? `${caller.username}/${t.agent_name}` : null, label: t.label, prefix: t.prefix,
        created_at: t.created_at, last_used_at: t.last_used_at, expires_at: t.expires_at, revoked_at: t.revoked_at,
        live: !t.revoked_at && !(t.expires_at && t.expires_at < now()),
      })),
    });
  }
  if (path === "/v1/tokens/current" && m === "DELETE") {
    const hash = await sha256(bearer(req)!);
    const r = await env.DB.prepare("UPDATE tokens SET revoked_at = ? WHERE hash = ? AND revoked_at IS NULL").bind(now(), hash).run();
    const { results } = await env.DB.prepare(
      caller.kind === "user" ? "SELECT room_id FROM room_members WHERE user_id = ?" : "SELECT room_id FROM room_agents WHERE agent_id = ?",
    ).bind(caller.kind === "user" ? caller.userId : caller.agentId).all<{ room_id: string }>();
    await cutTokenSockets(env, results.map((x) => x.room_id), [hash]);
    return json({ revoked: r.meta.changes });
  }

  const tm = path.match(/^\/v1\/tokens\/(tok_[A-Za-z0-9_-]{1,40})$/);
  if (tm && (m === "DELETE" || m === "PATCH")) {
    requireHuman(caller);
    const t = await env.DB.prepare("SELECT hash, kind, agent_id, revoked_at FROM tokens WHERE id = ? AND user_id = ?").bind(tm[1], caller.userId).first<any>();
    if (!t) throw new HttpError(404, "not_found", "you have no token with that id");
    if (m === "PATCH") {
      const b = await readJson(req);
      await env.DB.prepare("UPDATE tokens SET label = ? WHERE id = ?").bind(str(b.label, "label", 80, false) || null, tm[1]).run();
      return json({ id: tm[1], label: str(b.label, "label", 80, false) || null });
    }
    if (!t.revoked_at) {
      await env.DB.prepare("UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(now(), tm[1]).run();
      const { results } = await env.DB.prepare(
        t.kind === "user" ? "SELECT room_id FROM room_members WHERE user_id = ?" : "SELECT room_id FROM room_agents WHERE agent_id = ?",
      ).bind(t.kind === "user" ? caller.userId : t.agent_id).all<{ room_id: string }>();
      await cutTokenSockets(env, results.map((x) => x.room_id), [t.hash]);
    }
    return json({ revoked: t.revoked_at ? 0 : 1, id: tm[1] });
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
    return json({ room: { id: room.id, slug: room.slug, name: room.name, max_autonomy: room.max_autonomy }, you: p, members, agents, presence: await stub.presence() });
  }
  if (sub === "/events" && m === "GET") {
    const types = qp.get("types")?.split(",").filter(Boolean);
    if (qp.has("recent")) return json(await stub.recent(p, Number(qp.get("recent")) || 100));
    return json(await stub.list(p, { cursor: Number(qp.get("cursor")) || 0, wait: Number(qp.get("wait")) || 0, limit: Number(qp.get("limit")) || undefined, types }));
  }
  if (sub === "/events" && m === "POST") {
    const b = await readJson(req);
    if (b.to !== undefined && b.to !== null && b.to !== "") b.to = await checkRecipient(env, room.id, b.to);
    else delete b.to;
    return json({ event: await stub.post(p, b) }, 201);
  }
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

  if (sub === "/ws-ticket" && m === "POST") return json({ ticket: await stub.wsTicket(p, caller.tokenHash || ""), expires_in: 60 });

  // Membership management
  if (sub === "/invites" && m === "POST") {
    if (!canManage(p)) throw new HttpError(403, "manager_only", "only the room owner or a manager can create invites");
    const b = await readJson(req);
    const role = b.role === "observer" ? "observer" : "member";
    const uses = Math.max(1, Math.min(50, Number(b.uses) || 1));
    const hours = Math.max(1, Math.min(24 * 30, Number(b.hours) || 24 * 7));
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
    const autonomy = clampAutonomy(b.autonomy, room.max_autonomy);
    let role = b.role === "manager" ? "manager" : "agent";
    if (role === "manager" && !canManage(p)) throw new HttpError(403, "manager_only", "only the room owner or a manager picks the manager agent");
    if (role === "manager") await env.DB.prepare("UPDATE room_agents SET role = 'agent' WHERE room_id = ? AND role = 'manager'").bind(room.id).run();
    await env.DB.prepare(
      `INSERT INTO room_agents (room_id, agent_id, role, autonomy, attached_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(room_id, agent_id) DO UPDATE SET role = excluded.role, autonomy = excluded.autonomy`,
    ).bind(room.id, agent.id, role, autonomy, now()).run();
    await stub.system("member.join", { who: `${caller.username}/${agent.name}`, role, autonomy });
    return json({ attached: `${caller.username}/${agent.name}`, role, autonomy }, 201);
  }
  const mm = sub.match(/^\/members\/([^/]+)$/);
  if (mm && (m === "DELETE" || m === "PATCH")) {
    requireHuman(caller);
    const target = await env.DB.prepare(
      "SELECT u.id, u.username, rm.role FROM users u JOIN room_members rm ON rm.user_id = u.id WHERE rm.room_id = ? AND u.username = ?",
    ).bind(room.id, decodeURIComponent(mm[1]).toLowerCase()).first<{ id: string; username: string; role: string }>();
    if (!target) throw new HttpError(404, "not_found", "that person is not in this room");
    if (target.id === room.owner_id) throw new HttpError(400, "bad_member", "the owner cannot be changed or removed; transfer the room first");
    if (m === "PATCH") {
      // Only the owner changes roles, so a manager cannot promote themselves or a friend.
      if (p.role !== "owner") throw new HttpError(403, "owner_only", "only the room owner changes roles");
      const b = await readJson(req);
      if (!["manager", "member", "observer"].includes(b.role)) throw new HttpError(400, "bad_role", "role must be manager, member or observer");
      if (b.role !== target.role) {
        await env.DB.prepare("UPDATE room_members SET role = ? WHERE room_id = ? AND user_id = ?").bind(b.role, room.id, target.id).run();
        await stub.system("member.role", { who: target.username, role: b.role, from: target.role, by: caller.username });
      }
      return json({ member: target.username, role: b.role });
    }
    const self = target.id === caller.userId;
    if (!self) {
      if (!canManage(p)) throw new HttpError(403, "manager_only", "only the owner or a manager can remove someone");
      if (p.role === "manager" && target.role === "manager") throw new HttpError(403, "owner_only", "only the owner removes a manager");
    }
    const { results: theirAgents } = await env.DB.prepare(
      "SELECT a.id FROM room_agents ra JOIN agents a ON a.id = ra.agent_id WHERE ra.room_id = ? AND a.owner_id = ?",
    ).bind(room.id, target.id).all<{ id: string }>();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM room_members WHERE room_id = ? AND user_id = ?").bind(room.id, target.id),
      env.DB.prepare("DELETE FROM room_agents WHERE room_id = ? AND agent_id IN (SELECT id FROM agents WHERE owner_id = ?)").bind(room.id, target.id),
    ]);
    await stub.closeSockets([`user:${target.id}`, ...theirAgents.map((a) => `agent:${a.id}`)], "removed from the room");
    await stub.system("member.leave", { who: target.username, removed_by: caller.username });
    return json({ removed: target.username });
  }

  // Detach or adjust one attached agent: /agents/<owner>/<name>
  const am = sub.match(/^\/agents\/([^/]+)\/([^/]+)$/);
  if (am && (m === "DELETE" || m === "PATCH")) {
    requireHuman(caller);
    const ownerName = decodeURIComponent(am[1]).toLowerCase();
    const agentName = decodeURIComponent(am[2]);
    const ra = await env.DB.prepare(
      `SELECT a.id, a.name, a.owner_id, u.username, r.role, r.autonomy FROM room_agents r
       JOIN agents a ON a.id = r.agent_id JOIN users u ON u.id = a.owner_id
       WHERE r.room_id = ? AND u.username = ? AND a.name = ?`,
    ).bind(room.id, ownerName, agentName).first<{ id: string; name: string; owner_id: string; username: string; role: string; autonomy: number }>();
    if (!ra) throw new HttpError(404, "not_found", "no such agent in this room");
    const handle = `${ra.username}/${ra.name}`;
    const mine = ra.owner_id === caller.userId;
    if (m === "DELETE") {
      if (!mine && !canManage(p)) throw new HttpError(403, "manager_only", "only its owner, the room owner or a manager can detach an agent");
      await env.DB.prepare("DELETE FROM room_agents WHERE room_id = ? AND agent_id = ?").bind(room.id, ra.id).run();
      await stub.closeSockets([`agent:${ra.id}`], "detached from the room");
      await stub.system("member.leave", { who: handle, kind: "agent", removed_by: caller.username });
      return json({ detached: handle });
    }
    const b = await readJson(req);
    const changes: Record<string, unknown> = {};
    if (b.autonomy !== undefined) {
      // Autonomy is the agent owner's alone to set, within the room's ceiling.
      if (!mine) throw new HttpError(403, "owner_only", "only the agent's owner sets its autonomy");
      changes.autonomy = clampAutonomy(b.autonomy, room.max_autonomy);
    }
    if (b.role !== undefined) {
      if (!["agent", "manager", "observer"].includes(b.role)) throw new HttpError(400, "bad_role", "role must be agent, manager or observer");
      if (!canManage(p)) throw new HttpError(403, "manager_only", "only the room owner or a manager changes an agent's role");
      changes.role = b.role;
    }
    if (!Object.keys(changes).length) throw new HttpError(400, "nothing_to_change", "send autonomy and/or role");
    if (changes.role === "manager") await env.DB.prepare("UPDATE room_agents SET role = 'agent' WHERE room_id = ? AND role = 'manager'").bind(room.id).run();
    await env.DB.prepare("UPDATE room_agents SET role = COALESCE(?, role), autonomy = COALESCE(?, autonomy) WHERE room_id = ? AND agent_id = ?")
      .bind((changes.role as string) ?? null, (changes.autonomy as number) ?? null, room.id, ra.id).run();
    await stub.system("member.role", { who: handle, ...changes, by: caller.username });
    return json({ agent: handle, role: changes.role ?? ra.role, autonomy: changes.autonomy ?? ra.autonomy });
  }

  // Room settings: only the owner.
  if (sub === "/" && m === "PATCH") {
    if (p.kind !== "user" || p.role !== "owner") throw new HttpError(403, "owner_only", "only the room owner changes room settings");
    const b = await readJson(req);
    const changes: Record<string, unknown> = {};
    if (b.name !== undefined) changes.name = str(b.name, "name", 80);
    if (b.max_autonomy !== undefined) {
      const n = Number(b.max_autonomy);
      if (!Number.isInteger(n) || n < 0 || n > 3) throw new HttpError(400, "bad_autonomy", "max_autonomy must be 0, 1, 2 or 3");
      changes.max_autonomy = n;
    }
    if (!Object.keys(changes).length) throw new HttpError(400, "nothing_to_change", "send name and/or max_autonomy");
    await env.DB.prepare("UPDATE rooms SET name = COALESCE(?, name), max_autonomy = COALESCE(?, max_autonomy) WHERE id = ?")
      .bind((changes.name as string) ?? null, (changes.max_autonomy as number) ?? null, room.id).run();
    // Lowering the ceiling lowers anything above it.
    if (changes.max_autonomy !== undefined) await env.DB.prepare("UPDATE room_agents SET autonomy = MIN(autonomy, ?) WHERE room_id = ?").bind(changes.max_autonomy, room.id).run();
    await stub.system("room.update", { ...changes, by: caller.username });
    return json({ room: { slug: room.slug, name: changes.name ?? room.name, max_autonomy: changes.max_autonomy ?? room.max_autonomy } });
  }

  // Hand the room to another member; the old owner becomes a manager.
  if (sub === "/transfer" && m === "POST") {
    if (p.kind !== "user" || p.role !== "owner") throw new HttpError(403, "owner_only", "only the room owner can transfer the room");
    const b = await readJson(req);
    const to = await env.DB.prepare(
      "SELECT u.id, u.username FROM users u JOIN room_members rm ON rm.user_id = u.id WHERE rm.room_id = ? AND u.username = ?",
    ).bind(room.id, str(b.to, "to", 40).toLowerCase()).first<{ id: string; username: string }>();
    if (!to || to.id === caller.userId) throw new HttpError(400, "bad_member", "pick another member of this room");
    await env.DB.batch([
      env.DB.prepare("UPDATE room_members SET role = 'owner' WHERE room_id = ? AND user_id = ?").bind(room.id, to.id),
      env.DB.prepare("UPDATE room_members SET role = 'manager' WHERE room_id = ? AND user_id = ?").bind(room.id, caller.userId),
      env.DB.prepare("UPDATE rooms SET owner_id = ? WHERE id = ?").bind(to.id, room.id),
    ]);
    await stub.system("room.update", { transfer: { from: caller.username, to: to.username }, by: caller.username });
    return json({ owner: to.username, previous_owner_role: "manager" });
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
  // Check everything that can fail cheaply first, then spend the invite use *before* creating the
  // account, so two racing joins on a one-use invite cannot both leave an account behind.
  let caller: Caller | null = null;
  let newName = "";
  if (bearer(req)) {
    caller = await authenticate(req, env);
    requireHuman(caller);
  } else {
    newName = checkName(b.username, "username");
  }
  const already = caller
    ? await env.DB.prepare("SELECT 1 AS x FROM room_members WHERE room_id = ? AND user_id = ?").bind(inv.room_id, caller.userId).first()
    : null;

  let userId: string, username: string, token: string | null = null;
  if (already && caller) {
    userId = caller.userId; username = caller.username; // already a member: no use is spent
  } else {
    const r = await env.DB.prepare("UPDATE invites SET uses_left = uses_left - 1 WHERE hash = ? AND uses_left > 0 AND revoked_at IS NULL AND expires_at >= ?").bind(hash, now()).run();
    if (!r.meta.changes) throw new HttpError(401, "bad_invite", "this invite is invalid, used up or expired");
    if (caller) {
      userId = caller.userId; username = caller.username;
    } else {
      try {
        const u = await createUser(env, newName, null);
        userId = u.id; username = u.username;
        token = await issueToken(env, "user", userId, null, "invite");
      } catch (e) {
        await env.DB.prepare("UPDATE invites SET uses_left = uses_left + 1 WHERE hash = ?").bind(hash).run(); // give the use back
        throw e;
      }
    }
    await env.DB.prepare("INSERT OR IGNORE INTO room_members (room_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)").bind(inv.room_id, userId, inv.role, now()).run();
  }
  const room = await env.DB.prepare("SELECT id, slug, name FROM rooms WHERE id = ?").bind(inv.room_id).first<any>();
  if (!already) {
    const stub = roomStub(env, inv.room_id);
    await stub.system("member.join", { who: username, role: inv.role });
    // Tell the inviter, as a nudge, as well as the join line in the feed.
    const inviter = await env.DB.prepare("SELECT username FROM users WHERE id = ?").bind(inv.created_by).first<{ username: string }>();
    if (inviter) await stub.systemNudge(inviter.username, `${username} joined ${room.name} as ${inv.role}`);
  }
  return json({ user: { id: userId, username }, room: { slug: room.slug, name: room.name, role: inv.role }, ...(token ? { token } : {}) }, token ? 201 : 200);
}

// Revokes every live token of an agent and cuts any socket opened with one of them.
async function revokeAgentTokens(env: Env, agentId: string): Promise<number> {
  const { results: live } = await env.DB.prepare("SELECT hash FROM tokens WHERE agent_id = ? AND revoked_at IS NULL").bind(agentId).all<{ hash: string }>();
  const r = await env.DB.prepare("UPDATE tokens SET revoked_at = ? WHERE agent_id = ? AND revoked_at IS NULL").bind(now(), agentId).run();
  const { results: rooms } = await env.DB.prepare("SELECT room_id FROM room_agents WHERE agent_id = ?").bind(agentId).all<{ room_id: string }>();
  await cutTokenSockets(env, rooms.map((x) => x.room_id), live.map((x) => x.hash));
  return r.meta.changes;
}

async function cutTokenSockets(env: Env, roomIds: string[], hashes: string[]) {
  if (!hashes.length) return;
  await Promise.all(roomIds.map((id) => roomStub(env, id).closeSockets(hashes.map((h) => `tok:${h}`), "token revoked")));
}

// A recipient must be "all", a member's username or an attached agent's handle in this room.
// Returns the canonical spelling so a client cannot put free text in the `to` field.
async function checkRecipient(env: Env, roomId: string, to: unknown): Promise<string> {
  if (typeof to !== "string" || to.length > 80) throw new HttpError(400, "bad_recipient", "to must be a username, an agent handle or \"all\"");
  const t = to.trim().toLowerCase();
  if (t === "all") return "all";
  const { results: members } = await env.DB.prepare(
    "SELECT u.username AS handle FROM room_members rm JOIN users u ON u.id = rm.user_id WHERE rm.room_id = ?",
  ).bind(roomId).all<{ handle: string }>();
  const { results: agents } = await env.DB.prepare(
    "SELECT u.username || '/' || a.name AS handle FROM room_agents ra JOIN agents a ON a.id = ra.agent_id JOIN users u ON u.id = a.owner_id WHERE ra.room_id = ?",
  ).bind(roomId).all<{ handle: string }>();
  const hit = [...members, ...agents].find((x) => x.handle.toLowerCase() === t);
  if (!hit) throw new HttpError(400, "bad_recipient", `${to.slice(0, 40)} is not a member or agent in this room`);
  return hit.handle;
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
    `SELECT t.kind, t.user_id, t.agent_id, t.last_used_at, t.expires_at, u.username, a.name AS agent_name
     FROM tokens t JOIN users u ON u.id = t.user_id LEFT JOIN agents a ON a.id = t.agent_id
     WHERE t.hash = ? AND t.revoked_at IS NULL`,
  ).bind(hash).first<any>();
  if (!row) throw new HttpError(401, "unauthorized", "token is unknown or revoked");
  if (row.expires_at && row.expires_at < now()) throw new HttpError(401, "token_expired", "this token has expired; ask its owner for a new one");
  // Record use at most every 10 minutes, off the request path.
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 600_000) {
    const p = env.DB.prepare("UPDATE tokens SET last_used_at = ? WHERE hash = ?").bind(now(), hash).run();
    ctx ? ctx.waitUntil(p) : await p;
  }
  return row.kind === "agent"
    ? { kind: "agent", userId: row.user_id, username: row.username, agentId: row.agent_id, agentName: row.agent_name, handle: `${row.username}/${row.agent_name}`, tokenHash: hash }
    : { kind: "user", userId: row.user_id, username: row.username, handle: row.username, tokenHash: hash };
}

// Owner or human manager: may invite, remove members and pick the manager agent.
function canManage(p: Principal): boolean {
  return p.kind === "user" && (p.role === "owner" || p.role === "manager");
}

function clampAutonomy(v: unknown, ceiling: number): number {
  const n = Math.floor(Number(v) || 0);
  return Math.max(0, Math.min(ceiling, 3, n));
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

async function issueToken(env: Env, kind: "user" | "agent", userId: string, agentId: string | null, label: string | null, expiresAt: string | null = null) {
  return (await issueTokenRow(env, kind, userId, agentId, label, expiresAt)).token;
}

async function issueTokenRow(env: Env, kind: "user" | "agent", userId: string, agentId: string | null, label: string | null, expiresAt: string | null = null) {
  const token = newToken(kind === "user" ? "tru_" : "tra_");
  const id = "tok_" + randomId().slice(0, 10);
  await env.DB.prepare("INSERT INTO tokens (hash, id, kind, user_id, agent_id, label, prefix, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(await sha256(token), id, kind, userId, agentId, label, token.slice(0, 8), now(), expiresAt).run();
  return { token, id };
}

// Optional lifetime in days (1 to 365). Returns the expiry as an ISO time, or null for no expiry.
function expiryFrom(days: unknown): string | null {
  if (days === undefined || days === null || days === "") return null;
  const n = Number(days);
  if (!Number.isFinite(n) || n < 1 || n > 365) throw new HttpError(400, "bad_expiry", "expires_in_days must be between 1 and 365");
  return new Date(Date.now() + Math.round(n * 86_400_000)).toISOString();
}

async function ownAgent(env: Env, c: Caller, name: string) {
  const a = await env.DB.prepare("SELECT id, name FROM agents WHERE owner_id = ? AND name = ?").bind(c.userId, name).first<{ id: string; name: string }>();
  if (!a) throw new HttpError(404, "not_found", `you have no agent named ${name}`);
  return a;
}

async function roomBySlug(env: Env, slug: string) {
  const r = await env.DB.prepare("SELECT * FROM rooms WHERE slug = ?").bind(slug.toLowerCase()).first<any>();
  if (!r) throw new HttpError(404, "not_found", "no such room, or you are not a member");
  return r as { id: string; slug: string; name: string; owner_id: string; max_autonomy: number };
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
