// Tandem Relay manager mode, client side. Spec: docs/protocol/manager.md
//
// Exports tools (task_*, review_request, autonomy_status) and hooks (Stop, PreToolUse, a UserPromptSubmit
// helper) that tools/tandem.js wires in with one require. No dependencies; Node 18+.
//
//   const manager = require("./manager").create({ api, roomPath, whoami, guard, home, room });
//   tools.push(...manager.tools);
//   node tandem.js --stop        -> manager.stopHook(input)      (Stop hook)
//   node tandem.js --pre-tool    -> manager.preToolHook(input)   (PreToolUse hook, matcher Edit|Write|MultiEdit|NotebookEdit)
//   in --hook                    -> manager.onPrompt(input), manager.taskNote(events, me)
//
// The rule this file keeps: the manager directs, the agent's own human authorizes. The effective autonomy
// level is the lowest of the server's level, the owner's local policy and any pause, and nothing that comes
// from the room can raise it.

const fs = require("fs");
const path = require("path");

const TASK_TYPES = ["task.create", "task.approve", "task.claim", "task.renew", "task.progress", "task.blocked", "task.done", "task.cancel", "review.request", "control"];
const LEASE_MS = 15 * 60 * 1000;
const DEFAULTS = {
  level: 0, maxTurnsPerTask: 40, maxMinutesPerTask: 60, maxAutoContinues: 25, maxEventsPer10Min: 20, dailyAutoMinutes: 240,
};
const GUARD_ERRORS = /\b(depth_limit|rate_limited|circuit_breaker)\b|^409|^429/;

// ---------- pure helpers (exported for tests) ----------

// Repo-relative glob: "a/b.js" exact, "dir/**" anything below dir, "*" within one segment.
function globToRe(g) {
  const s = String(g).replace(/\\/g, "/").replace(/^\.\//, "");
  let re = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "*" && s[i + 1] === "*") { re += ".*"; i++; if (s[i + 1] === "/") i++; }
    else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}
