// The room brief: a curated part (humans or the room manager) and a template part built from
// memory and recent packets without any model. Injected at session start and after compaction.

import type { Principal } from "../room";
import { HttpError } from "../util";
import { refuseSecrets } from "./safety";
import type { MemoryCtx } from "./types";

export const BRIEF_LIMITS = { chars: 8000, slack: 2000 };

export type BriefMeta = { text: string; by: string; at: string; seq: number };

export interface BriefStore {
  getMeta<T>(key: string): T | null;
  setMeta(key: string, v: unknown): void;
  lastSeq(): number;
}

export function canEditBrief(p: Principal): boolean {
  return (p.kind === "user" && p.role !== "observer") || p.role === "manager";
}

export async function briefSet(ctx: MemoryCtx, store: BriefStore, p: Principal, text: string) {
  if (!canEditBrief(p)) throw new HttpError(403, "curator_only", "only a human member or the room manager can edit the brief");
  const t = String(text || "").trim();
  if (t.length > BRIEF_LIMITS.chars) throw new HttpError(400, "too_long", `the brief is capped at ${BRIEF_LIMITS.chars} characters (about 2k tokens)`);
  refuseSecrets(t);
  const ev = await ctx.hooks.append(p, "brief.update", { length: t.length });
  store.setMeta("brief", { text: t, by: p.handle, at: ev.at, seq: ev.seq });
  return briefGet(ctx, store, p);
}

export function briefGet({ sql }: MemoryCtx, store: BriefStore, p: Principal) {
  const curated = store.getMeta<BriefMeta>("brief");
  const room = store.getMeta<{ slug: string; name: string }>("room");
  const pick = (kind: string, n: number) =>
    sql.exec<any>(
      "SELECT id, title, author FROM memory WHERE kind = ? AND status = 'active' AND (scope = 'room' OR owner_user = ?) ORDER BY updated_at DESC LIMIT ?",
      kind, p.userId, n,
    ).toArray();
  const sections: string[] = [];
  const list = (title: string, rows: any[]) => {
    if (rows.length) sections.push(`### ${title}\n` + rows.map((r) => `- [m${r.id}] ${r.title} (${r.author})`).join("\n"));
  };
  list("Active decisions", pick("decision", 12));
  list("Constraints", pick("constraint", 8));
  list("Open questions", pick("question", 8));
  list("Open tasks", pick("task", 8));
  const packets = sql.exec<any>("SELECT seq, author, body, at FROM events WHERE type = 'packet' ORDER BY seq DESC LIMIT 5").toArray();
  if (packets.length)
    sections.push("### Recent packets\n" + packets.map((e) => `- [#${e.seq}] ${packetTitle(JSON.parse(e.body))} (${e.author}, ${e.at.slice(0, 10)})`).join("\n"));
  const template = sections.join("\n\n");
  let text = `# Room brief: ${room?.name || room?.slug || "room"}\n`;
  if (curated?.text) text += `\n${curated.text}\n\n_Curated by ${curated.by}, ${curated.at.slice(0, 16).replace("T", " ")} UTC_\n`;
  if (template) text += `\n## From room memory\n${template}\n`;
  const cap = BRIEF_LIMITS.chars + BRIEF_LIMITS.slack;
  if (text.length > cap) text = text.slice(0, cap) + "\n…(truncated; use memory_search)";
  return { text, curated: curated ?? null, template, last_seq: store.lastSeq(), can_edit: canEditBrief(p) };
}

export function packetTitle(b: any): string {
  return String(b?.title || b?.goal || "packet").split("\n")[0].slice(0, 120);
}
