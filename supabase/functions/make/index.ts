// Admin-only overview of the Make scenarios: last run, status, recent errors.
// Needs a Make API token (scope scenarios:read) stored as Edge Function secret "MAKE_TOKEN" (name is matched case-insensitively).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const MAKE_API = "https://eu2.make.com/api/v2";
const TEAM_ID = 2884947;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const makeToken = () => {
  const env = Deno.env.toObject();
  const k = Object.keys(env).find((x) => x.toLowerCase() === "make_token");
  return k ? env[k].trim() : "";
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Nicht angemeldet" }, 401);
  const { data: who } = await svc.auth.getUser(token);
  if (!who?.user) return json({ error: "Nicht angemeldet" }, 401);
  const { data: me } = await svc.from("profiles").select("role, active").eq("id", who.user.id).maybeSingle();
  if (!me || !me.active || me.role !== "admin") return json({ error: "Keine Berechtigung" }, 403);

  const mk = makeToken();
  if (!mk) return json({ error: "no_token" });
  const get = async (path: string) => {
    const r = await fetch(MAKE_API + path, { headers: { Authorization: "Token " + mk } });
    if (!r.ok) throw new Error(r.status === 401 || r.status === 403 ? "token" : "make " + r.status);
    return r.json();
  };
  try {
    const list = await get("/scenarios?teamId=" + TEAM_ID + "&pg[limit]=200");
    const scen = (list.scenarios || []).filter((s: any) => s.isActive || s.isPaused);
    const since = Date.now() - 7 * 864e5;
    const out = await Promise.all(scen.map(async (s: any) => {
      let logs: any[] = [];
      try { logs = (await get("/scenarios/" + s.id + "/logs?pg[limit]=25&pg[sortDir]=desc")).scenarioLogs || []; } catch { /* keep empty */ }
      const runs = logs.filter((l) => typeof l.status === "number" && l.status > 0);
      const last = runs[0];
      const errs = runs.filter((l) => l.status === 3);
      const recentErr = errs.filter((l) => Date.parse(l.timestamp) >= since);
      const lastErr = errs[0];
      const sched = s.scheduling || {};
      return {
        id: s.id, name: s.name, active: !!s.isActive, paused: !!s.isPaused, invalid: !!s.isinvalid,
        dlq: s.dlqCount || 0, next: s.nextExec || null, sched: sched.type || "",
        lastRun: last ? last.timestamp : null, lastStatus: last ? last.status : null,
        errors7d: recentErr.length,
        lastError: lastErr ? { at: lastErr.timestamp, msg: String(lastErr.error?.message || lastErr.error?.name || "Fehler").slice(0, 300) } : null,
      };
    }));
    // Problems first, then by name
    const rank = (x: any) => (x.invalid || x.paused || x.lastStatus === 3) ? 0 : x.errors7d ? 1 : 2;
    out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, "de"));
    return json({ at: new Date().toISOString(), scenarios: out });
  } catch (e) {
    return json({ error: String((e as Error).message) === "token" ? "bad_token" : "Make nicht erreichbar" });
  }
});