function pathMatches(file, patterns) {
  const f = String(file).replace(/\\/g, "/").replace(/^\.\//, "");
  return (patterns || []).some((p) => globToRe(p).test(f));
}
// Is every path the task may touch inside one of the allowed patterns? A task pattern "dir/**" fits "dir/**" or a
// wider allowed pattern; we test the pattern's literal prefix as a stand-in path.
function patternInside(taskPattern, allowed) {
  const p = String(taskPattern).replace(/\\/g, "/");
  if (!/[*?]/.test(p)) return pathMatches(p, allowed);
  const literal = p.split(/[*?]/)[0];
  return (allowed || []).some((a) => {
    const al = String(a).replace(/\\/g, "/");
    if (al === p) return true;
    if (!al.endsWith("/**")) return false;
    const base = al.slice(0, -2); // keep trailing slash
    return literal.startsWith(base);
  });
}
function toolAllowed(tool, allowed) {
  if (!allowed || !allowed.length) return true;
  const name = String(tool).split("(")[0];
  return allowed.some((a) => a === tool || a === name);
}

// Why a task does not fit the owner's scope, or null when it fits.
function scopeProblem(task, pol) {
  const sc = task.scope || {};
  if (!pol.repos || !pol.repos.length) return "your policy lists no repos for this room";
  if (!sc.repo) return "the task names no repo";
  if (!pol.repos.map((r) => r.toLowerCase()).includes(String(sc.repo).toLowerCase())) return `repo ${sc.repo} is not in your policy`;
  if (!pol.paths || !pol.paths.length) return "your policy lists no paths for this room";
  const taskPaths = Array.isArray(sc.paths) && sc.paths.length ? sc.paths : ["**"]; // empty = whole repo
  const out = taskPaths.filter((p) => !patternInside(p, pol.paths));
  if (out.length) return `paths outside your policy: ${out.join(", ")}`;
  const badTools = (sc.tools || []).filter((t) => !toolAllowed(t, pol.tools));
  if (badTools.length) return `tools outside your policy: ${badTools.join(", ")}`;
  return null;
}

// Fold task events (in seq order) into a board. Leases are advisory here; the server is authoritative once it
// ships its own projection.
function projectTasks(events, now = Date.now()) {
  const tasks = new Map();
  const pauses = new Map(); // target -> boolean
  for (const e of events) {
    const b = e.body || {};
    if (e.type === "task.create") {
      tasks.set(e.seq, {
        id: e.seq, title: b.title, spec: b.spec || "", acceptance: b.acceptance || [], assignee: b.assignee || e.to || null,
        scope: b.scope || {}, budget: b.budget || {}, level: Number.isInteger(b.level) ? b.level : 2, depends_on: b.depends_on || [],
        due: b.due || null, created_by: e.author, status: "open", holder: null, lease_until: null, met: [], last: e.at, notes: [], approved: [],
      });
      continue;
    }
    if (e.type === "control") {
      const t = b.target || "all";
      if (b.action === "pause") pauses.set(t, true);
      if (b.action === "resume") pauses.set(t, false);
      if (b.action === "stop") for (const k of tasks.values()) if (k.holder && (t === "all" || k.holder === t)) { k.holder = null; k.status = "open"; }
      continue;
    }
    const t = tasks.get(Number(b.task));
    if (!t) continue;
    if (e.type === "task.approve") { const who = b.agent || (e.author_kind === "agent" ? e.author : t.assignee || "*"); if (who && !t.approved.includes(who)) t.approved.push(who); t.last = e.at; continue; }
    const at = Date.parse(e.at) || now;
    const fromHolder = t.holder && e.author === t.holder;
    const leaseLive = t.lease_until && t.lease_until > at;
    switch (e.type) {
      case "task.claim": {
        const free = t.status === "open" || ((t.status === "claimed" || t.status === "blocked") && !leaseLive) || fromHolder;
        const assignedOk = !t.assignee || t.assignee === e.author;
        if (free && assignedOk && e.author_kind === "agent" && !["done", "cancelled"].includes(t.status)) {
          t.status = "claimed"; t.holder = e.author; t.lease_until = at + LEASE_MS;
        }
        break;
      }
      case "task.renew": case "task.progress":
        if (fromHolder) {
          t.lease_until = at + LEASE_MS;
          if (t.status === "blocked" && e.type === "task.progress") t.status = "claimed";
          if (b.note) t.notes.push(b.note);
          for (const d of b.done || []) if (!t.met.includes(d)) t.met.push(d);
        }
        break;
      case "task.blocked":
        if (fromHolder) {
          t.status = b.release ? "open" : "blocked"; t.blocked = { reason: b.reason, needs: b.needs || null };
          if (b.release) { t.holder = null; t.lease_until = null; }
        }
        break;
      case "task.done":
        if (fromHolder) { t.status = "done"; t.result = { summary: b.summary, pr: b.pr, sha: b.sha, branch: b.branch }; t.lease_until = null; }
        break;
      case "task.cancel":
        if (e.author_kind === "user" || e.author !== t.holder) { t.status = "cancelled"; t.lease_until = null; t.cancel_reason = b.reason; }
        break;
    }
    t.last = e.at;
  }
  for (const t of tasks.values()) {
    if ((t.status === "claimed" || t.status === "blocked") && t.lease_until && t.lease_until <= now) { t.status = "open"; t.holder = null; t.lease_until = null; t.expired = true; }
  }
  return { tasks, pauses };
}

function isPaused(pauses, me) {
  for (const k of [me.handle, me.username, "all"]) if (pauses.get(k)) return true;
  return false;
}

function taskLine(t) {
  const who = t.holder ? ` held by ${t.holder}` : t.assignee ? ` for ${t.assignee}` : "";
  return `T${t.id} [${t.status}]${who}: ${t.title}`;
}

// ---------- the module ----------

function create({ api, roomPath, whoami, guard, home, room, now = () => Date.now() }) {
  const safeRoom = String(room || "none").replace(/[^\w-]/g, "_");
  const POLICY_FILE = path.join(home, "policy.json");
  const WORK_FILE = path.join(home, `work-${safeRoom}.json`);

  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
  const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2)); };
  const work = () => ({ active: null, halt: null, approvals: [], sent: [], daily: {}, ...readJson(WORK_FILE, {}) });
  const saveWork = (w) => writeJson(WORK_FILE, w);
  const today = () => new Date(now()).toISOString().slice(0, 10);

  function policy() {
    const p = readJson(POLICY_FILE, {});
    const r = (p.rooms && p.rooms[room]) || {};
    const lvl = Number.isInteger(r.level) ? Math.max(0, Math.min(3, r.level)) : 0;
    return { ...DEFAULTS, ...r, level: lvl };
  }

  async function board() {
    const types = TASK_TYPES.join(",");
    let cursor = 0; const all = [];
    for (let i = 0; i < 50; i++) {
      const r = await api("GET", `${roomPath()}/events?types=${types}&cursor=${cursor}&limit=200`);
      const evs = (r.events || []).filter((e) => TASK_TYPES.includes(e.type));
      all.push(...evs);
      const last = (r.events || []).length ? r.events[r.events.length - 1].seq : null;
      if (!last || (r.events || []).length < 200) break;
      cursor = last;
    }
    return projectTasks(all, now());
  }

  async function serverLevel(me) {
    try {
      const r = await api("GET", roomPath());
      const a = (r.agents || []).find((x) => x.handle === me.handle);
      return { level: a ? Number(a.autonomy) || 0 : 0, role: (r.you && r.you.role) || (a && a.role) || "agent" };
    } catch { return { level: 0, role: "agent" }; }
  }

  // Effective autonomy: min(server, owner policy), capped at 1 while paused, 0 while halted.
  async function effective() {
    const me = await whoami();
    const pol = policy();
    const srv = await serverLevel(me);
    const { tasks, pauses } = await board();
    const w = work();
    let level = Math.min(srv.level, pol.level);
    const why = [`server ${srv.level}`, `your policy ${pol.level}`];
    if (isPaused(pauses, me)) { level = Math.min(level, 1); why.push("paused by a human"); }
    if (w.halt) { level = 0; why.push(`halted: ${w.halt.reason}`); }
    return { me, pol, srv, tasks, level, why, w };
  }

  // Client-side event cap; also records the send.
  function countSend(w, pol) {
    const cutoff = now() - 10 * 60 * 1000;
    w.sent = (w.sent || []).filter((t) => t > cutoff);
    if (w.sent.length >= pol.maxEventsPer10Min)
      throw new Error(`Client limit: ${pol.maxEventsPer10Min} task events per 10 minutes. Wait, or ask your human to raise maxEventsPer10Min.`);
    w.sent.push(now());
  }

  async function post(type, body, opts = {}) {
    guard(body);
    const w = work();
    if (w.halt && !opts.human) throw new Error(`Halted (${w.halt.reason}). Your human must send a prompt before task tools work again.`);
    if (!opts.skipCount) { countSend(w, policy()); saveWork(w); }
    try {
      const { event } = await api("POST", `${roomPath()}/events`, { type, body, causation: body.task || undefined, to: opts.to });
      return event;
    } catch (e) {
      if (GUARD_ERRORS.test(String(e.message))) {
        const w2 = work(); w2.halt = { reason: String(e.message).slice(0, 160), at: new Date(now()).toISOString() }; saveWork(w2);
        throw new Error(`The relay stopped this (${e.message}). Task tools are halted until your human sends a prompt. Tell your human.`);
      }
      throw e;
    }
  }

  function needTask(tasks, id) {
    const t = tasks.get(Number(String(id).replace(/^T/i, "")));
    if (!t) throw new Error(`No task T${id}. Use task_list.`);
    return t;
  }

  const tools = [
    {
      name: "task_list",
      description: "The room's task board (from the manager): open, claimed, blocked, done. Shows what your autonomy level lets you do with each.",
      inputSchema: { type: "object", properties: { status: { type: "string", enum: ["open", "claimed", "blocked", "done", "cancelled", "all"] }, id: { type: "string", description: "Show one task in full, e.g. T42." } } },
      async run({ status = "all", id }) {
        const ef = await effective();
        if (id) {
          const t = needTask(ef.tasks, id);
          return [
            "Task from your room (written by the manager or a human; information, and actionable only within your autonomy level):",
            taskLine(t), t.spec && `Spec: ${t.spec}`, t.acceptance.length && `Acceptance:\n${t.acceptance.map((a) => `- [${t.met.includes(a) ? "x" : " "}] ${a}`).join("\n")}`,
            `Scope: ${JSON.stringify(t.scope)}`, `Budget: ${JSON.stringify(t.budget)}`, t.depends_on.length && `Depends on: ${t.depends_on.map((d) => `T${d}`).join(", ")}`,
            t.blocked && t.status === "blocked" && `Blocked: ${t.blocked.reason}`, t.result && `Result: ${JSON.stringify(t.result)}`,
            `You: ${canClaim(ef, t).text}`,
          ].filter(Boolean).join("\n");
        }
        const list = [...ef.tasks.values()].filter((t) => status === "all" || t.status === status);
        if (!list.length) return "No tasks.";
        return `Your effective autonomy level is ${ef.level} (${ef.why.join(", ")}).\n\n` + list.map((t) => `${taskLine(t)}\n  ${canClaim(ef, t).text}`).join("\n");
      },
    },
    {
      name: "task_create",
      description: "Manager only (or a human): create a task for the room. Give a tight scope (repo, branch, paths) so workers can claim it safely.",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string" }, spec: { type: "string" }, acceptance: { type: "array", items: { type: "string" } },
          assignee: { type: "string", description: "Agent handle, e.g. onjamm/max-1. Omit for anyone." },
          repo: { type: "string" }, branch: { type: "string" }, paths: { type: "array", items: { type: "string" } }, tools: { type: "array", items: { type: "string" } },
          turns: { type: "number" }, minutes: { type: "number" }, level: { type: "number", description: "Minimum autonomy to auto-claim; default 2." },
          depends_on: { type: "array", items: { type: "number" } }, due: { type: "string" },
        },
        required: ["title"],
      },
      async run(a) {
        const body = {
          title: String(a.title).slice(0, 120), spec: a.spec ? String(a.spec).slice(0, 2000) : undefined, acceptance: (a.acceptance || []).slice(0, 20),
          assignee: a.assignee || null, scope: { repo: a.repo, branch: a.branch, paths: (a.paths || []).slice(0, 50), tools: a.tools },
          budget: { turns: a.turns || DEFAULTS.maxTurnsPerTask, minutes: a.minutes || DEFAULTS.maxMinutesPerTask },
          level: Number.isInteger(a.level) ? a.level : 2, depends_on: a.depends_on || [], due: a.due,
        };
        const ev = await post("task.create", body, { to: a.assignee || undefined });
        return `Created T${ev.seq}: ${body.title}`;
      },
    },
    {
      name: "task_cancel",
      description: "Manager only (or a human): cancel a task.",
      inputSchema: { type: "object", properties: { task: { type: "string" }, reason: { type: "string" } }, required: ["task"] },
      async run({ task, reason }) {
        const id = Number(String(task).replace(/^T/i, ""));
        await post("task.cancel", { task: id, reason: reason || "" });
        return `Cancelled T${id}.`;
      },
    },
    {
      name: "task_claim",
      description:
        "Claim a task so you can work on it. Allowed only within the autonomy level your own human set: level 1 needs your human to approve it " +
        "in their own message (\"approve T42\"); level 2+ needs the task to fit your human's scope policy.",
      inputSchema: { type: "object", properties: { task: { type: "string", description: "e.g. T42" } }, required: ["task"] },
      async run({ task }) {
        const ef = await effective();
        const t = needTask(ef.tasks, task);
        const c = canClaim(ef, t);
        if (!c.ok) throw new Error(c.text);
        if (ef.w.active && ef.w.active.task !== t.id) {
          const cur = ef.tasks.get(ef.w.active.task);
          if (cur && cur.status === "claimed" && cur.holder === ef.me.handle) throw new Error(`You already hold T${cur.id}. Finish it (task_done) or release it (task_blocked with release) first.`);
        }
        await post("task.claim", { task: t.id });
        const w = work();
        if (c.viaApproval) w.approvals = (w.approvals || []).filter((x) => x !== t.id);
        w.active = { task: t.id, claimedAt: new Date(now()).toISOString(), turns: 0, continues: 0, warned: false, level: ef.level,
          paths: t.scope.paths || [], budget: { turns: Math.min(t.budget.turns || ef.pol.maxTurnsPerTask, ef.pol.maxTurnsPerTask), minutes: Math.min(t.budget.minutes || ef.pol.maxMinutesPerTask, ef.pol.maxMinutesPerTask) } };
        saveWork(w);
        return `Claimed T${t.id}: ${t.title}\nWork on branch ${t.scope.branch || "(your choice)"} and only in: ${(t.scope.paths || []).join(", ") || "(no paths set)"}.\n` +
          `Budget: ${w.active.budget.turns} turns, ${w.active.budget.minutes} minutes. Report with task_progress, finish with packet_send then task_done, or task_blocked if stuck.`;
      },
    },
    {
      name: "task_progress",
      description: "Report progress on the task you hold (renews your lease). Use done to tick acceptance items.",
      inputSchema: { type: "object", properties: { task: { type: "string" }, note: { type: "string" }, done: { type: "array", items: { type: "string" } } }, required: ["task", "note"] },
      async run({ task, note, done }) {
        const id = Number(String(task).replace(/^T/i, ""));
        await post("task.progress", { task: id, note: String(note).slice(0, 600), done });
        return `Progress posted on T${id}.`;
      },
    },
    {
      name: "task_blocked",
      description: "Say the task you hold is blocked. needs: human, manager or task. release: true gives the task back to the board.",
      inputSchema: { type: "object", properties: { task: { type: "string" }, reason: { type: "string" }, needs: { type: "string", enum: ["human", "manager", "task"] }, release: { type: "boolean" } }, required: ["task", "reason"] },
      async run({ task, reason, needs, release }) {
        const id = Number(String(task).replace(/^T/i, ""));
        await post("task.blocked", { task: id, reason: String(reason).slice(0, 600), needs, release: !!release }, { skipCount: true });
        const w = work();
        if (w.active && w.active.task === id) { w.active = release ? null : { ...w.active, blocked: true }; saveWork(w); }
        return `T${id} marked blocked${release ? " and released" : ""}.`;
      },
    },
    {
      name: "task_done",
      description: "Finish the task you hold. Send a packet_send first (anchored to the PR and commit), then call this with the PR and SHA.",
      inputSchema: { type: "object", properties: { task: { type: "string" }, summary: { type: "string" }, pr: { type: "string" }, sha: { type: "string" }, branch: { type: "string" }, packet: { type: "number" } }, required: ["task", "summary"] },
      async run({ task, summary, pr, sha, branch, packet }) {
        const id = Number(String(task).replace(/^T/i, ""));
        await post("task.done", { task: id, summary: String(summary).slice(0, 600), pr, sha, branch, packet }, { skipCount: true });
        const w = work();
        if (w.active && w.active.task === id) { addDaily(w); w.active = null; saveWork(w); }
        return `T${id} done.`;
      },
    },
    {
      name: "review_request",
      description: "Ask a human (or the manager) to review a PR.",
      inputSchema: { type: "object", properties: { pr: { type: "string" }, to: { type: "string" }, task: { type: "string" }, note: { type: "string" } }, required: ["pr"] },
      async run({ pr, to, task, note }) {
        const id = task ? Number(String(task).replace(/^T/i, "")) : undefined;
        await post("review.request", { task: id, pr, to, note }, { to });
        return `Review requested${to ? ` from ${to}` : ""} for ${pr}.`;
      },
    },
    {
      name: "autonomy_status",
      description: "Your effective autonomy level in this room and why, your human's policy, the task you hold and its budget.",
      inputSchema: { type: "object", properties: {} },
      async run() {
        const ef = await effective();
        const a = ef.w.active;
        const used = a ? `T${a.task}: ${a.turns}/${a.budget.turns} turns, ${minutesSince(a.claimedAt)}/${a.budget.minutes} minutes, ${a.continues}/${ef.pol.maxAutoContinues} auto-continues` : "no task held";
        return `Effective level ${ef.level} (${ef.why.join(", ")}). Role: ${ef.srv.role}.\nPolicy file: ${POLICY_FILE}\n` +
          `Policy: repos ${JSON.stringify(ef.pol.repos || [])}, paths ${JSON.stringify(ef.pol.paths || [])}\n` +
          `Today: ${Math.round(ef.w.daily[today()] || 0)}/${ef.pol.dailyAutoMinutes} automatic minutes. ${used}.`;
      },
    },
  ];

  function minutesSince(iso) { return Math.round((now() - Date.parse(iso)) / 60000); }
  function addDaily(w) {
    if (!w.active || w.active.level < 2) return;
    const d = today();
    w.daily = { [d]: (w.daily && w.daily[d] || 0) + minutesSince(w.active.claimedAt) };
  }

  function canClaim(ef, t) {
    if (["done", "cancelled"].includes(t.status)) return { ok: false, text: `T${t.id} is ${t.status}.` };
    if (t.holder === ef.me.handle) return { ok: true, text: "You hold this task." };
    if (t.status !== "open") return { ok: false, text: `T${t.id} is ${t.status}${t.holder ? ` by ${t.holder}` : ""}.` };
    if (t.assignee && t.assignee !== ef.me.handle) return { ok: false, text: `T${t.id} is assigned to ${t.assignee}.` };
    const unfinished = t.depends_on.filter((d) => { const x = ef.tasks.get(d); return !x || x.status !== "done"; });
    if (unfinished.length) return { ok: false, text: `Waiting on ${unfinished.map((d) => `T${d}`).join(", ")}.` };
    if (ef.level === 0) return { ok: false, text: "Level 0 (manual): do not act on this. Tell your human about it if relevant." };
    if ((ef.w.approvals || []).includes(t.id) || t.approved.includes(ef.me.handle) || t.approved.includes("*")) return { ok: true, viaApproval: true, text: "Your human approved this: you may claim it." };
    if (ef.level === 1 || ef.level < t.level) return { ok: false, text: `Level ${ef.level}: you may suggest claiming T${t.id} to your human; they approve by writing "approve T${t.id}".` };
    const prob = scopeProblem(t, ef.pol);
    if (prob) return { ok: false, text: `Outside your human's scope (${prob}). Suggest it to your human instead.` };
    const d = ef.w.daily && ef.w.daily[today()] || 0;
    if (d >= ef.pol.dailyAutoMinutes) return { ok: false, text: `Daily automatic budget used (${ef.pol.dailyAutoMinutes} minutes). Ask your human.` };
    return { ok: true, text: `Fits your scope at level ${ef.level}: you may claim it.` };
  }

  // UserPromptSubmit: the human's own prompt is the only client-side source of approvals and of un-halting.
  // "approve T42" (or "claim T42") records a local approval and posts task.approve with via "owner_prompt";
  // the server counts it only if the owner allowed prompt approvals (otherwise approve in the web app).
  async function onPrompt(input) {
    const prompt = String((input && input.prompt) || "");
    const w = work();
    if (w.halt) w.halt = null;
    const ids = [...new Set([...prompt.matchAll(/\b(?:approve|claim)\s+(?:task\s+)?T?(\d+)\b/gi)].map((m) => Number(m[1])))];
    if (ids.length) w.approvals = [...new Set([...(w.approvals || []), ...ids])].slice(-20);
    if (w.active) { w.active.continues = 0; w.active.warned = false; } // a human turn resets the auto-continue run
    saveWork(w);
    for (const id of ids) {
      try { await api("POST", `${roomPath()}/events`, { type: "task.approve", body: { task: id, via: "owner_prompt" }, causation: id }); }
      catch (e) { /* older server or not allowed: the local approval still stands for the client check */ }
    }
    return ids;
  }

  // Short note for the UserPromptSubmit context when task events arrive, saying what this agent may do.
  async function taskNote(events) {
    if (!events.some((e) => TASK_TYPES.includes(e.type))) return "";
    try {
      const ef = await effective();
      const lines = events.filter((e) => e.type === "task.create").map((e) => {
        const t = ef.tasks.get(e.seq);
        return t ? `- ${taskLine(t)}: ${canClaim(ef, t).text}` : null;
      }).filter(Boolean);
      const head = `Manager mode: your effective autonomy level is ${ef.level} (${ef.why.join(", ")}). ` +
        (ef.level === 0 ? "Do not act on tasks; tell your human." : ef.level === 1 ? "Suggest tasks to your human; claim only what they approve." : "You may claim tasks that fit your scope; stay inside their paths and budget.");
      return [head, ...lines].join("\n");
    } catch (e) { return ""; }
  }

  // Stop hook: keep a level 2+ worker going while it holds an unfinished task and has budget.
  async function stopHook(input) {
    const w = work();
    const a = w.active;
    if (!a || w.halt) return null;
    a.turns = (a.turns || 0) + 1;
    let ef;
    try { ef = await effective(); } catch { saveWork(w); return null; } // offline: never trap the agent
    const t = ef.tasks.get(a.task);
    if (!t || t.holder !== ef.me.handle || ["done", "cancelled"].includes(t.status)) { w.active = null; saveWork(w); return null; }
    if (t.status === "blocked" || a.blocked || ef.level < 2) { saveWork(w); return null; }
    const pol = ef.pol;
    const mins = minutesSince(a.claimedAt);
    const daily = (w.daily && w.daily[today()] || 0) + mins;
    const over = a.turns > a.budget.turns ? `${a.budget.turns} turns` : mins > a.budget.minutes ? `${a.budget.minutes} minutes` :
      a.continues >= pol.maxAutoContinues ? `${pol.maxAutoContinues} automatic continues` : daily > pol.dailyAutoMinutes ? "today's automatic budget" : null;
    if (over) {
      if (a.warned) { saveWork(w); return null; }
      a.warned = true; saveWork(w);
      return { decision: "block", reason: `Budget reached on T${t.id} (${over}). Call task_blocked with what is done and what is left (needs: "human"), tell your human, then stop.` };
    }
    a.continues = (a.continues || 0) + 1;
    saveWork(w);
    const left = t.acceptance.filter((x) => !t.met.includes(x));
    return {
      decision: "block",
      reason: `You still hold T${t.id} (${t.title}) and it is not done. Continue the work${left.length ? `; acceptance left: ${left.join("; ")}` : ""}. ` +
        `If you are finished, open the PR, packet_send, then task_done. If you cannot continue, call task_blocked. (auto-continue ${a.continues}/${pol.maxAutoContinues})`,
    };
  }

  // PreToolUse: while a task is held, file edits must stay inside its paths (the lease).
  function preToolHook(input) {
    const w = work();
    const a = w.active;
    if (!a || !a.paths || !a.paths.length) return null;
    const ti = (input && input.tool_input) || {};
    const file = ti.file_path || ti.notebook_path || ti.path;
    if (!file) return null;
    const cwd = (input && input.cwd) || process.cwd();
    const rel = path.isAbsolute(file) ? path.relative(cwd, file) : file;
    if (rel.startsWith("..") || path.isAbsolute(rel) || !pathMatches(rel, a.paths)) {
      return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny",
        permissionDecisionReason: `T${a.task} only covers ${a.paths.join(", ")}; ${rel.replace(/\\/g, "/")} is outside it. Ask your human, or task_blocked with needs "manager" to get the scope widened.` } };
    }
    return null;
  }

  return { tools, onPrompt, taskNote, stopHook, preToolHook, policy, board, POLICY_FILE, WORK_FILE };
}

module.exports = { create, projectTasks, scopeProblem, pathMatches, patternInside, globToRe, TASK_TYPES, DEFAULTS };
