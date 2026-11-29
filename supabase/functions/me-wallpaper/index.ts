// me (persönliche App): automatischer Handy-Hintergrund.
// GET    ?id=…&t=…            -> liefert das passende Bild (für MacroDroid/Tasker)
// POST   ?id=…&t=…&v=g70      -> App lädt eine vorgerenderte Variante hoch (Body: image/jpeg)
// DELETE ?id=…&t=…            -> löscht Bilder und Gerät
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS", "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const VARIANTS = new Set(["storm", ...Array.from({ length: 11 }, (_, i) => "g" + i * 10)]);
const BUCKET = "me-wallpapers";

async function sha256(s: string) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function berlinNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = new URL(req.url);
  const id = url.searchParams.get("id") || "", t = url.searchParams.get("t") || "";
  if (!/^[0-9a-f-]{36}$/.test(id) || !t) return json({ error: "bad request" }, 400);
  const svc = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: dev } = await svc.from("me_walls").select("id, token_hash, glow, glow_date").eq("id", id).maybeSingle();
  if (!dev || dev.token_hash !== await sha256(t)) return json({ error: "forbidden" }, 403);

  if (req.method === "POST") {
    const v = url.searchParams.get("v") || "";
    if (!VARIANTS.has(v)) return json({ error: "bad variant" }, 400);
    const body = new Uint8Array(await req.arrayBuffer());
    if (body.length < 1000 || body.length > 3 * 1024 * 1024 || body[0] !== 0xff || body[1] !== 0xd8) return json({ error: "bad image" }, 400);
    const { error } = await svc.storage.from(BUCKET).upload(`${id}/${v}.jpg`, body, { contentType: "image/jpeg", upsert: true });
    return error ? json({ error: error.message }, 500) : json({ ok: true });
  }

  if (req.method === "DELETE") {
    await svc.storage.from(BUCKET).remove([...VARIANTS].map(v => `${id}/${v}.jpg`));
    await svc.from("me_walls").delete().eq("id", id);
    return json({ ok: true });
  }

  // GET: passende Variante
  const now = berlinNow();
  const g = dev.glow_date === now.date ? (dev.glow ?? 0) : 0;
  const v = g < 0.25 && now.hour >= 15 ? "storm" : "g" + Math.floor(g * 10 + 1e-6) * 10;
  const { data: file, error } = await svc.storage.from(BUCKET).download(`${id}/${v}.jpg`);
  if (error || !file) return json({ error: "no image yet" }, 404);
  return new Response(file, { headers: { ...CORS, "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Me-Variant": v } });
});
