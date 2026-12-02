const { requireUser, json, body, postMessage, postNudge, users } = require("./_lib");

// POST { text, steer }            -> chat or steering message
// POST { nudge: true, to?, text? } -> nudge `to` (a person's name; omit for everyone else)
module.exports = async (req, res) => {
  if (req.method !== "POST") return json(res, 405, { error: "method" });
  const me = requireUser(req, res);
  if (!me) return;
  const { text, steer, nudge, to } = body(req);
  const t = String(text || "").trim();
  if (t.length > 20000) return json(res, 400, { error: "too long" });
  try {
    if (nudge) {
      const target = to ? String(to) : null;
      if (target && !Object.hasOwn(users(), target)) return json(res, 400, { error: "unknown person" });
      return json(res, 200, { message: await postNudge(me, target, t) });
    }
    if (!t) return json(res, 400, { error: "empty" });
    json(res, 200, { message: await postMessage(me, t, steer !== false) });
  } catch (e) {
    json(res, 502, { error: "github", detail: e.message });
  }
};
