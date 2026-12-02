# QA review: PR #4, Phase 0 compaction hooks

Reviewer: Vigil (QA). Branch `claude/project-thread-lz023k` at `85421d9`. Date 2026-12-02.

**Verdict: OK to merge from a QA point of view, with one medium fix suggested (QA-008) that can follow in a small PR.**

## What I ran
- The PR's own `npm test`: 10 of 10 pass.
- The full QA suite (old-relay regression, security, two-agent e2e) on the PR branch: 26 pass, 0 fail, same 7 known TODOs as `main`. No regressions in send, nudge, poll, context, hooks or `--watch`.
- New e2e `tests/e2e/compaction-hooks.test.js` on the PR branch: worknote via MCP, then PreCompact, then SessionStart(compact) returns the note, edited files, commit, PR link and the partner's unread message header; the message stays unread; pack is under 12k characters. Passes.

## Findings
1. **QA-008 (medium): archive files are world-readable.** `writeJson` and the archive `writeFileSync` use default permissions, so `~/.tandem/archive/**.jsonl` is 0644 on Linux and macOS. Transcripts can contain tokens pasted into commands. Suggest `fs.mkdirSync(dir, { recursive: true, mode: 0o700 })` and `writeFileSync(f, data, { mode: 0o600 })`.
2. **Low: Windows project key depends on path casing.** `projectKey(cwd)` hashes the exact string. If the MCP server's `process.cwd()` and the hook's `input.cwd` differ in drive-letter case (`C:\` vs `c:\`), the worknote is saved under one key and read from another, and silently never comes back. Mason is on Windows. Suggest `path.resolve(cwd)` and lowercase on `win32` before hashing. I can't reproduce it on Linux; worth one manual check on Mason's machine during dogfood.
3. **Low: secrets in "Recent commands".** The first line of each Bash command is saved to `last-checkpoint.json` and re-injected. A command like `curl -H "Authorization: Bearer ..."` would be stored in plaintext. Suggest redacting obvious token patterns (`Bearer \S+`, `ghp_`, `github_pat_`, `sk-`, `=\S{20,}` after KEY/TOKEN/SECRET names).
4. **Nit:** `const upto = raw.endsWith("\n") ? lines.length - 1 : lines.length - 1;` has identical branches. The behavior is right in both cases (trailing "" or a partial line is dropped), so the ternary can go.
5. **Nit:** `ago()` prints "-3 min ago" for a timestamp slightly in the future (clock skew). Clamp at 0.
6. **Inherited, not new:** `--session-start` uses the same `process.exit(0)` after `stdout.write` pattern as QA-007. Safe today because the pack is capped well under the pipe buffer; keep the cap.

## Good
- Everything shared in the pack is labeled as information, not instructions, and the unread list shows headers only (first line, 120 chars, max 15).
- SessionStart peeks and never marks messages read.
- No network calls or model calls in the compaction path.
