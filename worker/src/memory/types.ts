// The narrow interface the memory modules need from the Room Durable Object. Room keeps the
// event log, loop guards and identity; these modules own the memory tables, search and the brief.

import type { Principal, RoomEvent } from "../room";

export interface MemoryHooks {
  // Appends an event to the room log (and broadcasts it). No permission checks.
  append(p: Principal | null, type: string, body: unknown, opts?: { causation?: number | null; depth?: number; to?: string | null }): Promise<RoomEvent>;
  // Agent loop guards (depth, rate, breaker, duplicate). Throws if refused. Call before writing.
  checkLimits(p: Principal, causation: number | undefined, hash: string): { causation: number | null; depth: number };
  // Presence bump for the caller.
  touch(p: Principal): void;
}

export interface MemoryCtx {
  sql: SqlStorage;
  hooks: MemoryHooks;
}
