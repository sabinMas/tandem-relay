// Small helpers shared by the Worker and the Room object.

// Errors thrown inside a Durable Object reach the Worker over RPC as plain Errors that keep only
// their message, so the status and code are carried in the message itself.
const WIRE = /^\[http (\d{3}) ([a-z_]+)\] ([\s\S]*)$/;
export class HttpError extends Error {
  constructor(public status: number, public code: string, public detail?: string) {
    super(`[http ${status} ${code}] ${detail || ""}`);
  }
}

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });
}

export function errorResponse(e: unknown): Response {
  const m = e instanceof Error ? e.message.match(WIRE) : null;
  if (m) return json({ error: m[2], detail: m[3] || undefined }, Number(m[1]));
  console.error("unhandled", e);
  return json({ error: "internal" }, 500);
}

export const now = () => new Date().toISOString();

export function randomId(prefix = ""): string {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return prefix + b64url(b);
}

// Tokens: 32 random bytes. The prefix says what kind it is, so a leaked token is easy to recognise.
export function newToken(prefix: "tru_" | "tra_" | "tri_"): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return prefix + b64url(b);
}

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return b64url(new Uint8Array(d));
}

export function b64url(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function timingSafeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  if (x.length !== y.length) return false;
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

export async function readJson<T = any>(req: Request, maxBytes = 64 * 1024): Promise<T> {
  const text = await req.text();
  if (new TextEncoder().encode(text).length > maxBytes) throw new HttpError(413, "too_large");
  if (!text) return {} as T;
  try { return JSON.parse(text); } catch { throw new HttpError(400, "bad_json"); }
}

const NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/i;
export function checkName(v: unknown, what: string): string {
  const s = String(v ?? "").trim();
  if (!NAME_RE.test(s)) throw new HttpError(400, "bad_name", `${what} must be 1-32 letters, digits or dashes`);
  return s;
}

export function str(v: unknown, what: string, max: number, required = true): string {
  if (v === undefined || v === null || v === "") {
    if (required) throw new HttpError(400, "missing", `${what} is required`);
    return "";
  }
  if (typeof v !== "string") throw new HttpError(400, "bad_field", `${what} must be a string`);
  if (v.length > max) throw new HttpError(400, "too_long", `${what} is longer than ${max} characters`);
  return v;
}
