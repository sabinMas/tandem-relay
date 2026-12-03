// One Durable Object per room: the room's append-only event log, read cursors, memory records,
// brief, presence and live WebSocket push. The Worker authenticates every caller and passes a
// Principal in; nothing here trusts identity from the client.

import { DurableObject } from "cloudflare:workers";
import { HttpError, json, now, randomId, sha256 } from "./util";
import { refuseSecrets } from "./memory/safety";
import { migrateMemory, memorySearch, memoryStatus, memoryWrite } from "./memory/records";
import { briefGet, briefSet } from "./memory/brief";
import type { MemoryCtx } from "./memory/types";

export { MEMORY_KINDS, ftsQuery } from "./memory/records";
export { packetTitle } from "./memory/brief";

export interface Principal {
  kind: "user" | "agent";
  userId: string;
  username: string;
  agentId?: string;
  agentName?: string;
  handle: string; // "mason" or "mason/max-1"
  role: "owner" | "member" | "observer" | "manager" | "agent";
}

export const EVENT_TYPES = [
  "chat", "steer", "packet", "nudge", "checkpoint", "control",
  "task.create", "task.claim", "task.progress", "task.blocked", "task.done", "review.request",
  "memory.write", "memory.supersede", "memory.status", "brief.update", "member.join", "member.leave", "member.role", "room.update",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

// Types only the server writes (through the memory and brief endpoints, or joins).
const SERVER_ONLY = new Set(["memory.write", "memory.supersede", "memory.status", "brief.update", "member.join", "member.leave", "member.role", "room.update"]);
const HUMAN_ONLY = new Set(["steer", "control"]);
const MANAGER_OR_HUMAN = new Set(["task.create"]);

export const LIMITS = {
  bodyBytes: 32 * 1024,
  maxDepth: 4,
  agentEventsPerWindow: 30,
  windowMs: 10 * 60 * 1000,
  breakerRun: 30,
  waitSeconds: 25,
  pageSize: 200,
};

export interface RoomEvent {
  seq: number;
  type: string;
  author: string;
  author_kind: "user" | "agent" | "system";
  causation: number | null;
  depth: number;
  to: string | null;
  body: any;
  at: string;
}

type Waiter = { resolve: () => void };

export class Room extends DurableObject<Env> {
  private sql: SqlStorage;
  private waiters = new Set<Waiter>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  private migrate() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL,
        author TEXT NOT NULL,
        author_kind TEXT NOT NULL,
        author_user TEXT,
        author_agent TEXT,
        causation INTEGER,
        depth INTEGER NOT NULL DEFAULT 0,
        recipient TEXT,
        body TEXT NOT NULL,
        body_hash TEXT NOT NULL,
        at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_agent_at ON events(author_agent, at);
      CREATE TABLE IF NOT EXISTS cursors (principal TEXT PRIMARY KEY, seq INTEGER NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS presence (principal TEXT PRIMARY KEY, kind TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS ws_tickets (hash TEXT PRIMARY KEY, principal TEXT NOT NULL, expires INTEGER NOT NULL);
    `);
    migrateMemory(this.sql);
  }

  // ---------- meta ----------
  private getMeta<T>(key: string): T | null {
    const r = this.sql.exec<{ value: string }>("SELECT value FROM meta WHERE key = ?", key).toArray()[0];
    return r ? JSON.parse(r.value) : null;
  }
  private setMeta(key: string, v: unknown) {
    this.sql.exec("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, JSON.stringify(v));
  }

  async init(room: { id: string; slug: string; name: string }) {
    if (!this.getMeta("room")) this.setMeta("room", room);
  }

  // ---------- events ----------
  private row(r: any): RoomEvent {
    return {
      seq: r.seq, type: r.type, author: r.author, author_kind: r.author_kind,
      causation: r.causation ?? null, depth: r.depth, to: r.recipient ?? null, body: JSON.parse(r.body), at: r.at,
    };
  }

  private lastSeq(): number {
    return this.sql.exec<{ s: number | null }>("SELECT MAX(seq) AS s FROM events").one().s || 0;
  }

  // Appends without permission checks. Callers check first.
  private async append(p: Principal | null, type: string, body: unknown, opts: { causation?: number | null; depth?: number; to?: string | null } = {}): Promise<RoomEvent> {
    const text = JSON.stringify(body ?? {});
    const hash = await sha256(text);
    const at = now();
    const r = this.sql.exec(
      `INSERT INTO events (type, author, author_kind, author_user, author_agent, causation, depth, recipient, body, body_hash, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      type, p ? p.handle : "system", p ? p.kind : "system", p?.userId ?? null, p?.agentId ?? null,
      opts.causation ?? null, opts.depth ?? 0, opts.to ?? null, text, hash, at,
    ).one();
    const ev = this.row(r);
    this.broadcast(ev);
    for (const w of this.waiters) w.resolve();
    this.waiters.clear();
    return ev;
  }

  // Posts an event from a client after checking the room's rules.
  async post(p: Principal, input: { type?: string; body?: unknown; causation?: number; to?: string }): Promise<RoomEvent> {
    const type = String(input.type || "");
    if (!(EVENT_TYPES as readonly string[]).includes(type)) throw new HttpError(400, "bad_type", `unknown event type "${type}"`);
    if (SERVER_ONLY.has(type)) throw new HttpError(400, "server_only", `${type} events are written through their own endpoints`);
    if (p.role === "observer") throw new HttpError(403, "observer", "observers are read-only");
    if (HUMAN_ONLY.has(type) && p.kind !== "user") throw new HttpError(403, "human_only", `${type} can only come from a human`);
    if (MANAGER_OR_HUMAN.has(type) && p.kind === "agent" && p.role !== "manager") throw new HttpError(403, "manager_only", "only the room manager or a human can create tasks");
    const body = input.body ?? {};
    if (typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "bad_body", "body must be a JSON object");
    if (byteLength(JSON.stringify(body)) > LIMITS.bodyBytes) throw new HttpError(413, "too_large");
    validateBody(type, body as any);
    // Same server-side refusal as memory and the brief: a secret pasted into chat, a packet or a
    // task is never written to the log. Checked before limits, so a refusal costs nothing.
    refuseSecrets(body);
    this.touch(p);
    const { causation, depth } = this.checkAgentLimits(p, input.causation, await sha256(JSON.stringify(body)));
    return this.append(p, type, body, { causation, depth, to: input.to ? String(input.to).slice(0, 80) : null });
  }

  // Agent-to-agent hops since a human last spoke: each change of author among agent events counts
  // one, and so does this agent's own next event if it is not the latest agent author.
  private hopsSinceHuman(p: Principal): number {
    const human = this.sql.exec<{ s: number | null }>("SELECT MAX(seq) AS s FROM events WHERE author_kind = 'user'").one().s || 0;
    const rows = this.sql.exec<{ author: string }>(
      "SELECT author FROM events WHERE seq > ? AND author_kind = 'agent' ORDER BY seq DESC LIMIT 100", human,
    ).toArray().reverse();
    let hops = 0;
    let prev: string | null = null;
    for (const r of [...rows, { author: p.handle }]) {
      if (r.author !== prev) hops++;
      prev = r.author;
    }
    return Math.max(1, hops);
  }

  // Depth limit, rate limit, circuit breaker and duplicate guard. Humans are never limited here.
  private checkAgentLimits(p: Principal, causation: number | undefined, hash: string): { causation: number | null; depth: number } {
    let parent: any = null;
    if (causation) {
      parent = this.sql.exec("SELECT seq, depth, author_kind FROM events WHERE seq = ?", causation).toArray()[0];
      if (!parent) throw new HttpError(400, "bad_causation", "causation event not found");
    }
    if (p.kind === "user") return { causation: parent?.seq ?? null, depth: 0 };
    // Depth is the larger of the causation chain and the agent-to-agent hops since the last human
    // event, so leaving `causation` out (or pointing it at a human event) does not reset the count.
    const depth = Math.max(parent ? parent.depth + 1 : 1, this.hopsSinceHuman(p));
    if (depth > LIMITS.maxDepth) throw new HttpError(409, "depth_limit", `more than ${LIMITS.maxDepth} agent hops since a human spoke; wait for a human`);
    const since = new Date(Date.now() - LIMITS.windowMs).toISOString();
    const n = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM events WHERE author_agent = ? AND at > ?", p.agentId!, since).one().n;
    if (n >= LIMITS.agentEventsPerWindow) throw new HttpError(429, "rate_limited", `at most ${LIMITS.agentEventsPerWindow} events per agent per 10 minutes`);
    const recent = this.sql.exec<{ author_kind: string }>("SELECT author_kind FROM events ORDER BY seq DESC LIMIT ?", LIMITS.breakerRun).toArray();
    if (recent.length >= LIMITS.breakerRun && recent.every((r) => r.author_kind !== "user"))
      throw new HttpError(429, "circuit_breaker", `${LIMITS.breakerRun} agent events in a row with no human; a human must post before agents continue`);
    const last = this.sql.exec<{ body_hash: string }>("SELECT body_hash FROM events WHERE author_agent = ? ORDER BY seq DESC LIMIT 1", p.agentId!).toArray()[0];
    if (last && last.body_hash === hash) throw new HttpError(409, "duplicate", "same content as your previous event");
    return { causation: parent?.seq ?? null, depth };
  }

  // Events after `cursor`. With wait > 0 and nothing new, holds the request open until an event arrives.
  async list(p: Principal, q: { cursor?: number; wait?: number; limit?: number; types?: string[] }) {
    this.touch(p);
    const cursor = Math.max(0, Number(q.cursor) || 0);
    const limit = Math.max(1, Math.min(LIMITS.pageSize, Number(q.limit) || LIMITS.pageSize));
    const wait = Math.max(0, Math.min(LIMITS.waitSeconds, Number(q.wait) || 0));
    if (wait && this.lastSeq() <= cursor) await this.waitForEvent(wait * 1000);
    let rows = this.sql.exec("SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?", cursor, limit).toArray().map((r) => this.row(r));
    if (q.types?.length) rows = rows.filter((e) => q.types!.includes(e.type));
    return { events: rows, last_seq: this.lastSeq() };
  }

  // The latest `limit` events (for a fresh web view).
  async recent(p: Principal, limit = 100) {
    this.touch(p);
    const n = Math.max(1, Math.min(LIMITS.pageSize, limit));
    const rows = this.sql.exec("SELECT * FROM events ORDER BY seq DESC LIMIT ?", n).toArray().map((r) => this.row(r)).reverse();
    return { events: rows, last_seq: this.lastSeq() };
  }

  async get(p: Principal, seq: number): Promise<RoomEvent> {
    const r = this.sql.exec("SELECT * FROM events WHERE seq = ?", seq).toArray()[0];
    if (!r) throw new HttpError(404, "not_found");
    return this.row(r);
  }

  private waitForEvent(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const w: Waiter = { resolve: () => { clearTimeout(t); resolve(); } };
      const t = setTimeout(() => { this.waiters.delete(w); resolve(); }, ms);
      this.waiters.add(w);
    });
  }

  // Unread events for this principal (not its own), advancing its cursor unless peek.
  async inbox(p: Principal, q: { peek?: boolean; wait?: number; limit?: number }) {
    const key = cursorKey(p);
    const cur = this.sql.exec<{ seq: number }>("SELECT seq FROM cursors WHERE principal = ?", key).toArray()[0]?.seq ?? 0;
    const { events, last_seq } = await this.list(p, { cursor: cur, wait: q.wait, limit: q.limit });
    const upto = events.length ? events[events.length - 1].seq : cur;
    if (!q.peek && upto > cur) this.setCursor(p, upto);
    return { events: events.filter((e) => e.author !== p.handle), cursor: q.peek ? cur : upto, last_seq };
  }

  async ack(p: Principal, seq: number) {
    const s = Math.max(0, Math.min(Number(seq) || 0, this.lastSeq()));
    this.setCursor(p, s);
    return { cursor: s };
  }

  private setCursor(p: Principal, seq: number) {
    this.sql.exec(
      "INSERT INTO cursors(principal, seq, at) VALUES (?, ?, ?) ON CONFLICT(principal) DO UPDATE SET seq = MAX(cursors.seq, excluded.seq), at = excluded.at",
      cursorKey(p), seq, now(),
    );
  }

  // ---------- presence ----------
  private touch(p: Principal) {
    const key = cursorKey(p);
    const row = this.sql.exec<{ at: string }>("SELECT at FROM presence WHERE principal = ?", key).toArray()[0];
    if (row && Date.now() - Date.parse(row.at) < 30_000) return;
    this.sql.exec("INSERT INTO presence(principal, kind, at) VALUES (?, ?, ?) ON CONFLICT(principal) DO UPDATE SET at = excluded.at", key, p.kind, now());
  }

  async presence() {
    const live = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as { principal?: string } | null;
      if (a?.principal) live.add(a.principal);
    }
    return this.sql.exec<{ principal: string; kind: string; at: string }>("SELECT * FROM presence ORDER BY at DESC").toArray().map((r) => ({
      who: r.principal, kind: r.kind, at: r.at, connected: live.has(r.principal),
      active: Date.now() - Date.parse(r.at) < (r.kind === "agent" ? 10 : 2) * 60_000,
    }));
  }

  // ---------- memory and brief (worker/src/memory) ----------
  private memoryCtx(): MemoryCtx {
    return {
      sql: this.sql,
      hooks: {
        append: (p, type, body, opts) => this.append(p, type, body, opts),
        checkLimits: (p, causation, hash) => this.checkAgentLimits(p, causation, hash),
        touch: (p) => this.touch(p),
      },
    };
  }
  private briefStore() {
    return { getMeta: <T>(k: string) => this.getMeta<T>(k), setMeta: (k: string, v: unknown) => this.setMeta(k, v), lastSeq: () => this.lastSeq() };
  }
  async memoryWrite(p: Principal, input: any) { return memoryWrite(this.memoryCtx(), p, input); }
  async memoryStatus(p: Principal, id: number, status: string) { return memoryStatus(this.memoryCtx(), p, id, status); }
  async memorySearch(p: Principal, q: { q?: string; kind?: string; status?: string; limit?: number; cursor?: number }) { return memorySearch(this.memoryCtx(), p, q); }
  async briefSet(p: Principal, text: string) { return briefSet(this.memoryCtx(), this.briefStore(), p, text); }
  async brief(p: Principal) { return briefGet(this.memoryCtx(), this.briefStore(), p); }

  // ---------- WebSockets (hibernation API) ----------
  async wsTicket(p: Principal, tokenHash: string): Promise<string> {
    const ticket = randomId("trw_") + randomId();
    this.sql.exec("DELETE FROM ws_tickets WHERE expires < ?", Date.now());
    this.sql.exec("INSERT INTO ws_tickets(hash, principal, expires) VALUES (?, ?, ?)", await sha256(ticket), JSON.stringify({ ...p, tokenHash }), Date.now() + 60_000);
    return ticket;
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (req.headers.get("upgrade")?.toLowerCase() !== "websocket") return json({ error: "expected_websocket" }, 426);
    const ticket = url.searchParams.get("ticket") || "";
    const hash = await sha256(ticket);
    const row = this.sql.exec<{ principal: string; expires: number }>("SELECT principal, expires FROM ws_tickets WHERE hash = ?", hash).toArray()[0];
    this.sql.exec("DELETE FROM ws_tickets WHERE hash = ?", hash);
    if (!row || row.expires < Date.now()) return json({ error: "bad_ticket" }, 401);
    const { tokenHash, ...p } = JSON.parse(row.principal) as Principal & { tokenHash?: string };
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [cursorKey(p), ...(tokenHash ? [`tok:${tokenHash}`] : [])]);
    server.serializeAttachment({ principal: cursorKey(p), handle: p.handle });
    this.touch(p);
    const since = Number(url.searchParams.get("cursor")) || 0;
    if (since) {
      for (const r of this.sql.exec("SELECT * FROM events WHERE seq > ? ORDER BY seq LIMIT ?", since, LIMITS.pageSize).toArray())
        server.send(JSON.stringify({ type: "event", event: this.row(r) }));
    }
    server.send(JSON.stringify({ type: "hello", handle: p.handle, last_seq: this.lastSeq() }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    // Clients only send pings; everything else goes through HTTP so it is authenticated per request.
    if (message === "ping") ws.send("pong");
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string) {
    try { ws.close(code, reason); } catch { /* already closed */ }
  }

  private broadcast(ev: RoomEvent) {
    const msg = JSON.stringify({ type: "event", event: ev });
    for (const ws of this.ctx.getWebSockets()) {
      try { ws.send(msg); } catch { /* closing */ }
    }
  }

  // ---------- system events ----------
  async system(type: "member.join" | "member.leave" | "member.role" | "room.update", body: unknown, to?: string | null) {
    return this.append(null, type, body, { to: to ?? null });
  }

  // A server-authored nudge (for example to tell an inviter that someone joined).
  async systemNudge(to: string, note: string) {
    return this.append(null, "nudge", { note }, { to });
  }

  // Closes live sockets whose tag matches (a principal key like "user:us_1" or a token tag "tok:<hash>").
  // Identity is only checked when a socket opens, so removal and revocation have to cut them off here.
  async closeSockets(tags: string[], reason = "access revoked") {
    let n = 0;
    for (const tag of tags) {
      for (const ws of this.ctx.getWebSockets(tag)) {
        try { ws.close(4001, reason); } catch { /* already closed */ }
        n++;
      }
    }
    return n;
  }

  // Import from the old GitHub-backed relay: keeps the original author and time, marked imported.
  async importEvents(items: { type: string; author: string; author_kind: "user" | "agent"; body: any; at: string }[]) {
    let n = 0;
    for (const it of items) {
      const text = JSON.stringify({ ...it.body, imported: true });
      this.sql.exec(
        "INSERT INTO events (type, author, author_kind, depth, body, body_hash, at) VALUES (?, ?, ?, 0, ?, ?, ?)",
        it.type, it.author, it.author_kind, text, await sha256(text), it.at,
      );
      n++;
    }
    return { imported: n, last_seq: this.lastSeq() };
  }
}

const byteLength = (t: string) => new TextEncoder().encode(t).length;

export function cursorKey(p: Principal) {
  return p.kind === "agent" ? `agent:${p.agentId}` : `user:${p.userId}`;
}

// Light per-type validation; bodies are otherwise free-form JSON objects.
function validateBody(type: string, b: any) {
  const need = (k: string) => { if (typeof b[k] !== "string" || !b[k].trim()) throw new HttpError(400, "bad_body", `${type} needs a "${k}" string`); };
  if (type === "chat" || type === "steer") need("text");
  if (type === "packet") { need("title"); if (b.refs !== undefined && typeof b.refs !== "object") throw new HttpError(400, "bad_body", "packet refs must be an object"); }
  if (type === "task.create") need("title");
  if (type === "checkpoint" && b.files !== undefined && !Array.isArray(b.files)) throw new HttpError(400, "bad_body", "checkpoint files must be an array");
}
