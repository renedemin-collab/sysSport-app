// Sends web push notifications for a new chat message to everyone allowed in that channel (except the sender).
// Called by a database trigger (header x-maint = internal ingest secret).
import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import webpush from "npm:web-push@3.6.7";

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: ok } = await svc.rpc("verify_ingest_secret", { s: req.headers.get("x-maint") || "" });
  if (ok !== true) return json({ error: "forbidden" }, 403);
  const { message_id } = await req.json().catch(() => ({}));
  const { data: msg } = await svc.from("chat_messages").select("id, channel, user_id, user_name, body").eq("id", message_id).maybeSingle();
  if (!msg) return json({ error: "not found" }, 404);
  const { data: ch } = await svc.from("chat_channels").select("id, name, area").eq("id", msg.channel).maybeSingle();
  const { data: people } = await svc.from("profiles").select("id, role, areas, active").eq("active", true);
  const allowed = (people || []).filter(p => p.id !== msg.user_id && (p.role === "admin" || !ch?.area || (p.areas || []).includes(ch.area))).map(p => p.id);
  if (!allowed.length) return json({ sent: 0 });
  const { data: subs } = await svc.from("push_subscriptions").select("endpoint, p256dh, auth, user_id").in("user_id", allowed);
  const { data: v } = await svc.rpc("get_vapid");
  webpush.setVapidDetails("mailto:noreply@syssport-trainer.app", (v as any).pub, (v as any).priv);
  const payload = JSON.stringify({
    title: "# " + (ch?.name || msg.channel) + " · " + msg.user_name,
    body: String(msg.body).slice(0, 180),
    url: "./#chat/" + msg.channel,
    tag: "chat-" + msg.channel,
  });
  let sent = 0;
  await Promise.all((subs || []).map(async (s) => {
    try { await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600 }); sent++; }
    catch (e) { const code = (e as any)?.statusCode; if (code === 404 || code === 410) await svc.from("push_subscriptions").delete().eq("endpoint", s.endpoint); }
  }));
  return json({ sent, total: (subs || []).length });
});
