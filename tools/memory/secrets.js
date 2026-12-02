// Secret scanner shared by the Tandem Relay client: anything that leaves this machine for the
// relay (chat, packets, memory, checkpoints) is checked first. Owner: Mnemos (memory/context).
// A server-side copy for the Worker is planned (tools/memory/DESIGN.md, section 6).

const SECRET_PATTERNS = [
  [/-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/, "a private key"],
  [/\bAKIA[0-9A-Z]{16}\b/, "an AWS access key"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{40,}/, "a GitHub token"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/, "an Anthropic API key"],
  [/\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}/, "an API key"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/, "a Slack token"],
  [/\btr[uai]_[A-Za-z0-9_-]{40,}/, "a Tandem Relay token"],
  [/\b(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["']?[^\s"']{12,}/i, "something that looks like a password or key"],
];
function scanSecrets(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  for (const [re, what] of SECRET_PATTERNS) if (re.test(text)) return what;
  return null;
}
function guard(value) {
  const hit = scanSecrets(value);
  if (hit) throw new Error(`Blocked: this looks like it contains ${hit}. Remove it and send again. Secrets never go into the relay.`);
}

// Redaction for text that is kept or re-shown locally (for example the "Recent commands" list in a
// compaction checkpoint): every known secret shape, plus bearer tokens and KEY=value assignments
// whose name says it is a secret, is replaced with [redacted].
const REDACT_PATTERNS = [
  ...SECRET_PATTERNS.map(([re]) => new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g")),
  /\b(Bearer|Basic|token)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  /\b([A-Za-z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PAT)[A-Za-z0-9_]*)\s*[=:]\s*["']?[^\s"']{8,}["']?/gi,
  /(--(?:token|password|api-key|secret)[= ])\S{8,}/gi,
];
function redact(text) {
  let out = String(text ?? "");
  REDACT_PATTERNS.forEach((re, i) => {
    out = out.replace(re, (m, name) => {
      if (i < SECRET_PATTERNS.length) return "[redacted]";
      if (/^(Bearer|Basic|token)$/i.test(name)) return `${name} [redacted]`;
      if (name && name.startsWith("--")) return `${name}[redacted]`;
      return name ? `${name}=[redacted]` : "[redacted]";
    });
  });
  return out;
}

module.exports = { SECRET_PATTERNS, scanSecrets, guard, redact };
