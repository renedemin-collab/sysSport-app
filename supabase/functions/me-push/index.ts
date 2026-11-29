// me: Erinnerungen per Web-Push.
// - eigenes me: Rücken-Erinnerung an die übergebenen Geräte (me_devices), Aufruf von private.me_reminders()
// - Klienten: Erinnerung zu ihren gewählten Uhrzeiten (me_client_push), Aufruf von private.me_client_reminders()
// Beide per pg_cron, Header x-maint = internes Ingest-Secret.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const TEXTS: Record<string, string> = {
  "09:30": "Guten Morgen! Kurz an den Rücken denken – wie fühlt er sich an?",
  "11:15": "Rücken-Pause: aufstehen, strecken, kurz bewegen.",
  "13:30": "Nach dem Mittag: einmal durchstrecken und Rücken checken.",
  "16:00": "Letzte Rücken-Runde für heute – noch nicht top?",
};

// Text für Klienten je nach Tageszeit; mit Modul ADHS werden Termine genannt (tagsüber heute, abends morgen/übermorgen)
type T = { client_id: string; day: string; time: string | null; title: string };
const tline = (ts: T[]) => ts.map(t => (t.time ? t.time + " " : "") + t.title).join(", ");
function clientText(slot: string, today: T[] = [], tomorrow: T[] = [], after: T[] = []) {
  const h = parseInt(slot.slice(0, 2), 10) || 0;
  if (h >= 19 && (tomorrow.length || after.length)) {
    const parts = [tomorrow.length ? `Morgen: ${tline(tomorrow)}.` : "", after.length ? `Übermorgen: ${tline(after)}.` : ""].filter(Boolean).join(" ");
    return { title: "me · Achtung, das steht an", body: `${parts} Zeit für deinen Tagesabschluss 🌙` };
  }
  if (h < 19 && today.length) return { title: "me · Denk dran", body: `Heute: ${tline(today)}. Und kurz eintragen, wie es dir geht.` };
  if (h >= 19) return { title: "me · Tagesabschluss", body: "Zeit für deinen Tagesabschluss 🌙 Was ist dir heute gut gelungen?" };
  if (h < 11) return { title: "me", body: "Guten Morgen! Wie startest du in den Tag? Trag kurz ein, wie es dir geht." };
  if (h < 15) return { title: "me", body: "Kurzer Check: Wie läuft dein Tag bisher? Denk auch an deine Routinen." };
  return { title: "me", body: "Wie geht's dir gerade? Ein paar Sekunden für dich – bewerte deinen Tag." };
}

Deno.serve(async (req) => {
  const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: ok } = await svc.rpc("verify_ingest_secret", { s: req.headers.get("x-maint") || "" });
  if (ok !== true) return json({ error: "forbidden" }, 403);
  const body = await req.json().catch(() => ({}));
  const { data: v } = await svc.rpc("get_vapid");
  webpush.setVapidDetails("mailto:noreply@syssport-trainer.app", (v as any).pub, (v as any).priv);
  let sent = 0;

  if (body.kind === "client") {
    const rows: { id: string; slot: string }[] = Array.isArray(body.rows) ? body.rows : [];
    if (!rows.length) return json({ sent: 0 });
    const { data: devs } = await svc.from("me_client_push").select("id, client_id, endpoint, p256dh, auth, me_clients(adhs)").in("id", rows.map(r => r.id));
    // Termine (nur Klienten mit Modul ADHS) für heute, morgen, übermorgen – Berliner Datum
    const ymd = (add: number) => new Date(Date.now() + add * 864e5).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
    const days = [ymd(0), ymd(1), ymd(2)];
    const adhsIds = [...new Set((devs || []).filter((d: any) => d.me_clients?.adhs).map((d: any) => d.client_id))];
    const { data: tms } = adhsIds.length
      ? await svc.from("me_client_termine").select("client_id, day, time, title").in("client_id", adhsIds).in("day", days).eq("done", false).order("time", { nullsFirst: false })
      : { data: [] as T[] };
    await Promise.all((devs || []).map(async (d: any) => {
      const slot = rows.find(r => r.id === d.id)?.slot || "12:00";
      const mine = ((tms || []) as T[]).filter(t => t.client_id === d.client_id);
      const payload = JSON.stringify({ ...clientText(slot, mine.filter(t => t.day === days[0]), mine.filter(t => t.day === days[1]), mine.filter(t => t.day === days[2])), tag: "me-client" });
      try { await webpush.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload, { TTL: 1800, urgency: "high" }); sent++; }
      catch (e) { const code = (e as any)?.statusCode; if (code === 404 || code === 410) await svc.from("me_client_push").delete().eq("id", d.id); }
    }));
    return json({ sent, total: (devs || []).length });
  }

  const { ids, slot } = body;
  if (!Array.isArray(ids) || !ids.length) return json({ sent: 0 });
  const { data: devs } = await svc.from("me_devices").select("id, endpoint, p256dh, auth").in("id", ids);
  const payload = JSON.stringify({ title: "me · Rücken", body: TEXTS[slot] || "Wie geht's deinem Rücken?", tag: "me-ruecken" });
  await Promise.all((devs || []).map(async (d) => {
    try { await webpush.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, payload, { TTL: 1800, urgency: "high" }); sent++; }
    catch (e) { const code = (e as any)?.statusCode; if (code === 404 || code === 410) await svc.from("me_devices").delete().eq("id", d.id); }
  }));
  return json({ sent, total: (devs || []).length });
});
