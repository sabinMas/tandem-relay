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
