// Memory module tests (owner: Mnemos). Helpers are kept local so this folder never edits
// the Worker core's test files.
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { canEditRecord, ftsQuery } from "../../src/memory/records";
import { canEditBrief } from "../../src/memory/brief";
import type { Principal } from "../../src/room";

const ADMIN = "test-admin-token-0123456789";
let n = 0;
const uniq = (p: string) => `${p}${Date.now().toString(36)}m${++n}`;

async function call(method: string, path: string, token?: string, body?: unknown) {
  const res = await exports.default.fetch(`http://relay.test${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, data: text ? JSON.parse(text) : null };
}

async function setup() {
  const owner = (await call("POST", "/v1/admin/users", ADMIN, { username: uniq("u") })).data.token as string;
  const slug = uniq("r");
  expect((await call("POST", "/v1/rooms", owner, { slug })).status).toBe(201);
  const name = uniq("a");
  const a = await call("POST", "/v1/agents", owner, { name });
  expect((await call("POST", `/v1/rooms/${slug}/agents`, owner, { agent: name })).status).toBe(201);
  return { slug, owner, agent: a.data.token as string, agentHandle: a.data.agent.handle as string };
}

const P = (over: Partial<Principal>): Principal => ({ kind: "agent", userId: "u1", username: "u", handle: "u/a", role: "agent", ...over });

describe("memory module: pure rules", () => {
  it("builds safe FTS queries", () => {
    expect(ftsQuery("")).toBeNull();
    expect(ftsQuery('" OR * )(')).toBe('"or"*'); // operators are quoted, never parsed
    expect(ftsQuery('* ) (')).toBeNull();
    expect(ftsQuery("Durable objects")).toBe('"durable"* OR "objects"*');
  });

  it("decides who may edit records and the brief", () => {
    const rec = { author: "u/a" };
    expect(canEditRecord(P({}), rec)).toBe(true); // author
    expect(canEditRecord(P({ handle: "v/b" }), rec)).toBe(false); // other agent
    expect(canEditRecord(P({ handle: "v/b", role: "manager" }), rec)).toBe(true);
    expect(canEditRecord(P({ kind: "user", handle: "v", role: "member" }), rec)).toBe(true);
    expect(canEditRecord(P({ kind: "user", handle: "v", role: "observer" }), rec)).toBe(false);
    expect(canEditBrief(P({}))).toBe(false);
    expect(canEditBrief(P({ role: "manager" }))).toBe(true);
    expect(canEditBrief(P({ kind: "user", role: "member" }))).toBe(true);
    expect(canEditBrief(P({ kind: "user", role: "observer" }))).toBe(false);
  });
});

describe("memory module: API shapes", () => {
  it("pages records newest first and labels authors", async () => {
    const r = await setup();
    for (let i = 1; i <= 5; i++)
      expect((await call("POST", `/v1/rooms/${r.slug}/memory`, i % 2 ? r.agent : r.owner, { kind: "fact", title: `fact ${i}` })).status).toBe(201);
    const p1 = await call("GET", `/v1/rooms/${r.slug}/memory?limit=2`, r.owner);
    expect(p1.data.records.map((x: any) => x.title)).toEqual(["fact 5", "fact 4"]);
    expect(p1.data.next_cursor).toBeTypeOf("number");
    const p2 = await call("GET", `/v1/rooms/${r.slug}/memory?limit=2&cursor=${p1.data.next_cursor}`, r.owner);
    expect(p2.data.records.map((x: any) => x.title)).toEqual(["fact 3", "fact 2"]);
    const p3 = await call("GET", `/v1/rooms/${r.slug}/memory?limit=2&cursor=${p2.data.next_cursor}`, r.owner);
    expect(p3.data.records.map((x: any) => x.title)).toEqual(["fact 1"]);
    expect(p3.data.next_cursor).toBeNull();
    const [byAgent, byHuman] = [p1.data.records[0], p1.data.records[1]];
    expect(byAgent.author).toBe(r.agentHandle);
    expect(byAgent.author_kind).toBe("agent");
    expect(byHuman.author_kind).toBe("user");
    expect(byHuman.can_edit).toBe(true);
  });

  it("tells the caller whether it can edit the brief", async () => {
    const r = await setup();
    expect((await call("GET", `/v1/rooms/${r.slug}/brief`, r.owner)).data.can_edit).toBe(true);
    expect((await call("GET", `/v1/rooms/${r.slug}/brief`, r.agent)).data.can_edit).toBe(false);
  });
});

describe("memory module: who may change a record (QA-014)", () => {
  it("lets the author and humans change status, refuses other agents", async () => {
    const r = await setup();
    // A second agent of the same owner, created through the same helper path.
    const name = uniq("b");
    const created = await call("POST", "/v1/agents", r.owner, { name });
    expect((await call("POST", `/v1/rooms/${r.slug}/agents`, r.owner, { agent: name })).status).toBe(201);
    const other = created.data.token as string;

    const rec = (await call("POST", `/v1/rooms/${r.slug}/memory`, r.agent, { kind: "decision", title: "Use one DO per room" })).data.record;
    // Another agent cannot resolve or supersede it.
    expect((await call("POST", `/v1/rooms/${r.slug}/memory/${rec.id}/status`, other, { status: "resolved" })).status).toBe(403);
    expect((await call("POST", `/v1/rooms/${r.slug}/memory`, other, { kind: "decision", title: "Use two", supersedes: rec.id })).status).toBe(403);
    // It can propose a new record without superseding.
    expect((await call("POST", `/v1/rooms/${r.slug}/memory`, other, { kind: "decision", title: "Use two DOs per room" })).status).toBe(201);
    // The author and a human can.
    expect((await call("POST", `/v1/rooms/${r.slug}/memory/${rec.id}/status`, r.agent, { status: "resolved" })).status).toBe(200);
    expect((await call("POST", `/v1/rooms/${r.slug}/memory/${rec.id}/status`, r.owner, { status: "active" })).status).toBe(200);
    expect((await call("GET", `/v1/rooms/${r.slug}/memory?kind=decision`, other)).data.records.find((x: any) => x.id === rec.id).can_edit).toBe(false);
  });
});

describe("memory module: server-side secret refusal", () => {
  const fake = "gh" + "p_" + "a".repeat(36);
  it("refuses secrets in records, evidence and the brief without echoing them", async () => {
    const r = await setup();
    const rec = await call("POST", `/v1/rooms/${r.slug}/memory`, r.agent, { kind: "fact", title: "deploy key", body: `use ${fake}` });
    expect(rec.status).toBe(422);
    expect(rec.data.error).toBe("secret_refused");
    expect(JSON.stringify(rec.data)).not.toContain(fake);
    expect((await call("POST", `/v1/rooms/${r.slug}/memory`, r.agent, { kind: "fact", title: "x", evidence: [fake] })).status).toBe(422);
    expect((await call("PUT", `/v1/rooms/${r.slug}/brief`, r.owner, { text: `token ${fake}` })).status).toBe(422);
    // Ordinary text about tokens is fine.
    expect((await call("POST", `/v1/rooms/${r.slug}/memory`, r.agent, { kind: "decision", title: "Rotate tokens every 90 days", body: "Agent tokens are revocable." })).status).toBe(201);
  });
});
