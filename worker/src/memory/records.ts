// Typed memory records: write, supersede, status changes and full-text search.
// Tables live in the room's Durable Object SQLite; see migrateMemory.

import type { Principal } from "../room";
import { HttpError, now, sha256 } from "../util";
import { refuseSecrets } from "./safety";
import type { MemoryCtx } from "./types";

export const MEMORY_KINDS = ["decision", "fact", "task", "question", "constraint", "artifact"] as const;
export const MEMORY_LIMITS = { title: 160, body: 600, evidence: 10, evidenceChars: 300, searchMax: 100, searchDefault: 20 };

export function migrateMemory(sql: SqlStorage) {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS memory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      supersedes INTEGER,
      evidence TEXT NOT NULL DEFAULT '[]',
      confidence TEXT,
      scope TEXT NOT NULL DEFAULT 'room',
      owner_user TEXT,
      author TEXT NOT NULL,
      event_seq INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(title, body, content='memory', content_rowid='id');
    CREATE TRIGGER IF NOT EXISTS memory_ai AFTER INSERT ON memory BEGIN
      INSERT INTO memory_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
    END;
    CREATE TRIGGER IF NOT EXISTS memory_au AFTER UPDATE OF title, body ON memory BEGIN
      INSERT INTO memory_fts(memory_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
      INSERT INTO memory_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
    END;
  `);
}

export async function memoryWrite({ sql, hooks }: MemoryCtx, p: Principal, input: any) {
  if (p.role === "observer") throw new HttpError(403, "observer", "observers are read-only");
  const kind = String(input.kind || "");
  if (!(MEMORY_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, "bad_kind", `kind must be one of ${MEMORY_KINDS.join(", ")}`);
  const title = String(input.title || "").trim().slice(0, MEMORY_LIMITS.title);
  if (!title) throw new HttpError(400, "missing", "title is required");
  const body = String(input.body || "").trim();
  if (body.length > MEMORY_LIMITS.body) throw new HttpError(400, "too_long", `body is limited to ${MEMORY_LIMITS.body} characters; link evidence instead`);
  const evidence = Array.isArray(input.evidence)
    ? input.evidence.slice(0, MEMORY_LIMITS.evidence).map((x: unknown) => String(x).slice(0, MEMORY_LIMITS.evidenceChars))
    : [];
  refuseSecrets(title, body, evidence);
  const confidence = ["low", "medium", "high"].includes(input.confidence) ? input.confidence : null;
  const scope = input.scope === "private" ? "private" : "room";
  let supersedes: number | null = null;
  if (input.supersedes) {
    const old = visibleRecord(sql, p, Number(input.supersedes));
    if (!old) throw new HttpError(404, "not_found", "record to supersede not found");
    if (!canEditRecord(p, old)) throw new HttpError(403, "not_yours", "only the author, a human member or the room manager can supersede a record; write a new record without `supersedes` instead");
    supersedes = old.id;
  }
  hooks.touch(p);
  const { causation, depth } = hooks.checkLimits(p, undefined, await sha256(`memory:${kind}:${title}:${body}`));
  const at = now();
  const rec = sql.exec(
    `INSERT INTO memory (kind, title, body, supersedes, evidence, confidence, scope, owner_user, author, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    kind, title, body, supersedes, JSON.stringify(evidence), confidence, scope, scope === "private" ? p.userId : null, p.handle, at, at,
  ).one();
  if (supersedes) sql.exec("UPDATE memory SET status = 'superseded', updated_at = ? WHERE id = ?", at, supersedes);
  // Private records never enter the shared log.
  let ev = null;
  if (scope === "room") {
    ev = await hooks.append(p, supersedes ? "memory.supersede" : "memory.write", { id: rec.id, kind, title, body, supersedes, evidence, confidence }, { causation, depth });
    sql.exec("UPDATE memory SET event_seq = ? WHERE id = ?", ev.seq, rec.id);
  }
  return { record: recordOut({ ...rec, event_seq: ev?.seq ?? null }, p), event: ev };
}

export async function memoryStatus({ sql, hooks }: MemoryCtx, p: Principal, id: number, status: string) {
  if (p.role === "observer") throw new HttpError(403, "observer", "observers are read-only");
  if (!["active", "resolved", "superseded"].includes(status)) throw new HttpError(400, "bad_status");
  const rec = visibleRecord(sql, p, id);
  if (!rec) throw new HttpError(404, "not_found");
  if (!canEditRecord(p, rec)) throw new HttpError(403, "not_yours", "only the author, a human member or the room manager can change a record's status");
  // Agents are subject to the same depth, rate, breaker and duplicate guards as any other event.
  const { causation, depth } = hooks.checkLimits(p, undefined, await sha256(`memory.status:${id}:${status}`));
  sql.exec("UPDATE memory SET status = ?, updated_at = ? WHERE id = ?", status, now(), id);
  if (rec.scope === "room") await hooks.append(p, "memory.status", { id, status, title: rec.title }, { causation, depth });
  return { record: recordOut({ ...rec, status }, p) };
}

export function visibleRecord(sql: SqlStorage, p: Principal, id: number): any {
  return sql.exec("SELECT * FROM memory WHERE id = ? AND (scope = 'room' OR owner_user = ?)", id, p.userId).toArray()[0] || null;
}

// Search. Without q, newest first and paged by `cursor` (the last id seen). With q, FTS5 rank.
export function memorySearch({ sql }: MemoryCtx, p: Principal, q: { q?: string; kind?: string; status?: string; limit?: number; cursor?: number }) {
  const limit = Math.max(1, Math.min(MEMORY_LIMITS.searchMax, Number(q.limit) || MEMORY_LIMITS.searchDefault));
  const where = ["(m.scope = 'room' OR m.owner_user = ?)"];
  const args: unknown[] = [p.userId];
  if (q.kind) { where.push("m.kind = ?"); args.push(q.kind); }
  if (q.status && q.status !== "all") { where.push("m.status = ?"); args.push(q.status); }
  else if (!q.status) where.push("m.status = 'active'");
  const terms = ftsQuery(q.q);
  let rows: any[];
  let next: number | null = null;
  if (terms) {
    rows = sql.exec(
      `SELECT m.* FROM memory_fts f JOIN memory m ON m.id = f.rowid WHERE memory_fts MATCH ? AND ${where.join(" AND ")} ORDER BY rank LIMIT ?`,
      terms, ...args, limit,
    ).toArray();
  } else {
    const cursor = Number(q.cursor) || 0;
    if (cursor > 0) { where.push("m.id < ?"); args.push(cursor); }
    rows = sql.exec(`SELECT m.* FROM memory m WHERE ${where.join(" AND ")} ORDER BY m.id DESC LIMIT ?`, ...args, limit + 1).toArray();
    if (rows.length > limit) { rows = rows.slice(0, limit); next = rows[rows.length - 1].id; }
  }
  return { records: rows.map((r) => recordOut(r, p)), next_cursor: next };
}

// Who may change a record's status: its author, any human member, or the room manager.
export function canEditRecord(p: Principal, r: { author: string }): boolean {
  if (p.role === "observer") return false;
  return p.kind === "user" || p.role === "manager" || r.author === p.handle;
}

export function recordOut(r: any, p?: Principal) {
  return {
    id: r.id, kind: r.kind, title: r.title, body: r.body, status: r.status, supersedes: r.supersedes ?? null,
    evidence: JSON.parse(r.evidence || "[]"), confidence: r.confidence ?? null, scope: r.scope, author: r.author,
    author_kind: String(r.author).includes("/") ? "agent" : "user",
    can_edit: p ? canEditRecord(p, r) : undefined,
    event_seq: r.event_seq ?? null, created_at: r.created_at, updated_at: r.updated_at,
  };
}

// Turns free text into a safe FTS5 query: each word quoted, prefix-matched, OR-ed.
export function ftsQuery(q?: string): string | null {
  const words = String(q || "").toLowerCase().match(/[\p{L}\p{N}_]+/gu) || [];
  if (!words.length) return null;
  return words.slice(0, 12).map((w) => `"${w}"*`).join(" OR ");
}
