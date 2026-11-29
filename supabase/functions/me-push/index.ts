// me (persönliche App): schickt die Rücken-Erinnerung an die übergebenen Geräte.
// Aufgerufen von private.me_reminders() per pg_cron (Header x-maint = internes Ingest-Secret).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const TEXTS: Record<string, string> = {
  "09:30": "Guten Morgen! Kurz an den Rücken denken – wie fühlt er sich an?",
  "11:15": "Rücken-Pause: aufstehen, strecken, kurz bewegen.",
  "13:30": "Nach dem Mittag: einmal durchstrecken und Rücken checken.",
  "16:00": "Letzte Rücken-Runde für heute – noch nicht top?",
};

Deno.serve(async (req) => {
  const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: ok } = await svc.rpc("verify_ingest_secret", { s: req.headers.get("x-maint") || "" });
  if (ok !== true) return json({ error: "forbidden" }, 403);
  const { ids, slot } = await req.json().catch(() => ({}));
  if (!Array.isArray(ids) || !ids.length) return json({ sent: 0 });
  const { data: devs } = await svc.from("me_devices").select("id, endpoint, p256dh, auth").in("id", ids);
  const { data: v } = await svc.rpc("get_vapid");
  webpush.setVapidDetails("mailto:noreply@syssport-trainer.app", (v as any).pub, (v as any).priv);
  const payload = JSON.stringify({ title: "me · Rücken", body: TEXTS[slot] || "Wie geht's deinem Rücken?", tag: "me-ruecken" });
  let sent = 0;
  await Promise.all((devs || []).map(async (d) => {
    try { await webpush.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload, { TTL: 1800, urgency: "high" }); sent++; }
    catch (e) { const code = (e as any)?.statusCode; if (code === 404 || code === 410) await svc.from("me_devices").delete().eq("id", d.id); }
  }));
  return json({ sent, total: (devs || []).length });
});
