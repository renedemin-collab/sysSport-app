// Proxy between the trainer app and Home Assistant. The HA token never leaves the server.
// App calls (user JWT, active trainer): only entities listed in app_settings "ha_config" can be read or changed.
// Maintenance calls (header x-maint = internal ingest secret): read-only discovery of entity ids.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-maint",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

// Read per request so a newly saved secret is used without redeploying.
const haUrl = () => (Deno.env.get("HA_URL") || "https://fighter-for-personality.de").replace(/\/$/, "");
// Secret name is matched case-insensitively (HA_TOKEN, Ha_token, ...).
const haToken = () => { const env = Deno.env.toObject(); const k = Object.keys(env).find(x => x.toLowerCase() === "ha_token"); return (k ? env[k] : "").trim(); };
async function ha(path: string, init: RequestInit = {}) {
  const HA_TOKEN = haToken();
  const r = await fetch(haUrl() + path, { ...init, headers: { Authorization: "Bearer " + HA_TOKEN, "Content-Type": "application/json", ...(init.headers || {}) } });
  const text = await r.text();
  let body: unknown = text; try { body = JSON.parse(text); } catch { /* keep text */ }
  return { ok: r.ok, status: r.status, body };
}
type Cfg = { entities?: string[] };
// Read a dashboard config over the HA websocket API (read-only).
function lovelaceConfig(urlPath: string | null): Promise<Record<string, unknown>> {
  const wsUrl = haUrl().replace(/^http/, "ws") + "/api/websocket";
  return new Promise((resolve) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { try { ws.close(); } catch { /* */ } resolve({ error: "timeout" }); }, 15000);
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: haToken() }));
      else if (m.type === "auth_ok") ws.send(JSON.stringify({ id: 1, type: urlPath === "__list__" ? "lovelace/dashboards/list" : "lovelace/config", ...(urlPath === "__list__" ? {} : { url_path: urlPath }) }));
      else if (m.type === "auth_invalid") { clearTimeout(timer); ws.close(); resolve({ error: "auth_invalid" }); }
      else if (m.type === "result") { clearTimeout(timer); ws.close(); resolve(m.success ? { result: m.result } : { error: JSON.stringify(m.error) }); }
    };
    ws.onerror = () => { clearTimeout(timer); resolve({ error: "ws_error" }); };
  });
}
type Card = Record<string, any>;
function walk(node: any, out: Card[]) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { node.forEach(n => walk(n, out)); return; }
  if (node.type) out.push(node);
  for (const k of ["sections", "cards", "card"]) if (node[k]) walk(node[k], out);
}
const ROBOT_SERVICES = new Set(["script.turn_on", "button.press", "vacuum.start"]);
/* Build the app's check configuration from the trainer dashboard (view "haupttrainer"). */
async function buildConfig(prev: Record<string, any>) {
  const r = await lovelaceConfig(Deno.env.get("HA_DASHBOARD") || "trainer-check");
  if (r.error) throw new Error("Dashboard nicht lesbar: " + r.error);
  const views: Card[] = ((r.result as any)?.views) || [];
  const view = views.find(v => v.path === "haupttrainer") || views.find(v => JSON.stringify(v).includes("trainer_im_dienst"));
  if (!view) throw new Error("Ansicht Haupttrainer nicht gefunden");
  const cards: Card[] = []; walk(view, cards);
  const checks: any[] = [], tasks: any[] = [], robots: any[] = [], hints: any[] = [];
  let dienst = "", done = "", fensterHinweis = "";
  for (const c of cards) {
    const content = typeof c.content === "string" ? c.content : "";
    const chk = content.match(/states\('(sensor\.check_[a-z0-9_]+)'\)/);
    if (c.type === "markdown" && chk) {
      const lab = content.match(/##\s*🟢\s*([^\n{]+)/);
      checks.push({ id: chk[1], label: (lab ? lab[1] : chk[1]).trim() }); continue;
    }
    const dn = content.match(/is_state\('(binary_sensor\.feierabend_[a-z0-9_]+)'/);
    if (c.type === "markdown" && dn) { done = dn[1]; continue; }
    if (c.type === "markdown" && /^\s*🪟/.test(content)) { fensterHinweis = content.replace(/\*\*/g, "").replace(/^\s*🪟\s*/, "").trim(); continue; }
    if (c.type === "markdown" && Array.isArray(c.visibility) && c.visibility[0]?.entity?.startsWith("binary_sensor.") && c.visibility[0]?.state === "on") {
      hints.push({ id: c.visibility[0].entity, text: content.replace(/^#+\s*/, "").trim() }); continue;
    }
    const ta = c.tap_action || {};
    if (c.entity === "input_select.trainer_im_dienst" || (c.type === "tile" && /dienst/i.test(c.name || "") && String(c.entity || "").startsWith("input_select."))) { dienst = c.entity; continue; }
    if (String(c.entity || "").startsWith("input_select.") && /select_next|select_option/.test(ta.perform_action || "")) {
      if (!tasks.some(t => t.id === c.entity)) tasks.push({ id: c.entity, label: c.name || c.entity }); continue;
    }
    if (ROBOT_SERVICES.has(ta.perform_action) && ta.target?.entity_id) {
      const id = Array.isArray(ta.target.entity_id) ? ta.target.entity_id[0] : ta.target.entity_id;
      robots.push({ id, label: c.name || id, service: ta.perform_action, confirm: ta.confirmation?.text || "" });
    }
  }
  if (!dienst || !tasks.length) throw new Error("Aufgaben oder Dienst-Auswahl im Dashboard nicht gefunden");
  // Robot water/mop hints come from a template card; keep the ones configured before and add dashboard hints.
  const keep = (prev.hints || []).filter((h: any) => !hints.some(x => x.id === h.id));
  const allHints = [...keep, ...hints];
  const entities = [...new Set([dienst, done, ...checks.map(x => x.id), ...tasks.map(x => x.id), ...robots.map(x => x.id), ...allHints.map((x: any) => x.id)].filter(Boolean))];
  return { dienst, done, checks, fensterHinweis, tasks, hints: allHints, robots, entities, syncedAt: new Date().toISOString() };
}


Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  let body: { action?: string; entity?: string; service?: string; data?: Record<string, unknown>; domains?: string[] } = {};
  try { body = await req.json(); } catch { /* empty */ }

  const maint = req.headers.get("x-maint");
  let isMaint = false, user: { id: string; name: string } | null = null;
  if (maint) {
    const { data } = await svc.rpc("verify_ingest_secret", { s: maint });
    isMaint = data === true;
    if (!isMaint) return json({ error: "forbidden" }, 403);
  } else {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: who } = await svc.auth.getUser(token);
    if (!who?.user) return json({ error: "Nicht angemeldet" }, 401);
    const { data: p } = await svc.from("profiles").select("id, name, active").eq("id", who.user.id).maybeSingle();
    if (!p?.active) return json({ error: "Keine Berechtigung" }, 403);
    user = { id: p.id, name: p.name };
  }
  if (body.action === "envnames" && isMaint) {
    // Names only (never values) of custom secrets, to diagnose a misspelled secret name.
    const names = Object.keys(Deno.env.toObject()).filter(k => !/^(SUPABASE_|SB_|DENO_|PATH$|HOME$|HOSTNAME$)/.test(k));
    return json({ names });
  }
  if (!haToken()) return json({ error: "HA_TOKEN fehlt", hasToken: false }, 503);

  if (body.action === "ping") {
    const r = await ha("/api/");
    return json({ hasToken: true, ok: r.ok, status: r.status, body: r.ok ? r.body : String(r.body).slice(0, 200) });
  }
  if (body.action === "discover" && isMaint) {
    const r = await ha("/api/states");
    if (!r.ok) return json({ error: "HA " + r.status, body: String(r.body).slice(0, 300) }, 502);
    const doms = body.domains && body.domains.length ? body.domains : ["todo", "input_boolean", "input_select", "binary_sensor", "sensor", "button", "script", "vacuum", "input_button", "light"];
    const list = (r.body as Array<{ entity_id: string; state: string; attributes: Record<string, unknown> }>)
      .filter(s => doms.includes(s.entity_id.split(".")[0]))
      .map(s => ({ id: s.entity_id, state: String(s.state).slice(0, 80), name: s.attributes?.friendly_name || "", options: s.attributes?.options || undefined }));
    return json({ count: list.length, list });
  }
  if (body.action === "lovelace" && isMaint) {
    return json(await lovelaceConfig(body.entity ? (body.entity === "default" ? null : String(body.entity)) : "__list__"));
  }
  if (body.action === "todo_items" && (isMaint || user)) {
    const ent = String(body.entity || "");
    const r = await ha("/api/services/todo/get_items?return_response", { method: "POST", body: JSON.stringify({ entity_id: ent }) });
    return json(r.ok ? r.body : { error: "HA " + r.status, body: String(r.body).slice(0, 300) }, r.ok ? 200 : 502);
  }

  if (body.action === "sync_config") {
    if (!isMaint) {
      const { data: me } = await svc.from("profiles").select("role, active").eq("id", user!.id).maybeSingle();
      if (!me || me.role !== "admin") return json({ error: "Keine Berechtigung" }, 403);
    }
    const { data: row } = await svc.from("app_settings").select("value").eq("key", "ha_config").maybeSingle();
    let prev: Record<string, any> = {}; try { prev = JSON.parse(row?.value || "{}"); } catch { /* */ }
    try {
      const next = await buildConfig(prev);
      await svc.from("app_settings").upsert({ key: "ha_config", value: JSON.stringify(next) });
      return json({ ok: true, tasks: next.tasks.length, checks: next.checks.length, robots: next.robots.length, hints: next.hints.length });
    } catch (e) { return json({ error: String((e as Error).message || e) }, 502); }
  }
  // App actions: restricted to the configured allowlist
  const { data: cfgRow } = await svc.from("app_settings").select("value").eq("key", "ha_config").maybeSingle();
  let cfg: Cfg = {}; try { cfg = JSON.parse(cfgRow?.value || "{}"); } catch { /* none */ }
  const allowed = new Set(cfg.entities || []);
  if (body.action === "states") {
    const out: Record<string, unknown> = {};
    await Promise.all([...allowed].map(async (id) => {
      const r = await ha("/api/states/" + encodeURIComponent(id));
      if (r.ok) { const s = r.body as { state: string; attributes: Record<string, unknown>; last_changed: string };
        out[id] = { state: s.state, attrs: s.attributes, changed: s.last_changed }; }
    }));
    return json({ states: out, user: user?.name });
  }
  if (body.action === "call") {
    const ent = String(body.entity || ""), svcName = String(body.service || "");
    if (!allowed.has(ent)) return json({ error: "Nicht freigegeben" }, 403);
    const okSvc = /^(input_boolean\.(turn_on|turn_off|toggle)|input_select\.select_option|button\.press|input_button\.press|script\.turn_on|vacuum\.start|todo\.update_item)$/;
    if (!okSvc.test(svcName)) return json({ error: "Aktion nicht erlaubt" }, 403);
    const [domain, service] = svcName.split(".");
    const data = { ...(body.data || {}), entity_id: ent };
    const r = await ha(`/api/services/${domain}/${service}`, { method: "POST", body: JSON.stringify(data) });
    return json(r.ok ? { ok: true } : { error: "HA " + r.status }, r.ok ? 200 : 502);
  }
  return json({ error: "Unbekannte Aktion" }, 400);
});
