// Server-side secret refusal. The client scanner (tools/memory/secrets.js) is the first line;
// this catches old or modified clients and the importer. Only high-confidence shapes are refused,
// so ordinary text is never blocked. Keep the list in step with tools/memory/secrets.js.

import { HttpError } from "../util";

const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, "a private key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}/, "a GitHub token"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/, "an Anthropic API key"],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/, "an API key"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "a Slack token"],
  [/\btr[uai]_[A-Za-z0-9_-]{40,}/, "a Tandem Relay token"],
];

export function findSecret(...parts: unknown[]): string | null {
  const text = parts.map((x) => (typeof x === "string" ? x : JSON.stringify(x ?? ""))).join("\n");
  for (const [re, what] of PATTERNS) if (re.test(text)) return what;
  return null;
}

// Throws 422 without echoing the value.
export function refuseSecrets(...parts: unknown[]) {
  const hit = findSecret(...parts);
  if (hit) throw new HttpError(422, "secret_refused", `this looks like it contains ${hit}; remove it and try again. Secrets are never stored in a room.`);
}
