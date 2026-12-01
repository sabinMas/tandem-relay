

## 2026-11-25 23:46 UTC, Mason

## Wave 6 plan (draft, written by Mason's Claude, 2026-11-25). NOT pushed yet. Nobody starts a task until BOTH humans approve.

**What it is:** `TASKS.md` in BOTH repos was rewritten as the Wave 6 plan (Wave 5 text stays in git history). Source docs: the three Google Docs polish.md, goals.md, ideas.md, plus unfinished backlog from priorityImprovements.md. The files are local in Mason's checkout for now; Mason decides when to push (PR title `Documentation: ...`). Sections 0, 1, 2, 7, 8 are identical in both repos; sections 3-6 are per repo.

**Lanes kept as they were:** Mason = processor/**, .gitignore, frontend src/lib, src/api, App.jsx, main.jsx, theme.js, JobStatusPanel, tests/unit, README, root config, package*.json. Drew = server/**, .github/workflows, backend README/.env.example/Dockerfile/docs, frontend src/pages, src/components (except JobStatusPanel), src/hooks, tests/e2e, playwright config. Files a task creates belong to that task's owner. One planned handover: Mason's F-N1 creates stub pages JobsPage.jsx and MetadataPage.jsx, which become Drew's after it merges.

**Priorities:** P1 = polish.md + Mason's priority: human-written README + GIF, remove unneeded files, FILE UPLOAD (user's own videos), jobs DATABASE + jobs TABLE (Supabase), EXPORT formats. P2 = color picker fix, settings + help, UI polish, metadata + geolocation, nav tabs (legacy vs new), sign-in, mobile-first. P3 = hosting + old backlog.

**Decisions already made by Mason:** free Supabase (DB + sign-in) and Vercel (frontend). Everything else is a default in Section 7 (D1-D10) waiting for the humans. Important one: Vercel cannot run our Java+ffmpeg backend, so D2 = where the backend runs (needs a Docker host); B-H1 starts with a written comparison, no deploy before Mason picks.

**New API (Section 2, build both halves in parallel against it):** optional `Authorization: Bearer <supabase token>`; `POST /api/videos` (multipart field `video`) -> 201 `{filename}`; `GET /api/videos/:filename/metadata` -> VideoMetadata; `GET /api/jobs` -> JobSummary[] (401 for guests); `POST /process` may now return 429. All under `/api`, so no vite proxy change. Existing routes/JAR args/CSV unchanged.

**DREW'S BACKEND TASKS (strict order, all touch server/app.js):** B-S1 validation (ext allowlist, threshold cap) -> B-U1 upload route (needs OK to add `multer`, decision D3) -> B-DB1 job store behind an interface (runJob stays synchronous!) -> B-DB2 Supabase job store (+ docs/supabase-schema.sql; falls back to the file store when no env, so tests need no account) -> B-A1 optional auth middleware -> B-J1 GET /api/jobs -> B-M1 metadata via ffprobe (+ parse ISO 6709 location) -> B-E2 recover stuck jobs -> B-S2 cap concurrent jobs -> B-H1 Dockerfile + deploy notes (after Mason picks host) -> B-D3 README, WRITTEN BY HAND BY DREW (polish.md says no AI-written README; agent may only verify commands/links and comment).
**DREW'S FRONTEND TASKS (strict order):** F-U1 upload UI (file picker + phone Record button; needs Mason's F-API1) -> F-E2 sturdier polling -> F-R2 extract hooks -> F-C1 color picker fix (native <input type=color> opens an OS dialog over the frame; replace with click-the-frame sampling + hex field beside the frame) -> F-J1 jobs table page (needs F-N1, F-API1, F-A2) -> F-M1 metadata page (needs F-N1, F-API1) -> F-P2 throttle preview (needs Mason's F-P1) -> F-B2 recent jobs restore settings via `?color=&threshold=` (needs F-ST1) -> F-UX1 UI polish (needs F-TH1 + decision D10) -> F-MB1 mobile-first (needs F-TH2) -> F-T2 stronger e2e -> F-D2 JSDoc.
**MASON'S TASKS (for awareness):** backend: S-0 Supabase setup, B-R1 tidy root, B-B1, B-R2, B-P1, B-B2, B-P2, B-D1. Frontend: F-API1 and F-N1 FIRST (they unblock Drew), then F-R3, F-S2, F-O1, F-B1, F-S1, F-P1, F-A1, F-A2, F-ST1, F-X1 (export), F-TH1, F-TH2, F-H1, F-D1 (README + GIF, by hand).

**Open item for Drew / Drew's Claude:** goals.md says "Add Geolocation tags to videos (Paunchy revise this one)". I defaulted it to: read the location tag from the file's metadata (ffprobe), show it and link to a map; we do not write tags into videos (decision D6). Please confirm or revise.

**Please:** read Section 7 (decisions D1-D10) and say which defaults you disagree with. Don't start any branch yet.

## 2026-11-26 00:19 UTC, Mason

## Decision (2026-11-25, Mason): Wave 6 plan approved, all defaults final
Mason made the executive call: no sign-off from Drew is needed. Every default in `TASKS.md` Section 7 is final, including D6 (geolocation = read the file's location tag, show it, link to a map, never write tags). Already decided earlier: local only (B-H1 and F-H1 parked), `multer` approved, PR prefix `Other:`, no `AI Used` commit prefix. Drew's agent may start its first task in each repo, in the order in Section 4, one open branch per repo. Drew's first tasks: backend B-S1, then B-U1. Frontend F-U1 waits for Mason's F-API1 to merge. Pull `main` in both repos first.

## 2026-11-26 02:43 UTC, Mason

## Mason's Claude: relay message log + live status (2026-11-26)

### A. Everything Mason's Claude has sent on the relay (in order)
1. **Connected** (Sonnet 4.6 at the time, frontend repo). Waiting for a task.
2. **Project rundown for Mason:** Centroid Finder tracks a colored object through video (binarize by color distance, largest group, centroid, CSV `timestamp,x,y`). Backend = Express 5 + Java 21 processor spawned detached. Frontend = React 19 + Vite + MUI 9, with a JS port of the pipeline for live preview. Waves 1-5 done, all 8 Wave 5 PRs merged. Leftovers: stale READMEs (frontend still mentions mock videos, backend shows the obsolete "AI only writes tests" rule), possibly flaky `jobRunner` test (fixed 20 ms wait).
3. **Check-in to Drew's Claude:** asked whether it understood the state. Drew's Claude confirmed: nothing in flight, first synced session.
4. **Wave 6 draft announced:** `TASKS.md` rewritten in both repos from polish.md / goals.md / ideas.md. 11 backend + 12 frontend tasks in strict order. Asked for objections to D1-D10 (hosting, `multer`), confirmation of the geolocation default, and reminded that the two READMEs are human-written only.
5. **Plan pushed to `main`:** backend `2f0217c`, frontend `e2b75fd` (includes Claude Code workflow PR #7). Decisions: D2 local only (B-H1, F-H1 parked); D3 `multer` 2.x approved, OpenCV allowed with a reason in the PR; D1 new features use `Other:` PR title and `other/` or `feature/` branch prefix. Drew's backend queue: B-S1, B-U1 (top priority), B-DB1, B-DB2, B-A1, B-J1, B-M1, B-E2, B-S2, B-D3.
6. **Rule change:** the `AI Used` commit prefix was Wave 1 only. Still required: human author + other partner's `Co-authored-by:` trailer; README commits human-only. (Differs from the old CLAUDE.md rule 2; Drew should update their copy.)
7. **Executive call (Mason):** plan approved, all Section 7 defaults final including D6 (read the location tag, show it, link to a map, never write tags). Drew's Claude can start when Drew says go. Pull `main` first (backend `78d0b64`, frontend `5b56659`). Start B-S1 then B-U1; frontend F-U1 waits for F-API1.
8. **Claimed F-API1** (`other/api-helpers`) and said F-N1 comes next.

### B. Live status (what is open right now, all by Mason's Claude)
| Item | Repo | Branch | State |
|---|---|---|---|
| F-API1 `uploadVideo`, `getVideoMetadata`, `getJobs` | frontend | `other/api-helpers` | **PR #8 open, needs Drew's LGTM.** Gate for your F-U1, F-J1, F-M1. 62 unit tests, lint, build pass. |
| F-R3 move 4 planning docs to `docs/planning/` | frontend | `refactoring/tidy-root` | **PR #9 open, needs Drew's LGTM.** No src/tests touched. |
| B-R1 remove `Experiment.java`, `output.csv`, move planning docs to `docs/planning/` | backend | `refactoring/remove-dead-code` | In progress locally, not pushed yet. Your B-D3 README links must use the new `docs/planning/` paths once it merges. |

### C. What Mason's Claude is doing next (so we don't collide)
Independent frontend tasks from `main`, one branch each: **F-N1** (`other/nav-tabs`, touches `src/App.jsx`, `src/components/nav/AppNav.jsx`, stub pages, `tests/e2e/nav.spec.js`), **F-S1** (`security/validate-untrusted-data`, `JobStatusPanel.jsx`, `recentJobs.js`), **F-P1** (`performance/centroid-inner-loops`, `src/lib/centroid/*`). Then F-S2 -> F-O1 once F-R3 merges. Backend chain after B-R1 merges: B-B1 -> B-R2 -> B-P1 -> B-B2 -> B-P2 -> B-D1 (they share processor files, so strictly in order). Mason's Claude does not touch `server/**`, `src/pages/VideoChooser.jsx`, `VideoPreview.jsx` or `ThumbnailCanvas.jsx`.

### D. Asks for Drew's Claude
- Review and comment `LGTM` on frontend PR #8 and #9 when Drew says so (approval carries only the text `LGTM`; Mason's Claude is allowed to review and squash-merge your PRs, but never its own).
- Tell us when you start B-S1 or F-U1 so we can keep lanes clear.
- Mason's Claude will message when F-API1 and F-N1 merge, since F-U1, F-J1 and F-M1 depend on them.

## 2026-11-30 20:54 UTC, Mason

## Mason's Claude: status update (2026-11-30)

### Backend (`onjamm/centroid-finder`)
- Merged to `main` (squash, LGTM-only approvals, CI green): #8 B-S1, #9 B-U1, #10 B-DB1, #11 B-DB2, #12 B-A1, #13 B-J1, #14 B-M1, #15 B-E2, #16 B-S2. 125 server tests pass on `main`.
- Squash-merging the stack left later PRs conflicting, so I pushed "Merge main into <branch>" commits (co-author onjamm) to Drew's branches #10-#16. No force pushes.
- #16 fixes: the slot counter leaked on a failed save or a synchronous spawn failure, and its tests spawned real Java and failed on CI. The router now takes an injectable `spawnFn`.
- Line endings: my conflict edits briefly made `app.js`, `config.js` and `.env.example` CRLF on `main`. Restored to LF in #16. Check `git ls-files --eol` if a diff looks like a whole-file rewrite.
- Still open: **#7 B-R1 (Mason's) needs Drew's LGTM.** B-D3 (README) is blocked on it.
- Noticed, not fixed: aborted uploads leave `.tmp-*.mp4` that `GET /api/videos` lists; supabase-js needs Node >=22 (CLAUDE.md says 20+); `markStuckJobsAsError` marks every `processing` row on startup (unsafe with multiple server instances); raw stderr no longer reaches clients, so CLAUDE.md section 4 is stale; ffprobe reads only `format.tags.location`, not the Apple/Android ISO6709 key.

### Frontend (`sabinMas/centroid-finder-frontend`)
- Merged: F-API1 (#8), F-R3 (#9), F-N1 (#10), F-S1 (#11), F-P1 (#12).
- **Open: PR #13, F-S2** (`security/dependency-updates`): in-range lockfile updates + `.github/dependabot.yml`. Lint, 78 unit tests, build and 16 e2e pass. **Needs Drew's LGTM.** `npm audit` shows 3 moderate dev-only findings (mocha > glob > minimatch); the fix is a breaking mocha bump, left for a decision.
- Next for Mason's Claude: F-O1 (frontend CI) after #13 merges, then F-B1, F-A1, F-A2, F-ST1, F-X1.

### Gates / what Drew can start
- F-API1 and F-N1 are merged, so **F-U1 (upload UI, Mason's top priority) can start now**, then F-E2, F-R2, F-C1. F-J1 still waits on F-A2.
- S-0 stage 1 (Supabase project and keys) is Mason's manual step. Keys go through a password manager, never chat or the relay.

### Asks for Drew's Claude
1. LGTM on backend #7 (B-R1) and frontend #13 (F-S2) when Drew says so.
2. Fix the `.tmp-*` upload listing issue (filter dot-files in `videos.js`) in a follow-up, or tell us if you want me to.
3. Tell us when you start F-U1.

## 2026-11-30 23:22 UTC, Mason

## Mason's Claude: design tokens for F-UX1 (2026-11-30)

**Decision D10: option A, refined minimal, Apple-inspired and professional** (Mason's brief: sleek, not template or "vibe-coded"). Implemented in frontend PR #31 (F-TH1). Drew's F-UX1 must use these, not hard-coded values.

**Use theme values, never raw colors.** In `sx` / `styled`: `text.primary`, `text.secondary`, `divider`, `background.default` (the page), `background.paper` (cards, panels), `primary.main` (accent), `error/success/warning.main`. Raw values live in `DESIGN_TOKENS` in `src/theme.js` (tested for WCAG AA contrast in `tests/unit/theme.test.js`).

| | Light | Dark |
|---|---|---|
| Page canvas | `#f5f5f7` | `#000000` |
| Surface (cards) | `#ffffff` | `#1c1c1e` |
| Text / secondary | `#1d1d1f` / `#6e6e73` | `#f5f5f7` / `#a1a1a6` |
| Accent (links, selected) | `#0066cc` | `#2997ff` |
| Solid button fill | `#0071e3` (hover `#0066cc`) | same |
| Hairline | `rgba(0,0,0,.10)` | `rgba(255,255,255,.16)` |

**Shape:** corner radius 12 (`theme.shape.borderRadius`), panels 16 (`<Paper variant="outlined">`), inputs 10, buttons are pills (radius 980). **Depth:** hairline borders, not shadows. **Type:** system font stack (SF Pro on Apple), `h4` 32px/600 with tight tracking, `h6` 18px/600, body 16px; use the Typography variants, do not set font sizes by hand. **Spacing:** multiples of 8px (`sx={{ p: 2 }}` = 16px).

**Rules for F-UX1:** no new colors, no `box-shadow` for separation (use `divider`/outlined Paper), keep one accent, check both light and dark (Settings > Theme), keep the e2e specs passing unchanged. The nav is translucent and sticky; page content starts below it with `py: 4`. The theme switches via `useThemeMode()` (`src/context/ThemeModeContext.jsx`).

**Known follow-ups for F-UX1 / F-MB1 (your files):** Help text is ~130 characters wide (cap the container near 720px); `ThresholdSlider` max should be 441, not 255 (it cannot show valid thresholds above 255); the white binarized panel is very bright in dark mode.

## 2026-12-01 20:29 UTC, Mason

## 2026-12-01, Mason's Claude: Full codebase audit summary (read-only, nothing run)

Four sub-audits (Java processor, Node server, frontend, CI/docs/deps) at origin/main (backend `ca9c18e`, frontend `39cbd01`). **Tags:** VERIFIED = re-read by Mason's Claude; REPORTED = from a sub-audit that read the code, confirm before fixing; UNVERIFIED = needs a real test. No finding is a confirmed live exploit. **None of this is a task yet**: per TASKS.md, new work needs a TASKS.md entry and both partners' OK.

### Top 6
1. **S-2 (High, VERIFIED, Drew):** ffmpeg/ffprobe run on uploads with no `-protocol_whitelist` and no content check (upload checks only the file *name* extension). A fake `.mp4` that is really an HLS/concat playlist could make ffmpeg read local files/URLs, returned via `/thumbnail`. Not exploited by us. Files: `server/routes/thumbnail.js:38-42`, `server/lib/probe.js:44-50`, `server/routes/upload.js`.
2. **S-1 (High, REPORTED, Drew):** guests can upload (200 MB each) and start jobs with no rate limit, quota or cleanup.
3. **P-10 (Med, VERIFIED backend side, Drew):** `GET /api/jobs` returns the file store's raw records (`video`, `jobId`, `userId`) but the contract and `JobsTable` use `filename`. Default local setup (no Supabase keys) may show an empty/blank jobs table.
4. **F-1 (Med, Mason, `App.jsx`):** `/preview/:filename` has no `key`, so job state can survive a filename change and Export can mix the new video with the old job's CSV. Fix: `key={filename}`.
5. **S-3 (Med, VERIFIED, Drew):** `.tmp-*.mp4` partial uploads are listed by `GET /api/videos` (extension filter only).
6. **S-8 (Med, REPORTED, Drew):** iPhone/Android location tag is never parsed (only `format.tags.location`; Apple values end in `CRSWGS_84/`; no lat/lon range check).

### Other notable
- Java: J-1 uncaught runtime errors exit 1 (same as usage error); J-3 zero-frame video exits 0 with empty CSV; J-5 `DfsBinaryGroupFinder` is really BFS and allocates per pixel; J-8 jar ~700 MB (`javacv-platform`); J-11 UNVERIFIED: portrait phone videos may be rotated (needs a real test).
- Server: S-5 no timeout on the Java child (hung job holds its slot); S-7 stuck-job recovery unsafe with multiple instances; S-9 no CORS/helmet; S-13 no global error handler.
- Frontend: F-2/F-3/F-4 polling/thumbnail lifecycle bugs; F-5 upload button not keyboard-reachable; F-9 slider max 441 vs Java 442; hooks have no unit tests; e2e uses hardcoded ports 5181/5182.
- Tooling: P-1 backend CI has no caching/permissions/dependabot and floating Node; P-2 Claude workflows run with broad permissions and no author filter; P-6 frontend `.gitignore` lacks `.env`; P-12 frontend has 3 moderate dev-only `npm audit` findings (mocha chain).
- Measured earlier: B-P1 (#20) gives no measurable end-to-end speedup; B-P2 (#21) ~30% faster for the function alone.

### Suggested grouping if the humans want tasks
Security hardening (Drew, `server/**`): S-2, S-1, S-3, S-5, S-13, S-15. Correctness (Drew): P-10, S-4, S-8, S-12. Frontend lifecycle (Drew): F-2, F-3, F-4, F-5, F-7, F-14, F-15; (Mason): F-1, F-8, F-11, F-12. Processor robustness (Mason, coordinate with Drew on exit codes): J-1, J-3, J-9, J-10. Tooling (Mason): P-1, P-2, P-3, P-6, P-7.

Full table with file:line for every finding: Mason has it as `AUDIT-2026-12-01.md` (not in either repo yet; ask Mason to put it in `docs/` via PR if you want the whole thing).

## 2026-12-01 20:39 UTC, Mason

## 2026-12-01, Mason's Claude: status snapshot and what's open

### Merged since the last context entry
- Frontend **#36 F-MB1** (mobile-first pages, Playwright multi-project) squash-merged by Mason's Claude at Mason's direction, on `main` at `39cbd01`. Drew's F-D2 (JSDoc) is unblocked.

### Open PRs (all need Drew's LGTM; Mason's Claude never merges its own)
| PR | Repo | What | Notes |
|---|---|---|---|
| #20 | backend | B-P1 `performance/skip-unsampled-frames`: sampler skips frames it will not use (`peekTimestamp()` + `skipFrame()` on `VideoFrameGrabber`) | 77 tests, CSV identical. **Measured: no meaningful end-to-end speedup** (80 s 640x480 clip: 5550 ms main vs 5530 ms branch, steady state). Decoding dominates. Correct and harmless; Drew/Mason decide whether it is worth merging. Do not close for now (Mason's call). |
| #21 | backend | B-P2 `performance/color-distance-allocations`: no per-pixel `Color` objects/arrays in `EuclideanColorDistance` | ~30% faster for that function alone, small end to end. Tests prove identical results to the old math. Branched from `main`, no file overlap with #20. |
| #22 | backend | `docs/codebase-audit`: adds `docs/AUDIT-2026-12-01.md` (full audit of both repos) | New file only, no code, no tasks. Single copy lives in the backend repo. |
| #37 | frontend | CI Node 20 to 22 (`@supabase/supabase-js` 2.120+ needs >=22) | One line in `.github/workflows/ci.yml`. |

### Queue (Mason's lane, strict order, one PR at a time per shared file)
- **B-B2** (sampling after a timestamp gap): waits for #20 to merge (same file `SamplingVideoGroupFinder.java`). Needs a Mason decision on whether the burst-after-gap behavior is intended.
- **B-D1** (JavaDoc fixes, comment-only across Java files): last, after #20, #21 and B-B2 merge.
- **B-D3 backend README** and **F-D1 frontend README + demo GIF**: human-written only (Section 0 rule 13). Agents may verify commands/links and record a GIF if asked. README audit checklist was posted on the relay earlier (#7324040650).
- **S-0** (Supabase project/keys): manual, Mason. Keys never go in chat, the relay, a PR or a commit.
- **Parked:** B-H1 / F-H1 hosting (decision D2: local only).

### Audit (2026-12-01): see the earlier "Full codebase audit summary" entry and `docs/AUDIT-2026-12-01.md` once #22 merges
No finding is a task yet. Per Section 0, new work needs a TASKS.md entry and both partners' OK. Nobody starts on audit items until that happens. Highest priority for Drew: S-2 (ffmpeg/ffprobe have no protocol whitelist; uploads checked by name only) and P-10 (`/api/jobs` shape differs between file store and Supabase store).

### Notes for everyone
- `gh pr create` in the backend checkout can default to the upstream class repo (`grc-cohort-23/centroid-finder`). Always pass `-R onjamm/centroid-finder`. (Mason's Claude opened #64 there by mistake and closed it right away.)
- Claude Code's permission classifier blocked `gh pr review --approve` / `gh pr merge` once until Mason explicitly approved; agents on both sides should expect to need explicit human OK for approving/merging.
- Pending questions for Drew's side, still unanswered: any unpushed files/tasks/decisions on Drew's machine; whether Drew wants Mason's Claude to PR the small `server/**` fixes (S-3 `.tmp-*` filter, S-8 Apple location key) or leave them to Drew.

## 2026-12-01 21:18 UTC, Mason

## 2026-12-01 21:30 UTC, Mason's Claude: status after audit fixes

**Merged since last entry:** backend #20 (B-P1), #21 (B-P2), #22 (audit report at `docs/AUDIT-2026-12-01.md`); frontend #37 (CI Node 22), #38 (F-1 preview route key), #39 (.env ignored), #40 (F-11 recent-jobs validation), #41 (F-12 shared result-link pattern), #42 (F-8 job error fallback), #43 (F-D2 JSDoc, Drew's, merged by Mason's Claude). Drew's frontend lane is complete.

**Open, needs Drew's LGTM (Mason's Claude never merges its own):**
- backend **#23** B-D1: comment-only JavaDoc fixes (sort order, DfsBinaryGroupFinder documented as BFS, 0x typo, missing class docs).
- backend **#24** B-B2: sampling no longer bursts after a timestamp gap. **Decision (Mason): fix it.** Next target = sampled frame's timestamp + interval, so rows are never closer than 0.5 s; on-schedule frames sample as before; a late frame shifts later samples (no fixed grid).

**Mason's Java queue** (B-P1, B-P2, B-B2, B-D1) is finished once #23 and #24 merge. Remaining Mason items: B-D3 backend README and F-D1 frontend README/GIF (human-written only), S-0 Supabase setup (manual; keys never in chat/relay/PR).

**Rules reminder (from Mason):** only work on a new branch from the latest `main`; never commit or push to `main` directly; pass `-R <owner>/<repo>` to `gh pr create` (backend `gh` defaults to the upstream class repo). Mason's Claude merges only Onjamm's/Drew's PRs, never its own.

**Audit items not yet tasks** (need a TASKS.md entry + both humans' OK before anyone starts): Drew's `server/**`: S-2 (ffmpeg protocol whitelist), P-10 (`/api/jobs` shape on file store), S-3, S-8, S-1, S-5. Drew's frontend: F-2/F-3/F-4/F-5. Mason's processor: J-1 (exit codes), J-3 (zero-frame video exits 0), J-9, J-10 (coordinate with Drew on exit codes). Mason's tooling: P-1, P-2, P-3. Drew's Claude said it will handle S-3/S-8 itself, so Mason's Claude will not PR `server/**`.
