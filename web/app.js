/* sysSport Trainer App
   Data flow: Make pushes Virtuagym / HubSpot / Google Calendar snapshots into Supabase (table "snapshots").
   This app only reads from Supabase; every row is protected by Row Level Security (active trainers only). */
(() => {
"use strict";
const TZ = "Europe/Berlin";
const cfg = window.APP_CONFIG;
const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, storageKey: "syssport-auth" }
});

const HUBSPOT_PORTAL = "26748921";
const DEAL_STAGES = { "5393823959": ["In Durchführung", "live"], "5381690591": ["Termin bestätigt", "ok"],
  "5381716172": ["Angebot angenommen", "ok"], "128535245": ["Angebot raus", "soon"], "128535244": ["Anfrage", "muted"] };
const LEAD = {
  "Probeterim vereinbart": ["Termin vereinbart", "soon"], "Probetraining absolviert": ["Absolviert", "ok"],
  "Abgesagt": ["Abgesagt", "muted"], "Nicht erschienen": ["Nicht erschienen", "warn"],
  "ATTEMPTED_TO_CONTACT": ["Mail nach Probetraining", "ok"], "UNQUALIFIED": ["Nicht qualifiziert", "muted"],
  "Vertrag zugesendet": ["Vertrag zugesendet", "live"], "Kontakt verloren": ["Kontakt verloren", "muted"],
  "Kunde geworden": ["Kunde geworden", "live"], "BAD_TIMING": ["Später vielleicht", "muted"],
  "NEW": ["Neu", "soon"], "OPEN": ["Offen", "soon"], "CONNECTED": ["Kontakt aufgenommen", "ok"],
  "IN_PROGRESS": ["In Bearbeitung", "ok"], "OPEN_DEAL": ["Offener Deal", "ok"]
};
const ZE = { timetrack: "Timetrack", crewmaster: "Crewmeister" };

const state = {
  authDraft: null, session: null, me: null, route: "heute", authMode: "login", authBusy: false, authMsg: null,
  snaps: {}, links: [], docs: [], settings: {}, loading: true, err: null,
  team: [], infos: [], colors: [], prep: {}, colorOpen: null, ha: { states: null, loading: false, err: null, at: 0, pending: {} }, putz: { states: null, loading: false, err: null, at: 0, pending: {} }, gymTab: "check", chat: { channels: [], msgs: [], reads: {}, open: null, loaded: false, sending: false, push: null }, att: {}, drafts: {}, attEdit: {}, attPick: {}, saving: {}, preview: false, haOpen: false, open: new Set(), dayFilter: "alle", trainer: lsGet("syssport-tr") || "alle", wsTrainer: lsGet("syssport-wstr") || "alle", probeTab: "an", wsTab: "termine", iw: { courses: [], students: [], marks: [], loaded: false, open: null, sess: null, day: null }, docQ: "", docCat: "Alle",
  admin: { profiles: [], invites: [], loaded: false, lastCode: null }, confirmDel: null, busy: {}
};

/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
const fDay = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, weekday: "short", day: "2-digit", month: "2-digit" });
const fDayLong = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, weekday: "long", day: "numeric", month: "long" });
const fTime = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
const fKey = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
const dayKey = ts => fKey.format(new Date(ts));
const todayKey = () => dayKey(Date.now());
const addDaysKey = (key, n) => { const d = new Date(key + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const keyLabel = key => { const t = todayKey(); if (key === t) return "Heute"; if (key === addDaysKey(t, 1)) return "Morgen"; if (key === addDaysKey(t, -1)) return "Gestern"; return fDay.format(new Date(key + "T12:00:00Z")); };
function ago(ts) {
  if (!ts) return "–";
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return "gerade eben"; if (m < 60) return "vor " + m + " Min.";
  const hh = Math.round(m / 60); if (hh < 24) return "vor " + hh + " Std.";
  return fDay.format(new Date(ts)) + " " + fTime.format(new Date(ts));
}
let toastT;
function toast(msg) { const t = $("#toast"); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2800); }
const safeUrl = u => typeof u === "string" && /^https:\/\//i.test(u.trim()) ? u.trim() : null;
const realAdmin = () => !!(state.me && state.me.role === "admin" && state.me.active);
// In "Ansicht als Trainer" the admin sees exactly what trainers see (the database still knows the real role).
const isAdmin = () => realAdmin() && !state.preview;
/* App areas a trainer may see; set per trainer by the admin. Admins see everything (except in trainer preview). */
const AREAS = [["training", "Training"], ["schulen", "Schulen"], ["probe", "Probe"], ["check", "Feierabend-Check"], ["putzen", "Putzen"]];
const DEFAULT_AREAS = ["training", "schulen", "probe", "check"];
const hasArea = a => isAdmin() || ((state.me && state.me.areas) || DEFAULT_AREAS).includes(a);
const parseMaybe = v => { if (typeof v !== "string") return v; try { return JSON.parse(v); } catch { return null; } };
function fmtSize(n) { if (!n) return ""; if (n < 1024 * 1024) return Math.round(n / 1024) + " KB"; return (n / 1024 / 1024).toFixed(1).replace(".", ",") + " MB"; }
function newCode() { const a = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; return Array.from(crypto.getRandomValues(new Uint8Array(6)), x => a[x % a.length]).join(""); }

/* ---------- shaping of synced data ---------- */
function lsGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch {} }
/* Trainer filter (chips): "Alle", "Meine" (own first name) and every trainer name in the list. Choice is remembered per device. */
const normName = x => String(x || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const myFirst = () => normName((state.me && state.me.name) || "").trim().split(/\s+/)[0];
const isMine = name => { const f = myFirst(); return !!f && normName(name).split(/[\s,&/+]+/).includes(f); };
function trainerChips(names, key, lsKey) {
  let cur = state[key];
  if (cur !== "alle" && cur !== "meine" && !names.includes(cur)) cur = "alle";
  const opts = [["alle", "Alle Trainer"], ...(names.some(isMine) ? [["meine", "Nur meine"]] : []), ...names.map(n => [n, n])];
  return h("div", { class: "chips", role: "group", "aria-label": "Nach Trainer filtern", style: "margin-top:8px" },
    opts.map(([k, l]) => h("button", { class: "chip", type: "button", "aria-pressed": cur === k ? "true" : "false",
      onclick: () => { state[key] = k; lsSet(lsKey, k); paint(); } }, l)));
}
function trainerMatch(key, names) {
  const cur = state[key];
  if (cur === "alle") return () => true;
  if (cur === "meine") return list => list.some(isMine);
  if (!names.includes(cur)) return () => true;
  return list => list.includes(cur);
}
function kurse() {
  const s = state.snaps.kurse; if (!s) return null;
  const j = parseMaybe(s.data) || {};
  const evs = (j.data && j.data.events) || j.events || (Array.isArray(j) ? j : []);
  return evs.filter(e => e && !e.deleted).map(e => {
    const name = (e.activity && e.activity.activity_name) || "Kurs";
    const trial = /probetraining/i.test(name);
    const staff = (e.staff && e.staff.staff_name) || "";
    const people = [];
    for (const p of e.participants || []) if (!p.deleted) people.push({ n: String(p.name || "").replace(/\s+/g, " ").trim(), p: !!p.presence, g: false });
    for (const g of e.guests || []) if (!g.deleted) people.push({ n: String(g.name || "").replace(/\s+/g, " ").trim(), p: !!g.presence, g: true });
    return { id: String(e.event_id), s: Number(e.datetime_start), e: Number(e.datetime_end), name, trial,
      trainer: trial ? "" : staff, variant: trial ? staff : "", cap: e.capacity || 0, left: Math.max(0, e.spots_left || 0),
      loc: (e.location && e.location.location_name) || "", people,
      track: !!e.track_participants_presence, conf: !!e.participants_presence_confirmed };
  }).filter(e => e.s).sort((a, b) => a.s - b.s);
}
function trials() {
  const s = state.snaps.probe; if (!s) return null;
  const j = parseMaybe(s.data) || {};
  return (j.results || []).map(r => {
    const p = r.properties || {};
    return { id: String(r.id), name: [p.firstname, p.lastname].filter(Boolean).join(" ").trim() || "Ohne Namen",
      date: (p.datum_probetraining || "").slice(0, 10), time: p.uhrzeit_probetraining || "", status: p.hs_lead_status || "",
      interest: p.interesse_sport || "", phone: p.mobilephone || p.phone || "" };
  }).sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
}
const TEAM_EMAILS = { "info@strongerbyyourself.de": "Pia", "rene.demin": "René", "demin.rene": "René", "emir.demir": "Emir", "felix.jung": "Felix",
  "leonie.hann": "Leonie", "andreas.ciobanu29": "Andreas", "tobias.schopf": "Tobias", "numanskenderi": "Numan", "valentin.heinzel": "Valentin" };
function teamName(email) {
  const e = String(email || "").toLowerCase();
  if (TEAM_EMAILS[e]) return TEAM_EMAILS[e];
  const local = e.split("@")[0];
  if (TEAM_EMAILS[local]) return TEAM_EMAILS[local];
  const first = local.split(/[._\d-]/)[0];
  return first ? first.charAt(0).toUpperCase() + first.slice(1) : "";
}
function isGymClass(ev) {
  const room = (ev.attendees || []).some(a => /resource\.calendar\.google\.com/.test(a.email || ""));
  const atGym = /sysSport Coaching|Boxgym|Institut-1/i.test(ev.location || "");
  const school = /boxcoaching|workshop|schule|projekttag|\bMS\b|\bGS\b|\bBS\b|SFZ|I\.W\./i.test(ev.summary || "");
  return (room || atGym) && !school;
}
function schulTermine() {
  const s = state.snaps.schulen; if (!s) return null;
  const j = parseMaybe(s.data) || {};
  const items = Array.isArray(j) ? j : (j.items || j.events || []);
  return items.filter(ev => ev && ev.status !== "cancelled" && !isGymClass(ev)).map(ev => {
    const st = ev.start || {}, en = ev.end || {};
    const allDay = !st.dateTime;
    const s0 = allDay ? Date.parse((st.date || "") + "T00:00:00") : Date.parse(st.dateTime);
    const e0 = allDay ? Date.parse((en.date || "") + "T00:00:00") : Date.parse(en.dateTime);
    const team = [...new Set((ev.attendees || []).filter(a => !/resource\.calendar/.test(a.email || "")).map(a => teamName(a.email) || a.displayName).filter(Boolean))];
    return { id: String(ev.id), s: s0, e: e0, allDay, title: String(ev.summary || "Termin").trim(), loc: String(ev.location || "").trim(), team };
  }).filter(e => !isNaN(e.s)).sort((a, b) => a.s - b.s);
}
let dealsCache = { key: "", list: null };
function deals() {
  const s = state.snaps.deals; if (!s) return null;
  const key = snapTime("deals") + "|" + snapTime("contacts");
  if (dealsCache.key === key) return dealsCache.list;
  const j = parseMaybe(s.data) || {};
  const people = dealContacts();
  const list = (j.results || []).map(r => { const p = r.properties || {};
    const notes = [plainText(p.workshop_notzi), plainText(p.description)].filter(Boolean);
    return { id: String(r.id), name: String(p.dealname || "Auftrag").trim(), stage: p.dealstage || "", termine: p.termine_workshops || "",
      cls: p.workshopteilnahmerart || "", tn: p.workshoptnanzahl || "", note: [...new Set(notes)].join("\n\n"), contacts: people[String(r.id)] || [] }; });
  dealsCache = { key, list };
  return list;
}
/* School contact persons: deal -> associated HubSpot contacts (snapshot "contacts", written by Make). */
function dealContacts() {
  const s = state.snaps.contacts; if (!s) return {};
  const j = parseMaybe(s.data) || {};
  const byId = {};
  for (const c of j.contacts || []) { const p = c.properties || {};
    byId[String(c.id)] = { name: [p.firstname, p.lastname].filter(Boolean).join(" ").trim(), role: p.jobtitle || "", phone: p.mobilephone || p.phone || "", email: p.email || "" }; }
  const out = {};
  (j.dealIds || []).forEach((id, i) => {
    const a = (j.assoc || [])[i];
    const ids = ((a && a.contacts && a.contacts.results) || []).map(x => String(x.id));
    out[String(id)] = [...new Set(ids)].map(x => byId[x]).filter(c => c && (c.name || c.phone || c.email));
  });
  return out;
}
function plainText(html) {
  if (!html) return "";
  const d = new DOMParser().parseFromString(String(html).replace(/<br\s*\/?>|<\/p>/gi, "\n"), "text/html");
  return (d.body.textContent || "").replace(/\n{3,}/g, "\n\n").trim().slice(0, 600);
}
const snapTime = k => state.snaps[k] ? Date.parse(state.snaps[k].updated_at) : 0;

/* ---------- data loading ---------- */
async function loadAll(bg) {
  bg = bg === true; const P = bg ? bgPaint : paint;
  state.loading = true; state.err = null; lastLoadAt = Date.now(); P();
  const [me, snaps, links, docs, settings, team, infos, att, colors, prep] = await Promise.all([
    sb.from("profiles").select("*").eq("id", state.session.user.id).maybeSingle(),
    sb.from("snapshots").select("kind, data, updated_at"),
    sb.from("links").select("*").order("sort").order("title"),
    sb.from("documents").select("*").order("category").order("title"),
    sb.from("app_settings").select("*"),
    sb.from("team_contacts").select("*").order("sort").order("name"),
    sb.from("info_items").select("*").order("sort").order("label"),
    sb.from("attendance").select("*").gte("s", Date.now() - 21 * 864e5).order("s", { ascending: false }).limit(300),
    sb.from("label_colors").select("*").order("sort").order("name"),
    sb.from("workshop_prep").select("*").gte("s", Date.now() - 7 * 864e5).limit(500)
  ]);
  state.me = me.data || null;
  if (!state.me || !state.me.active) { state.loading = false; P(); return; }
  const firstErr = [snaps, links, docs, settings, team, infos, att, colors, prep].find(r => r.error);
  if (firstErr) state.err = "Daten konnten nicht geladen werden (" + firstErr.error.message + ").";
  state.snaps = Object.fromEntries((snaps.data || []).map(r => [r.kind, r]));
  state.links = links.data || [];
  state.docs = docs.data || [];
  state.settings = Object.fromEntries((settings.data || []).map(r => [r.key, r.value]));
  state.team = team.data || []; state.infos = infos.data || [];
  state.att = Object.fromEntries((att.data || []).map(r => [r.event_id, r]));
  state.colors = colors.data || [];
  state.prep = Object.fromEntries((prep.data || []).map(r => [r.event_id, r]));
  state.loading = false; P();
  if (isAdmin() && state.route === "mehr") loadAdmin(bg);
  if (realAdmin()) loadMake();
  if (hasArea("schulen")) loadIw();
}
async function loadAdmin(bg) {
  const [p, i] = await Promise.all([
    sb.from("profiles").select("*").order("name"),
    sb.from("invites").select("*").is("used_at", null).order("created_at", { ascending: false })
  ]);
  state.admin.profiles = p.data || []; state.admin.invites = i.data || []; state.admin.loaded = true; bg === true ? bgPaint() : paint();
}

/* ---------- auth ---------- */
function viewAuth() {
  const m = state.authMode;
  const msg = state.authMsg ? h("p", { class: "note " + (state.authMsg.ok ? "ok" : "err") }, state.authMsg.text) : null;
  const form = h("form", { class: "box", novalidate: true },
    h("label", { class: "f" }, "E-Mail", h("input", { type: "email", id: "aEmail", autocomplete: "username", required: true, inputmode: "email", value: (state.authDraft && state.authDraft.email) || "" })),
    m === "register" ? h("label", { class: "f" }, "Einladungscode (von René)", h("input", { type: "text", id: "aCode", autocomplete: "one-time-code", autocapitalize: "characters", required: true, maxlength: 12, style: "text-transform:uppercase;letter-spacing:.12em", value: (state.authDraft && state.authDraft.code) || "" })) : null,
    h("label", { class: "f" }, m === "register" ? "Neues Passwort (mind. 10 Zeichen)" : "Passwort",
      h("input", { type: "password", id: "aPass", autocomplete: m === "register" ? "new-password" : "current-password", required: true, minlength: m === "register" ? 10 : null })),
    h("button", { class: "btn cta big", type: "submit", disabled: state.authBusy }, state.authBusy ? "Moment …" : (m === "register" ? "Zugang einrichten" : "Anmelden")));
  form.addEventListener("submit", async e => {
    e.preventDefault();
    // Read every field before repainting (paint() rebuilds the form).
    const email = $("#aEmail").value.trim().toLowerCase(), pass = $("#aPass").value;
    const code = ($("#aCode") ? $("#aCode").value : "").trim().toUpperCase();
    state.authDraft = { email, code };
    if (!email || !pass || (m === "register" && !code)) { state.authMsg = { text: m === "register" ? "Bitte E-Mail, Code und Passwort eingeben." : "Bitte E-Mail und Passwort eingeben." }; paint(); return; }
    if (m === "register" && pass.length < 10) { state.authMsg = { text: "Das Passwort braucht mindestens 10 Zeichen." }; paint(); return; }
    state.authBusy = true; state.authMsg = null; paint();
    try {
      if (m === "register") {
        const r = await fetch(cfg.supabaseUrl + "/functions/v1/register", { method: "POST",
          headers: { "Content-Type": "application/json", apikey: cfg.supabaseKey }, body: JSON.stringify({ email, code, password: pass }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || "Einrichten fehlgeschlagen");
      }
      const { error } = await sb.auth.signInWithPassword({ email, password: pass });
      if (error) throw new Error(/invalid/i.test(error.message) ? "E-Mail oder Passwort stimmt nicht." : /banned/i.test(error.message) ? "Dieser Zugang ist gesperrt." : error.message);
    } catch (err) { state.authMsg = { text: err.message || String(err) }; }
    state.authBusy = false; paint();
  });
  return h("div", { class: "auth-wrap" },
    h("h1", null, "sysSport ", h("span", null, "Trainer")),
    h("p", { class: "sub", style: "margin-top:8px" }, "Interne App für das Trainer-Team. Zugang nur mit Einladung."),
    h("div", { class: "seg", role: "group", "aria-label": "Anmeldung" },
      h("button", { type: "button", "aria-pressed": m === "login" ? "true" : "false", onclick: () => { state.authMode = "login"; state.authMsg = null; paint(); } }, "Anmelden"),
      h("button", { type: "button", "aria-pressed": m === "register" ? "true" : "false", onclick: () => { state.authMode = "register"; state.authMsg = null; paint(); } }, "Erstes Mal hier")),
    msg, form,
    h("p", { class: "sub", style: "margin-top:16px" }, m === "register"
      ? "Den Einladungscode bekommst du von René. Danach meldest du dich nur noch mit E-Mail und Passwort an."
      : "Passwort vergessen? René kann deinen Zugang zurücksetzen und dir einen neuen Code geben."));
}

/* ---------- shared view parts ---------- */
function noData(kind) {
  if (state.loading) return h("div", { class: "list" }, [1, 2, 3].map(() => h("div", { class: "skel" })));
  return h("p", { class: "empty" }, "Noch keine Daten – der automatische Abgleich (" + kind + ") ist noch nicht gelaufen.");
}
function evStatus(ev, now = Date.now()) {
  if (now >= ev.s && now < ev.e) return ["Läuft", "live"];
  if (ev.s > now && ev.s - now < 60 * 60000) return ["In " + Math.max(1, Math.round((ev.s - now) / 60000)) + " Min.", "soon"];
  const a = state.att[ev.id];
  if (a && !ev.conf) return [a.done ? "Nachgetragen" : "In App erfasst", "ok"];
  if (now >= ev.e) return [ev.conf ? "Bestätigt" : "Vorbei", "muted"];
  if (ev.left === 0 && ev.cap) return ["Ausgebucht", "warn"];
  return ["Geplant", "muted"];
}
const booked = ev => Math.max(ev.people.length, ev.cap - ev.left);
function eventCard(ev, showDay) {
  const [st, cls] = evStatus(ev);
  const b = booked(ev), pct = ev.cap ? Math.min(100, Math.round(b / ev.cap * 100)) : 0;
  const isOpen = state.open.has(ev.id);
  const sub = ev.trial ? ["Probetraining", ev.variant].filter(Boolean).join(" · ") : [ev.trainer, ev.loc].filter(Boolean).join(" · ");
  const card = h("div", { class: "card" + (Date.now() >= ev.e ? " past" : "") },
    h("button", { class: "card-head", type: "button", "aria-expanded": isOpen ? "true" : "false",
      onclick: () => { isOpen ? state.open.delete(ev.id) : state.open.add(ev.id); paint(); } },
      h("div", { class: "time" }, fTime.format(new Date(ev.s)), h("small", null, showDay ? keyLabel(dayKey(ev.s)) : "bis " + fTime.format(new Date(ev.e)))),
      h("div", { style: "min-width:0" }, h("div", { class: "ttl" }, ev.name), h("div", { class: "sub" }, sub || "–")),
      h("div", { class: "right" }, h("div", { class: "occ" }, String(b), h("span", null, "/" + ev.cap)), h("span", { class: "pill " + cls }, st)),
      h("div", { class: "meter", "aria-hidden": "true" }, h("i", { class: pct >= 100 ? "full" : "", style: "width:" + pct + "%" }))));
  if (isOpen) card.append(canMark(ev) || state.att[ev.id] ? attBox(ev) : peopleList(ev));
  return card;
}
function peopleList(ev) {
  const ppl = h("div", { class: "people" });
  if (!ev.people.length) ppl.append(h("div", { class: "sub" }, "Noch keine Anmeldungen."));
  for (const p of ev.people) ppl.append(h("div", { class: "person" },
    h("span", { class: "mark" + (p.p ? " yes" : ""), "aria-label": p.p ? "anwesend" : "nicht abgehakt" }, p.p ? "✓" : ""),
    h("span", { class: "nm" }, p.n || "–"), p.g ? h("span", { class: "tag" }, "Probe") : null));
  if (ev.conf) ppl.append(h("div", { class: "sub", style: "margin-top:6px" }, "Anwesenheit in Virtuagym bestätigt."));
  else if (Date.now() < ev.s - 30 * 60000 && dayKey(ev.s) === todayKey()) ppl.append(h("div", { class: "sub", style: "margin-top:6px" }, "Abhaken ist ab 30 Minuten vor Beginn möglich."));
  return ppl;
}

/* ---------- Virtuagym member list (snapshot "mitglieder": lines "id<TAB>name<TAB>active", daily from Make) ---------- */
const NOT_A_PERSON = /^(boxen\b|bjj\b|laufkundschaft|out of the boxcoaching|test\b|testingtom|thomas tester|sabine testung|fred vom jupiter)|\btest\b/i;
let membersCache = { t: 0, list: [] };
function members() {
  const s = state.snaps.mitglieder; if (!s) return [];
  const t = snapTime("mitglieder"); if (membersCache.t === t) return membersCache.list;
  const j = parseMaybe(s.data) || {};
  const seen = new Map();
  for (const line of String(j.text || "").split("\n")) {
    const [id, name, active] = line.split("\t");
    const n = String(name || "").replace(/\s+/g, " ").trim();
    if (!id || !n || active !== "true" || n.length > 60 || NOT_A_PERSON.test(n)) continue;
    seen.set(id, n);
  }
  membersCache = { t, list: [...seen].map(([id, n]) => ({ id, n, f: fold(n) })).sort((a, b) => a.n.localeCompare(b.n, "de")) };
  return membersCache.list;
}
const fold = x => String(x || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ß/g, "ss");
function matchMembers(q, taken) {
  const toks = fold(q).split(/\s+/).filter(Boolean);
  if (!toks.length) return [];
  const out = [];
  for (const m of members()) if (toks.every(t => m.f.includes(t)) && !taken.has(m.f)) { out.push(m); if (out.length >= 6) break; }
  return out;
}
const extraName = x => typeof x === "string" ? x : (x && x.n) || "";

/* ---------- attendance for trainers without Virtuagym ---------- */
// Today's classes, from 30 min before start, as long as Virtuagym itself is not confirmed.
// Trainers with their own Virtuagym access confirm there, not in the app.
const vgUser = () => !!(state.me && state.me.virtuagym);
const canMark = ev => !vgUser() && !ev.conf && dayKey(ev.s) === todayKey() && Date.now() >= ev.s - 30 * 60000;
function draftFor(ev) {
  if (!state.drafts[ev.id]) {
    const a = state.att[ev.id];
    state.drafts[ev.id] = a
      ? { marks: ev.people.map(p => { const hit = (a.people || []).find(x => x.n === p.n); return hit ? !!hit.p : !!p.p; }), extra: (a.extra || []).slice() }
      : { marks: ev.people.map(p => !!p.p), extra: [] };
  }
  return state.drafts[ev.id];
}
function attSummary(a) {
  const out = [];
  const yes = (a.people || []).filter(p => p.p).map(p => p.n), no = (a.people || []).filter(p => !p.p).map(p => p.n);
  if (yes.length) out.push(h("div", { class: "namelist" }, h("b", null, "Da"), yes.join(", ")));
  if (no.length) out.push(h("div", { class: "namelist" }, h("b", null, "Nicht da"), no.join(", ")));
  const ex = (a.extra || []), known = ex.filter(x => x && x.id).map(extraName), fresh = ex.filter(x => !(x && x.id)).map(extraName);
  if (known.length) out.push(h("div", { class: "namelist" }, h("b", null, "Nachgetragen"), known.join(", ")));
  if (fresh.length) out.push(h("div", { class: "namelist" }, h("b", null, "Neu, nicht in Virtuagym"), fresh.join(", ")));
  return out;
}
function attBox(ev) {
  const a = state.att[ev.id];
  const box = h("div", { class: "people" });
  if (a && !state.attEdit[ev.id]) {
    box.append(h("div", { class: "attinfo" }, "In der App bestätigt von " + (a.confirmed_by_name || "einem Trainer") + " um " + fTime.format(new Date(a.confirmed_at)) + " Uhr · " +
      (a.done ? "in Virtuagym nachgetragen." : "wird in Virtuagym nachgetragen.")));
    attSummary(a).forEach(n => box.append(n));
    if (!a.done && canMark(ev)) box.append(h("div", { class: "actions", style: "margin-top:8px" }, h("button", { class: "btn small", type: "button", onclick: () => { state.attEdit[ev.id] = true; delete state.drafts[ev.id]; paint(); } }, "Ändern")));
    return box;
  }
  const d = draftFor(ev);
  box.append(h("div", { class: "sub", style: "margin-bottom:4px" }, "Antippen, wer da ist. Fehlt jemand, unten eintragen. Danach bestätigen."));
  if (!ev.people.length) box.append(h("div", { class: "sub" }, "Keine Anmeldungen in Virtuagym."));
  ev.people.forEach((p, i) => box.append(h("button", { class: "person tog", type: "button", "aria-pressed": d.marks[i] ? "true" : "false",
    onclick: () => { d.marks[i] = !d.marks[i]; paint(); } },
    h("span", { class: "mark" + (d.marks[i] ? " yes" : "") }, d.marks[i] ? "✓" : ""), h("span", { class: "nm" }, p.n || "–"), p.g ? h("span", { class: "tag" }, "Probe") : null)));
  d.extra.forEach((x, i) => box.append(h("div", { class: "person" }, h("span", { class: "mark yes" }, "✓"), h("span", { class: "nm" }, extraName(x)),
    h("span", { class: "tag" }, x && x.id ? "nachgetragen" : "neu"),
    h("button", { class: "x", type: "button", "aria-label": extraName(x) + " entfernen", onclick: () => { d.extra.splice(i, 1); paint(); } }, "✕"))));
  const inpId = "pick-" + ev.id;
  const q = state.attPick[ev.id] || "";
  const hasList = members().length > 0;
  const inp = h("input", { type: "search", id: inpId, value: q, placeholder: hasList ? "Teilnehmer nachtragen – Name suchen" : "Teilnehmer nachtragen – Name eingeben", maxlength: 60, autocomplete: "off", "aria-label": "Teilnehmer nachtragen" });
  const taken = new Set([...ev.people.map(p => fold(p.n)), ...d.extra.map(x => fold(extraName(x)))]);
  const addOne = (n, id) => { n = String(n || "").trim().replace(/\s+/g, " "); if (!n) return; d.extra.push({ n, id: id || null }); state.attPick[ev.id] = ""; paintKeepFocus(inpId); };
  inp.addEventListener("input", e => { state.attPick[ev.id] = e.target.value; paintKeepFocus(inpId); });
  inp.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); const m = matchMembers(state.attPick[ev.id] || "", taken); if (m.length === 1) addOne(m[0].n, m[0].id); } });
  box.append(h("div", { class: "attbar" }, inp));
  if (q.trim()) {
    const m = matchMembers(q, taken);
    box.append(h("div", { class: "sugg", role: "listbox", "aria-label": "Vorschläge aus Virtuagym" },
      m.map(k => h("button", { type: "button", role: "option", onclick: () => addOne(k.n, k.id) }, k.n)),
      h("button", { type: "button", onclick: () => addOne(q, null) }, "„" + q.trim() + "“ als neue Person", h("small", null, "nicht in Virtuagym"))));
  } else if (!hasList) box.append(h("div", { class: "sub", style: "margin-top:4px" }, "Mitgliederliste noch nicht geladen – Namen werden frei übernommen."));
  const n = d.marks.filter(Boolean).length + d.extra.length;
  box.append(h("div", { class: "actions", style: "margin-top:10px" },
    h("button", { class: "btn cta", type: "button", disabled: !!state.saving[ev.id], onclick: () => confirmAtt(ev) }, state.saving[ev.id] ? "Speichere …" : "Anwesenheit bestätigen (" + n + ")"),
    a ? h("button", { class: "btn", type: "button", onclick: () => { delete state.attEdit[ev.id]; delete state.drafts[ev.id]; paint(); } }, "Abbrechen") : null));
  return box;
}
async function confirmAtt(ev) {
  const d = draftFor(ev);
  state.saving[ev.id] = true; paint();
  const row = { event_id: ev.id, name: ev.name, s: ev.s, e: ev.e, trainer: ev.trainer || ev.variant || null,
    people: ev.people.map((p, i) => ({ n: p.n, g: !!p.g, p: !!d.marks[i] })), extra: d.extra.slice(0, 40).map(x => typeof x === "string" ? { n: x, id: null } : { n: x.n, id: x.id || null }),
    confirmed_by: state.me.id, confirmed_by_name: state.me.name, confirmed_at: new Date().toISOString(), done: false };
  const r = await sb.from("attendance").upsert(row).select().single();
  state.saving[ev.id] = false;
  if (r.error) { toast(/row-level|policy/i.test(r.error.message) ? "Schon in Virtuagym nachgetragen – keine Änderung mehr möglich" : "Speichern nicht möglich"); paint(); return; }
  state.att[ev.id] = r.data; delete state.attEdit[ev.id]; delete state.drafts[ev.id];
  toast("Bestätigt"); paint();
}
async function markDone(a) {
  const r = await sb.from("attendance").update({ done: true, done_at: new Date().toISOString() }).eq("event_id", a.event_id).select().single();
  if (r.error) { toast("Speichern nicht möglich"); return; }
  state.att[a.event_id] = r.data; toast("Als nachgetragen markiert"); paint();
}
function backlogCard(a) {
  return h("div", { class: "lead" },
    h("div", { class: "head" }, h("div", { style: "min-width:0" }, h("div", { class: "ttl" }, a.name),
      h("div", { class: "sub" }, keyLabel(dayKey(a.s)) + ", " + fTime.format(new Date(a.s)) + " Uhr · bestätigt von " + (a.confirmed_by_name || "–"))),
      h("span", { class: "pill soon" }, "Nachtragen")),
    ...attSummary(a),
    h("div", { class: "actions" }, h("button", { class: "btn cta", type: "button", onclick: () => markDone(a) }, "In Virtuagym nachgetragen")));
}

/* ---------- Home Assistant dashboard (in-app) ---------- */
function haTile() {
  const url = safeUrl(state.settings.ha_dashboard_url);
  if (!url) return null;
  return h("button", { class: "tile ha hadash", type: "button", onclick: () => { state.haOpen = true; paint(); } },
    h("div", null, h("div", { class: "t" }, "Home Assistant Dashboard"), h("div", { class: "n" }, "Licht, Geräte und Status im Gym")),
    h("div", { class: "go" }, "In der App öffnen →"));
}
function haOverlay() {
  const url = safeUrl(state.settings.ha_dashboard_url);
  return h("div", { class: "haov", role: "dialog", "aria-label": "Home Assistant Dashboard" },
    h("div", { class: "habar" },
      h("button", { class: "btn small", type: "button", onclick: () => { state.haOpen = false; paint(); } }, "← Zurück"),
      h("b", null, "Home Assistant"),
      h("a", { class: "btn small", href: url, target: "_blank", rel: "noopener" }, "Im Browser öffnen")),
    h("iframe", { src: url, title: "Home Assistant Dashboard", allow: "fullscreen", referrerpolicy: "no-referrer" }),
    h("p", { class: "hahint" }, "Bleibt die Fläche leer? Dann lässt Home Assistant die Einbettung nicht zu – „Im Browser öffnen“ funktioniert immer."));
}
/* School appointments get class, participant count and note from the matching HubSpot deal.
   Calendar titles and deal names are free text, so they are matched by school-name tokens. */
const MATCH_STOP = new Set(["iw","ms","gs","bs","mz","sfz","boxcoaching","boxen","workshop","workshops","projekttag","projekttage","muenchen","schule","uhr","bis","ab","und","klasse","jungs","maedchen","herbst","sommer","winter","fruehling","fasching","hj","kurs","offenen","offener","der","die","das","im","in","am","an","von","fuer","mit"]);
function mNorm(x) {
  return " " + String(x || "").toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/i\.\s*w\./g, " iw ").replace(/inner\s+warrio\w*/g, " iw ").replace(/[^a-z0-9]+/g, " ") + " ";
}
function mTokens(x) {
  return mNorm(x).split(" ").filter(t => t.length >= 3 && !/^\d/.test(t) && !MATCH_STOP.has(t))
    .map(t => t.replace(/(strasse|str|schule)$/, "")).filter(t => t.length >= 3);
}
function lev1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
const mSame = (a, b) => a === b || (a.length >= 5 && b.length >= 5 && (a.startsWith(b) || b.startsWith(a))) || (a.length >= 6 && lev1(a, b));
const mIW = x => /\biw\b/.test(mNorm(x));
const STAGE_RANK = { "5393823959": 0, "5381690591": 1, "5381716172": 2, "128535245": 3, "128535244": 4 };
const matchCache = new Map();
function matchDeals(title) {
  const ds = deals(); if (!ds) return [];
  const key = title + "|" + snapTime("deals") + "|" + snapTime("contacts");
  if (matchCache.has(key)) return matchCache.get(key);
  const tt = mTokens(title);
  let best = [], bestScore = 0, bestRank = 99;
  if (tt.length) for (const d of ds) {
    const dt = mTokens(d.name);
    let score = 0;
    for (const t of tt) if (dt.some(x => mSame(t, x))) score += t.length;
    if (!score) continue;
    if (mIW(title) === mIW(d.name)) score += 2;
    const rank = STAGE_RANK[d.stage] ?? 9;
    if (score > bestScore || (score === bestScore && rank < bestRank)) { best = [d]; bestScore = score; bestRank = rank; }
    else if (score === bestScore && rank === bestRank) best.push(d);
  }
  const res = bestScore >= 5 ? best : [];
  matchCache.set(key, res);
  return res;
}
const klasseText = x => String(x || "").split(";").map(t => t.trim()).filter(Boolean).join(", ");
function contactLine(c) {
  return h("div", { class: "cp" },
    h("div", null, h("b", null, c.name || "Ansprechpartner"), c.role ? h("span", { class: "sub" }, " · " + c.role) : null),
    h("div", { class: "actions" },
      c.phone ? h("a", { class: "btn small", href: telHref(c.phone) }, "Anrufen") : null,
      c.phone ? h("a", { class: "btn small", href: waHref(c.phone), target: "_blank", rel: "noopener" }, "WhatsApp") : null,
      c.phone ? copyNumBtn(c.phone, true) : null,
      c.email ? h("a", { class: "btn small", href: "mailto:" + c.email }, "E-Mail") : null));
}
function dealDetails(d, showName) {
  return h("div", { class: "deal" },
    showName ? h("div", { class: "dname" }, d.name.trim()) : null,
    dealFacts(d) ? h("div", { class: "grp" }, dealFacts(d)) : h("div", { class: "sub" }, "In HubSpot noch keine Klasse/Anzahl eingetragen"),
    d.contacts.length ? h("div", { class: "cps" }, h("div", { class: "lbl" }, d.contacts.length > 1 ? "Ansprechpartner" : "Ansprechpartner"), d.contacts.map(contactLine)) : null,
    d.note ? h("div", { class: "wsnote" }, d.note) : null);
}
/* ---------- workshop preparation: material packed + label colour ---------- */
const WORKSHOP_HINT = /boxcoaching|inner\s*warrio|i\.\s*w\.|\biw\b|schule|\b(ms|gs|bs|sfz)\b|workshop|projekt/i;
const stamp = (name, at) => (name || "jemand") + ", " + (dayKey(Date.parse(at)) === todayKey() ? "heute" : fDay.format(new Date(at))) + " " + fTime.format(new Date(at));
async function savePrep(w, patch) {
  const cur = state.prep[w.id] || {};
  const row = { event_id: w.id, title: w.title, s: w.s, packed: !!cur.packed, packed_by_name: cur.packed_by_name || null, packed_at: cur.packed_at || null,
    color_id: cur.color_id || null, color_by_name: cur.color_by_name || null, color_at: cur.color_at || null, ...patch };
  state.prep[w.id] = row; paint();
  const r = await sb.from("workshop_prep").upsert(row).select().single();
  if (r.error) { state.prep[w.id] = cur.event_id ? cur : undefined; if (!cur.event_id) delete state.prep[w.id]; toast("Speichern nicht möglich"); paint(); return; }
  state.prep[w.id] = r.data; paint();
}
function prepBox(w) {
  const p = state.prep[w.id] || {};
  const now = new Date().toISOString(), me = state.me.name;
  const col = state.colors.find(c => c.id === p.color_id);
  const open = state.colorOpen === w.id;
  return h("div", { class: "prep" },
    h("button", { class: "person tog", type: "button", "aria-pressed": p.packed ? "true" : "false",
      onclick: () => savePrep(w, p.packed ? { packed: false, packed_by_name: me, packed_at: now } : { packed: true, packed_by_name: me, packed_at: now }) },
      h("span", { class: "mark" + (p.packed ? " yes" : "") }, p.packed ? "✓" : ""),
      h("span", { class: "nm" }, "Material gepackt", p.packed_at ? h("small", { class: "stamp" }, (p.packed ? "abgehakt von " : "zurückgesetzt von ") + stamp(p.packed_by_name, p.packed_at)) : null)),
    h("button", { class: "colorrow", type: "button", "aria-expanded": open ? "true" : "false", onclick: () => { state.colorOpen = open ? null : w.id; paint(); } },
      h("span", { class: "swatch" + (col ? "" : " none"), style: col ? "background:" + col.hex : null }),
      h("span", { class: "nm" }, "Anhängerfarbe Material: " + (col ? col.name : "noch nicht gewählt"),
        p.color_at ? h("small", { class: "stamp" }, "gewählt von " + stamp(p.color_by_name, p.color_at)) : null),
      h("span", { class: "sub" }, open ? "▲" : "▼")),
    open ? h("div", { class: "swatches" },
      state.colors.length ? state.colors.map(c => h("button", { type: "button", class: "sw" + (c.id === p.color_id ? " on" : ""), title: c.name, "aria-label": c.name, "aria-pressed": c.id === p.color_id ? "true" : "false",
        onclick: () => { state.colorOpen = null; savePrep(w, { color_id: c.id, color_by_name: me, color_at: now }); } },
        h("span", { class: "swatch", style: "background:" + c.hex }), h("span", null, c.name))) : h("p", { class: "sub" }, "Noch keine Farben hinterlegt."),
      p.color_id ? h("button", { type: "button", class: "sw", onclick: () => { state.colorOpen = null; savePrep(w, { color_id: null, color_by_name: me, color_at: now }); } }, h("span", { class: "swatch none" }), h("span", null, "Keine")) : null) : null);
}
function dealFacts(d) {
  return [d.cls ? klasseText(d.cls) : "", d.tn ? d.tn + (/^\d+$/.test(d.tn.trim()) ? " Teilnehmer" : "") : ""].filter(Boolean).join(" · ");
}
/* ---------- Inner Warrior: attendance lists per course (tables iw_courses / iw_students / iw_marks) ---------- */
const IW_HINT = /inner\s*warrio|\bi\.\s*w\.|\biw\b/i;
const iwNorm = x => String(x || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/ß/g, "ss").replace(/[^a-z0-9]+/g, " ").trim();
const iwMatchText = title => String(title || "").replace(/\d{1,2}([:.]\d{2})?\s*([-–]|bis)\s*\d{1,2}([:.]\d{2})?\s*(uhr)?/gi, "").replace(/\s+/g, " ").trim();
async function loadIw() {
  if (!hasArea("schulen")) return;
  const I = state.iw;
  const [c, s, m] = await Promise.all([
    sb.from("iw_courses").select("*").order("archived").order("name"),
    sb.from("iw_students").select("*").order("last_name").order("first_name"),
    sb.from("iw_marks").select("course_id, student_id, session, present, note, by_name, at")]);
  if (c.error || s.error || m.error) { I.err = "Teilnehmerlisten konnten nicht geladen werden."; bgPaint(); return; }
  I.courses = c.data || []; I.students = s.data || []; I.marks = m.data || []; I.loaded = true; I.err = null; bgPaint();
}
const iwCourse = id => state.iw.courses.find(c => c.id === id);
const iwStudents = cid => state.iw.students.filter(s => s.course_id === cid)
  .sort((a, b) => (a.last_name || "").localeCompare(b.last_name || "", "de") || a.first_name.localeCompare(b.first_name, "de"));
const iwMark = (sid, n) => state.iw.marks.find(m => m.student_id === sid && m.session === n);
const iwHere = (sid, n) => { const m = iwMark(sid, n); return !!(m && m.present); };
const iwTotal = sid => state.iw.marks.filter(x => x.student_id === sid && x.present).length;
const iwHeld = c => { const ns = new Set(state.iw.marks.filter(m => m.course_id === c.id).map(m => m.session)); Object.keys(c.dates || {}).forEach(k => ns.add(+k)); return ns; };
// Calendar appointment -> course (by the course's match text) and the session that belongs to that day
// Several lists can share one appointment (e.g. girls and boys at the same time).
function iwForAppointment(w) {
  const t = iwNorm(w.title);
  return state.iw.courses.filter(c => !c.archived && c.match && iwNorm(c.match) && t.includes(iwNorm(c.match)));
}
function iwSessionFor(c, day) {
  const d = c.dates || {};
  for (let n = 1; n <= c.sessions; n++) if (d[n] === day) return n;
  for (let n = 1; n <= c.sessions; n++) if (!d[n] && !state.iw.marks.some(m => m.course_id === c.id && m.session === n)) return n;
  return c.sessions;
}
async function iwSaveCourse(c, patch) {
  Object.assign(c, patch);
  const r = await sb.from("iw_courses").update(patch).eq("id", c.id);
  if (r.error) { toast("Speichern nicht möglich"); loadIw(); }
}
async function iwToggle(c, st, n) {
  const k = st.id + "|" + n; if (state.saving[k]) return;
  const cur = iwMark(st.id, n), present = !(cur && cur.present);
  await iwWrite(c, st, n, present, cur ? cur.note || null : null, k);
}
// One row per student and session: present and/or an optional note. Without both the row is removed.
async function iwWrite(c, st, n, present, note, key) {
  const k = key || st.id + "|" + n; state.saving[k] = true;
  const cur = iwMark(st.id, n);
  state.iw.marks = state.iw.marks.filter(m => m !== cur);
  const keep = present || !!note;
  if (keep) state.iw.marks.push({ course_id: c.id, student_id: st.id, session: n, present, note, by_name: state.me.name, at: new Date().toISOString() });
  paint();
  const r = keep ? await sb.from("iw_marks").upsert({ course_id: c.id, student_id: st.id, session: n, present, note, by_name: state.me.name })
    : await sb.from("iw_marks").delete().eq("student_id", st.id).eq("session", n);
  delete state.saving[k];
  if (r.error) { toast("Speichern nicht möglich"); loadIw(); return false; }
  // First entry of a session without date: take today's date (or the appointment's date it was opened from)
  if (keep && !(c.dates || {})[n]) await iwSaveCourse(c, { dates: { ...(c.dates || {}), [n]: state.iw.day || todayKey() } });
  paint(); return true;
}
function iwNoteEdit(c, s, n) {
  const m = iwMark(s.id, n);
  const f = h("form", { class: "box iwnote" },
    h("label", { class: "f" }, "Notiz zu " + s.first_name + " · Termin " + n + " (optional)",
      h("input", { type: "text", name: "nt", maxlength: 300, value: (m && m.note) || "", placeholder: "z. B. entschuldigt, kam später, Elterngespräch …", autocomplete: "off" })),
    h("div", { class: "chips", style: "margin-top:6px" }, ["entschuldigt", "krank", "Praktikum", "Schulausschuss", "Austritt", "kam später", "ging früher"].map(t =>
      h("button", { class: "chip", type: "button", onclick: () => { f.nt.value = t; } }, t))),
    h("div", { class: "actions" }, h("button", { class: "btn cta small", type: "submit" }, "Notiz speichern"),
      h("button", { class: "btn small", type: "button", onclick: () => { state.iw.noteFor = null; paint(); } }, "Abbrechen"),
      m && m.note ? h("button", { class: "btn small danger", type: "button", onclick: async () => { state.iw.noteFor = null; await iwWrite(c, s, n, !!(m && m.present), null); } }, "Notiz löschen") : null));
  f.addEventListener("submit", async e => {
    e.preventDefault(); state.iw.noteFor = null;
    const cur = iwMark(s.id, n);
    if (await iwWrite(c, s, n, !!(cur && cur.present), f.nt.value.trim() || null)) toast("Notiz gespeichert");
  });
  setTimeout(() => { const i = f.querySelector("input"); if (i && document.activeElement !== i) i.focus(); }, 0);
  return f;
}
function iwOpen(c, n, day) { state.iw.sess = n || null; state.iw.day = day || null; location.hash = "#iw/" + c.id; }
function iwButton(w) {
  if (!hasArea("schulen") || !IW_HINT.test(w.title) || !state.iw.loaded) return null;
  const cs = iwForAppointment(w), day = dayKey(w.s);
  if (cs.length) return h("div", { class: "actions" }, cs.map(c => { const n = iwSessionFor(c, day);
    const part = cs.length > 1 ? (c.name.split(/\s+[–-]\s+/).slice(1).join(" – ") || c.name) : "Teilnehmerliste";
    return h("button", { class: "btn small cta", type: "button", onclick: () => iwOpen(c, n, day) }, part + " · Termin " + n); }));
  return h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", onclick: () => {
    state.iw.draft = { name: iwMatchText(w.title), match: iwMatchText(w.title).replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim(), school: "", sessions: 12 }; state.wsTab = "listen"; location.hash = "#schulen"; paint(); } }, "Teilnehmerliste anlegen"));
}
/* After 12 months in the archive the admin is asked whether a list can be deleted (no automatic deletion). */
const iwDue = () => state.iw.courses.filter(c => c.archived && c.review_at && Date.parse(c.review_at) <= Date.now());
function iwReviewBox() {
  if (!isAdmin()) return null;
  const due = iwDue(); if (!due.length) return null;
  const fM = new Intl.DateTimeFormat("de-DE", { month: "long", year: "numeric" });
  return h("div", { class: "note iwreview" },
    h("b", null, "Datenschutz: " + (due.length === 1 ? "1 archivierte Teilnehmerliste ist" : due.length + " archivierte Teilnehmerlisten sind") + " älter als 12 Monate."),
    h("div", { class: "sub", style: "margin:4px 0 8px" }, "Werden sie noch gebraucht (z. B. als Nachweis)? Sonst bitte löschen."),
    due.map(c => h("div", { class: "iwrev" },
      h("div", null, h("div", { class: "ttl" }, c.name), h("div", { class: "sub" }, (iwStudents(c.id).length) + " Teilnehmer · archiviert " + (c.archived_at ? fM.format(new Date(c.archived_at)) : ""))),
      h("div", { class: "actions", style: "margin-top:6px" },
        h("button", { class: "btn small", type: "button", onclick: () => iwExportXlsx(c) }, "Vorher exportieren"),
        h("button", { class: "btn small", type: "button", onclick: async () => {
          const next = new Date(); next.setFullYear(next.getFullYear() + 1);
          await iwSaveCourse(c, { review_at: next.toISOString() }); toast("Behalten – in 12 Monaten wieder nachfragen"); paint(); } }, "Behalten (in 12 Monaten wieder fragen)"),
        h("button", { class: "btn small danger", type: "button", onclick: async () => {
          if (!confirm("Liste „" + c.name + "“ mit allen Teilnehmern und Häkchen endgültig löschen?")) return;
          const r = await sb.from("iw_courses").delete().eq("id", c.id); if (r.error) { toast("Löschen nicht möglich"); return; }
          state.iw.courses = state.iw.courses.filter(x => x.id !== c.id); toast("Gelöscht"); paint(); } }, "Löschen")))));
}
function iwTabs() {
  return h("div", { class: "chips", role: "group", "aria-label": "Ansicht" }, [["termine", "Termine & Anfragen"], ["listen", "Teilnehmerlisten"]].map(([k, l]) =>
    h("button", { class: "chip", type: "button", "aria-pressed": state.wsTab === k ? "true" : "false", onclick: () => { state.wsTab = k; paint(); } }, l)));
}
function iwCourseForm(c) {
  const d = c || state.iw.draft || { name: "", school: "", match: "", sessions: 12 };
  const f = h("form", { class: "box" },
    h("div", { class: "kicker", style: "margin:0" }, c ? "Liste bearbeiten" : "Neue Teilnehmerliste"),
    h("label", { class: "f" }, "Kursname", h("input", { type: "text", name: "n", required: true, maxlength: 120, value: d.name || "", placeholder: "z. B. Inner Warrior SFZ Mitte 1" })),
    h("label", { class: "f" }, "Schule (Standard für neue Schüler)", h("input", { type: "text", name: "s", maxlength: 120, value: d.school || "", placeholder: "z. B. SFZ Mitte" })),
    h("label", { class: "f" }, "Anzahl Termine", h("input", { type: "number", name: "k", min: 1, max: 20, value: d.sessions || 12, inputmode: "numeric" })),
    h("label", { class: "f" }, "Stichwort im Kalender (verknüpft die Termine, optional)", h("input", { type: "text", name: "m", maxlength: 120, value: d.match || "", placeholder: "z. B. I.W. SFZ Mitte 1" })),
    h("div", { class: "actions" }, h("button", { class: "btn cta", type: "submit" }, c ? "Speichern" : "Liste anlegen"),
      c ? null : h("button", { class: "btn", type: "button", onclick: () => { state.iw.draft = null; state.iw.form = false; paint(); } }, "Abbrechen")));
  f.addEventListener("submit", async e => {
    e.preventDefault();
    const row = { name: f.n.value.trim(), school: f.s.value.trim() || null, sessions: Math.max(1, Math.min(20, +f.k.value || 12)), match: f.m.value.trim() || null };
    if (!row.name) return;
    if (c) { await iwSaveCourse(c, row); state.iw.edit = false; toast("Gespeichert"); paint(); return; }
    const r = await sb.from("iw_courses").insert({ ...row, created_by: state.me.id }).select().single();
    if (r.error) { toast("Anlegen nicht möglich"); return; }
    state.iw.courses.push(r.data); state.iw.draft = null; state.iw.form = false; iwOpen(r.data);
  });
  return f;
}
function viewIwList() {
  const I = state.iw, v = [];
  if (I.err) v.push(h("p", { class: "note err" }, I.err));
  if (!I.loaded) { v.push(h("p", { class: "sub" }, "Lade …")); return v; }
  v.push(iwReviewBox());
  if (I.form || I.draft) v.push(iwCourseForm(null));
  else v.push(h("div", { class: "actions", style: "margin-top:12px" }, h("button", { class: "btn cta", type: "button", onclick: () => { I.form = true; paint(); } }, "+ Neue Teilnehmerliste")));
  const list = I.courses.filter(c => !!c.archived === !!I.showArch);
  v.push(h("div", { class: "kicker" }, I.showArch ? "Archiv" : "Laufende Kurse", h("span", { class: "cnt" }, String(list.length))));
  v.push(list.length ? h("div", { class: "list" }, list.map(c => {
    const n = iwStudents(c.id).length, held = iwHeld(c).size;
    return h("a", { class: "lead iwcard", href: "#iw/" + c.id },
      h("div", { class: "head" }, h("div", { style: "min-width:0" }, h("div", { class: "ttl" }, c.name), c.school ? h("div", { class: "sub" }, c.school) : null),
        h("span", { class: "pill ok" }, held + "/" + c.sessions)),
      h("div", { class: "sub" }, n + " Teilnehmer" + (c.archived && c.archived_at ? " · archiviert am " + new Date(c.archived_at).toLocaleDateString("de-DE") : c.match ? " · mit Kalender verknüpft" : "")));
  })) : h("p", { class: "empty" }, I.showArch ? "Keine archivierten Listen." : "Noch keine Teilnehmerliste. Leg eine an – oder tippe bei einem Inner-Warrior-Termin auf „Teilnehmerliste anlegen“."));
  v.push(h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", onclick: () => { I.showArch = !I.showArch; paint(); } }, I.showArch ? "Laufende Kurse zeigen" : "Archiv zeigen")));
  return v;
}
function viewIwCourse(id) {
  const I = state.iw, c = iwCourse(id);
  const back = h("a", { class: "sub backlink", href: "#schulen", onclick: () => { state.wsTab = "listen"; } }, "← Alle Teilnehmerlisten");
  if (!I.loaded) return [back, h("p", { class: "sub" }, "Lade …")];
  if (!c) return [back, h("p", { class: "empty" }, "Diese Liste gibt es nicht mehr.")];
  const sts = iwStudents(c.id), dates = c.dates || {};
  let n = I.sess && I.sess <= c.sessions ? I.sess : null;
  if (!n) { const t = todayKey(); n = Object.keys(dates).map(Number).find(k => dates[k] === t) || iwSessionFor(c, t); I.sess = n; }
  const fD = k => { const d = dates[k]; return d ? d.slice(8, 10) + "." + d.slice(5, 7) + "." : ""; };
  const v = [back, h("h1", null, c.name), h("p", { class: "sub", style: "margin:6px 0 0" }, [c.school, sts.length + " Teilnehmer", c.archived ? "archiviert" : ""].filter(Boolean).join(" · "))];
  // Session picker
  v.push(h("div", { class: "chips", role: "group", "aria-label": "Termin" },
    Array.from({ length: c.sessions }, (_, i) => i + 1).map(k => h("button", { class: "chip" + (iwHeld(c).has(k) ? " done" : ""), type: "button", "aria-pressed": k === n ? "true" : "false",
      onclick: () => { I.sess = k; I.day = null; I.noteFor = null; I.remarkEdit = null; paint(); } }, "Termin " + k + (fD(k) ? " · " + fD(k) : ""))),
    c.sessions < 20 ? h("button", { class: "chip", type: "button", title: "Nachholtermin hinzufügen", onclick: () => { iwSaveCourse(c, { sessions: c.sessions + 1 }); I.sess = c.sessions; paint(); } }, "+ Termin") : null));
  const here = sts.filter(s => iwHere(s.id, n)).length;
  const dateIn = h("input", { type: "date", value: dates[n] || "", "aria-label": "Datum Termin " + n, style: "min-width:0;flex:1", onchange: e => {
    const nd = { ...dates }; if (e.target.value) nd[n] = e.target.value; else delete nd[n]; iwSaveCourse(c, { dates: nd }); paint(); } });
  v.push(h("div", { class: "iwhead" }, h("div", null, h("b", null, "Termin " + n), " · " + here + " von " + sts.length + " da"), h("label", { class: "iwdate" }, "Datum", dateIn)));
  v.push(iwRemarkBox(c, n));
  // Tick list for the selected session
  v.push(sts.length ? h("div", { class: "list" }, sts.map(s => {
    const m = iwMark(s.id, n), on = !!(m && m.present), total = iwTotal(s.id);
    if (I.editStudent === s.id) return iwStudentEdit(c, s);
    const row = h("div", { class: "iwrow" + (on ? " on" : "") },
      h("button", { class: "iwtick", type: "button", "aria-pressed": on ? "true" : "false", disabled: !!state.saving[s.id + "|" + n], onclick: () => iwToggle(c, s, n) },
        h("span", { class: "box" }, on ? "✓" : ""),
        h("span", { class: "nm" }, h("b", null, [s.last_name, s.first_name].filter(Boolean).join(", ")), iwSub(c, s) ? h("small", null, iwSub(c, s)) : null,
          m && m.note ? h("small", { class: "iwnotetxt" }, "📝 " + m.note) : null),
        h("span", { class: "cnt" }, total + "/" + c.sessions)),
      h("button", { class: "iwmore" + (m && m.note ? " has" : ""), type: "button", "aria-label": "Notiz zu Termin " + n, title: "Notiz", onclick: () => { I.noteFor = I.noteFor === s.id ? null : s.id; paint(); } }, "📝"),
      h("button", { class: "iwmore", type: "button", "aria-label": "Teilnehmer bearbeiten", onclick: () => { I.editStudent = s.id; paint(); } }, "✎"));
    return I.noteFor === s.id ? h("div", null, row, iwNoteEdit(c, s, n)) : row;
  })) : h("p", { class: "empty" }, "Noch keine Teilnehmer – unten hinzufügen."));
  v.push(iwStudentAdd(c));
  // Overview grid
  if (sts.length) {
    v.push(h("div", { class: "kicker" }, "Übersicht"));
    const cols = Array.from({ length: c.sessions }, (_, i) => i + 1);
    v.push(h("div", { class: "iwgrid" }, h("table", null,
      h("thead", null, h("tr", null, h("th", null, "Name"), cols.map(k => h("th", { class: k === n ? "cur" : "", title: ((c.remarks || {})[k] || {}).t || null }, String(k) + ((c.remarks || {})[k] ? " 💬" : ""), h("small", null, fD(k)))), h("th", null, "Σ"))),
      h("tbody", null, sts.map(s => h("tr", null, h("th", null, [s.last_name, s.first_name].filter(Boolean).join(", ")),
        cols.map(k => h("td", { class: k === n ? "cur" : "" }, h("button", { type: "button", "aria-label": s.first_name + " Termin " + k, onclick: () => iwToggle(c, s, k) }, iwHere(s.id, k) ? "✓" : "·",
          (iwMark(s.id, k) || {}).note ? h("i", { class: "nb", title: iwMark(s.id, k).note }, "*") : null))),
        h("td", null, String(iwTotal(s.id)))))))));
    if (state.iw.marks.some(m => m.course_id === c.id && m.note)) v.push(h("p", { class: "sub" }, "* = Notiz vorhanden (in der Liste oben beim Termin sichtbar und im Export)."));
  }
  // Course settings
  v.push(h("div", { class: "kicker" }, "Export"), h("div", { class: "actions" },
    h("button", { class: "btn small", type: "button", disabled: !sts.length || !!state.busy.xlsx, onclick: () => iwExportXlsx(c) }, state.busy.xlsx ? "Excel wird erstellt …" : "Excel"),
    h("button", { class: "btn small", type: "button", disabled: !sts.length, onclick: () => iwPrint(c) }, "Drucken / PDF")));
  v.push(I.edit ? iwCourseForm(c) : null);
  v.push(h("div", { class: "actions" },
    h("button", { class: "btn small", type: "button", onclick: () => { I.edit = !I.edit; paint(); } }, I.edit ? "Bearbeiten schließen" : "Liste bearbeiten"),
    h("button", { class: "btn small", type: "button", onclick: async () => { await iwSaveCourse(c, { archived: !c.archived }); toast(c.archived ? "Archiviert" : "Wieder aktiv"); paint(); loadIw(); } }, c.archived ? "Aus Archiv holen" : "Kurs abschließen (archivieren)"),
    isAdmin() ? h("button", { class: "btn small danger", type: "button", onclick: async () => {
      if (!confirm("Liste „" + c.name + "“ mit allen Teilnehmern und Häkchen endgültig löschen?")) return;
      const r = await sb.from("iw_courses").delete().eq("id", c.id); if (r.error) { toast("Löschen nicht möglich"); return; }
      I.courses = I.courses.filter(x => x.id !== c.id); state.wsTab = "listen"; location.hash = "#schulen"; toast("Gelöscht"); } }, "Liste löschen") : null));
  return v;
}
/* Export in sysSport CI (light mode): Excel (.xlsx with logo and colours, ExcelJS loaded on demand) and a print view (save as PDF). */
const CI = { black: "030304", graphit: "1F1E1E", red: "7F0002", grey: "B3B2B2", light: "F3F2F2", white: "FFFFFF" };
function iwExportData(c) {
  const sts = iwStudents(c.id), dates = c.dates || {};
  const cols = Array.from({ length: c.sessions }, (_, i) => i + 1);
  const dLong = k => dates[k] ? dates[k].slice(8, 10) + "." + dates[k].slice(5, 7) + "." + dates[k].slice(0, 4) : "";
  const dShort = k => dates[k] ? dates[k].slice(8, 10) + "." + dates[k].slice(5, 7) + "." : "";
  const held = iwHeld(c);
  const heldList = cols.filter(k => held.has(k));
  const ds = Object.values(dates).filter(Boolean).sort();
  const period = ds.length ? dLongStr(ds[0]) + (ds.length > 1 ? " – " + dLongStr(ds[ds.length - 1]) : "") : "";
  const perSession = k => sts.filter(s => iwHere(s.id, k)).length;
  const avg = heldList.length && sts.length ? Math.round(100 * heldList.reduce((a, k) => a + perSession(k), 0) / (heldList.length * sts.length)) : null;
  const nm = s => [s.first_name, s.last_name].filter(Boolean).join(" ");
  const nmList = s => [s.last_name, s.first_name].filter(Boolean).join(", ");
  const remarks = cols.filter(k => (c.remarks || {})[k]).map(k => ({ k, ...c.remarks[k] }));
  const notes = [];
  sts.forEach(s => cols.forEach(k => { const m = iwMark(s.id, k); if (m && m.note) notes.push({ s, k, t: m.note }); }));
  notes.sort((a, b) => a.k - b.k);
  return { sts, cols, dLong, dShort, held, heldList, period, perSession, avg, nm, nmList, remarks, notes };
}
const dLongStr = d => d.slice(8, 10) + "." + d.slice(5, 7) + "." + d.slice(0, 4);
const iwFileName = (c, ext) => ("Teilnehmerliste " + c.name).replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/Ä/g, "Ae").replace(/Ö/g, "Oe").replace(/Ü/g, "Ue").replace(/ß/g, "ss").replace(/[^\w.-]+/g, "_").replace(/_+/g, "_").slice(0, 80) + "_" + todayKey() + "." + ext;
const assetUrl = p => new URL(p, location.href).href;
let excelJsLoading = null;
function loadExcelJs() {
  if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
  return excelJsLoading || (excelJsLoading = new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = "vendor/exceljs.min.js"; s.onload = () => res(window.ExcelJS); s.onerror = () => { excelJsLoading = null; rej(new Error("load")); };
    document.head.append(s);
  }));
}
async function iwDeliver(file, title) {
  // On phones the share sheet is the most reliable way to save/send the file; otherwise download it.
  if (navigator.canShare && navigator.canShare({ files: [file] }) && (IS_IOS || IS_ANDROID)) {
    try { await navigator.share({ files: [file], title }); return; } catch (e) { if (e && e.name === "AbortError") return; }
  }
  const a = document.createElement("a"); a.href = URL.createObjectURL(file); a.download = file.name; a.style.display = "none"; document.body.append(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
async function iwExportXlsx(c) {
  if (state.busy.xlsx) return;
  state.busy.xlsx = true; paint();
  try {
    const [ExcelJS, logo] = await Promise.all([loadExcelJs(), fetch("brand/inner-warrior.png").then(r => r.arrayBuffer())]);
    const D = iwExportData(c);
    const wb = new ExcelJS.Workbook(); wb.creator = "sysSport · Out-of-the-Box-Coaching"; wb.created = new Date();
    const ws = wb.addWorksheet("Teilnehmerliste", { views: [{ state: "frozen", xSplit: 3, ySplit: 7, showGridLines: false }],
      pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: .4, right: .4, top: .5, bottom: .5, header: .2, footer: .2 } },
      headerFooter: { oddFooter: "&L&8Out-of-the-Box-Coaching · Inner Warrior&R&8Seite &P von &N" } });
    const nCols = 3 + D.cols.length + 1;
    const font = (o = {}) => ({ name: "Calibri", size: 10, color: { argb: "FF" + CI.graphit }, ...o });
    const fill = hex => ({ type: "pattern", pattern: "solid", fgColor: { argb: "FF" + hex } });
    const thin = { style: "thin", color: { argb: "FF" + CI.grey } };
    ws.columns = [{ width: 18 }, { width: 14 }, { width: 8 }, ...D.cols.map(() => ({ width: 7.5 })), { width: 8 }];
    // Header: kicker, title, info line; logo top right
    ws.getRow(1).height = 22; ws.getRow(2).height = 30; ws.getRow(3).height = 18; ws.getRow(4).height = 18; ws.getRow(5).height = 8;
    ws.getCell("A1").value = "TEILNEHMERLISTE · INNER WARRIOR"; ws.getCell("A1").font = font({ bold: true, size: 9, color: { argb: "FF" + CI.red } });
    ws.getCell("A2").value = c.name.toUpperCase(); ws.getCell("A2").font = font({ bold: true, size: 18, color: { argb: "FF" + CI.black } });
    ws.getCell("A3").value = [c.school, D.period].filter(Boolean).join("   ·   "); ws.getCell("A3").font = font({ size: 10 });
    ws.getCell("A4").value = D.sts.length + " Teilnehmer   ·   " + D.heldList.length + " von " + c.sessions + " Terminen   ·   " + (D.avg != null ? "Ø Anwesenheit " + D.avg + " %" : "") + "   ·   Stand " + new Date().toLocaleDateString("de-DE");
    ws.getCell("A4").font = font({ size: 9, color: { argb: "FF6E6D6D" } });
    const img = wb.addImage({ buffer: logo, extension: "png" });
    ws.addImage(img, { tl: { col: Math.max(3, nCols - 5), row: 0.15 }, ext: { width: 230, height: 94 } });
    // Red rule
    for (let i = 1; i <= nCols; i++) ws.getRow(5).getCell(i).border = { bottom: { style: "medium", color: { argb: "FF" + CI.red } } };
    // Table header (rows 6/7)
    const h1 = ws.getRow(6), h2 = ws.getRow(7); h1.height = 18; h2.height = 16;
    ["NACHNAME", "VORNAME", "KLASSE", ...D.cols.map(k => "T" + k), "Σ"].forEach((t, i) => { const cl = h1.getCell(i + 1); cl.value = t; });
    ["", "", "", ...D.cols.map(k => D.dShort(k)), ""].forEach((t, i) => { h2.getCell(i + 1).value = t; });
    for (const r of [h1, h2]) for (let i = 1; i <= nCols; i++) { const cl = r.getCell(i);
      cl.fill = fill(CI.red); cl.font = font({ bold: r === h1, size: r === h1 ? 9 : 8, color: { argb: "FFFFFFFF" } });
      cl.alignment = { horizontal: i <= 3 ? "left" : "center", vertical: "middle", indent: i <= 3 ? 1 : 0 }; }
    // Body
    let rn = 8;
    D.sts.forEach((s, idx) => {
      const r = ws.getRow(rn++); r.height = 18;
      r.getCell(1).value = s.last_name || ""; r.getCell(2).value = s.first_name; r.getCell(3).value = s.klasse || "";
      D.cols.forEach((k, j) => { const m = iwMark(s.id, k), cl = r.getCell(4 + j);
        cl.value = m && m.present ? "✓" : m && m.note ? "–" : "";
        if (m && m.note) cl.note = { texts: [{ text: m.note }] };
        cl.font = font({ bold: !!(m && m.present), size: m && m.present ? 11 : 10, color: { argb: "FF" + (m && m.present ? CI.red : "6E6D6D") } }); });
      const tot = r.getCell(nCols); tot.value = iwTotal(s.id); tot.font = font({ bold: true });
      for (let i = 1; i <= nCols; i++) { const cl = r.getCell(i);
        if (i <= 3) cl.font = font({ bold: i === 1 });
        cl.alignment = { horizontal: i <= 3 ? "left" : "center", vertical: "middle", indent: i <= 3 ? 1 : 0 };
        cl.border = { bottom: thin }; if (idx % 2) cl.fill = fill(CI.light); }
    });
    // Sum row
    const sr = ws.getRow(rn++); sr.height = 18; sr.getCell(1).value = "ANWESEND";
    D.cols.forEach((k, j) => { sr.getCell(4 + j).value = D.held.has(k) ? D.perSession(k) : null; });
    for (let i = 1; i <= nCols; i++) { const cl = sr.getCell(i); cl.font = font({ bold: true, color: { argb: "FF" + CI.black } });
      cl.alignment = { horizontal: i <= 3 ? "left" : "center", vertical: "middle", indent: i <= 3 ? 1 : 0 }; cl.border = { top: { style: "medium", color: { argb: "FF" + CI.black } } }; }
    // Remarks and notes
    const section = (title, items) => {
      if (!items.length) return;
      rn++; const t = ws.getRow(rn++); t.getCell(1).value = title; t.getCell(1).font = font({ bold: true, size: 9, color: { argb: "FF" + CI.red } });
      for (let i = 1; i <= nCols; i++) t.getCell(i).border = { bottom: { style: "thin", color: { argb: "FF" + CI.red } } };
      items.forEach(([a, b]) => { const r = ws.getRow(rn); ws.mergeCells(rn, 3, rn, nCols); r.getCell(1).value = a; r.getCell(1).font = font({ bold: true });
        r.getCell(3).value = b; r.getCell(3).font = font(); r.getCell(3).alignment = { wrapText: true, vertical: "top" }; r.getCell(1).alignment = { vertical: "top" };
        r.height = Math.max(16, 14 * Math.ceil(String(b).length / 110 + (String(b).match(/\n/g) || []).length)); rn++; });
    };
    section("BEMERKUNGEN ZU DEN TERMINEN", D.remarks.map(r => ["Termin " + r.k + (D.dShort(r.k) ? " · " + D.dShort(r.k) : ""), r.t + (r.by ? "  – " + r.by : "")]));
    section("NOTIZEN ZU TEILNEHMERN", D.notes.map(n => ["Termin " + n.k + (D.dShort(n.k) ? " · " + D.dShort(n.k) : ""), D.nm(n.s) + ": " + n.t]));
    rn++; const f = ws.getRow(rn); f.getCell(1).value = "Out-of-the-Box-Coaching · sysSport · out-of-the-box.coach"; f.getCell(1).font = font({ size: 8, color: { argb: "FF6E6D6D" } });
    const buf = await wb.xlsx.writeBuffer();
    await iwDeliver(new File([buf], iwFileName(c, "xlsx"), { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "Teilnehmerliste " + c.name);
  } catch (e) { toast("Excel-Export nicht möglich – bitte Internetverbindung prüfen"); }
  state.busy.xlsx = false; paint();
}
function iwPrint(c) {
  const D = iwExportData(c);
  const esc = t => String(t == null ? "" : t).replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);
  const body = D.sts.map((s, i) => "<tr" + (i % 2 ? " class=z" : "") + "><th><b>" + esc(s.last_name || s.first_name) + "</b>" + (s.last_name ? " " + esc(s.first_name) : "") +
      (iwSub(c, s) ? "<small>" + esc(iwSub(c, s)) + "</small>" : "") + "</th>" +
    D.cols.map(k => { const m = iwMark(s.id, k); return "<td" + (D.held.has(k) ? "" : " class=f") + ">" + (m && m.present ? "<span class=ok>✓</span>" : "") + (m && m.note ? "<i>" + esc(m.note) + "</i>" : "") + "</td>"; }).join("") +
    "<td class=sum>" + iwTotal(s.id) + "</td></tr>").join("");
  const info = [["Teilnehmer", D.sts.length], ["Termine", D.heldList.length + "<small>/" + c.sessions + "</small>"], ["Ø Anwesenheit", D.avg != null ? D.avg + "<small>%</small>" : "–"]];
  const list = (title, items) => items.length ? "<section><div class=kicker><span></span>" + title + "</div><ul>" + items.join("") + "</ul></section>" : "";
  const css = "@font-face{font-family:'Patua One';src:url(" + assetUrl("fonts/patua-one-latin-400-normal.woff2") + ") format('woff2')}" +
    "@font-face{font-family:Outfit;font-weight:300;src:url(" + assetUrl("fonts/outfit-latin-300-normal.woff2") + ") format('woff2')}" +
    "@font-face{font-family:Outfit;font-weight:400;src:url(" + assetUrl("fonts/outfit-latin-400-normal.woff2") + ") format('woff2')}" +
    "@font-face{font-family:Outfit;font-weight:800;src:url(" + assetUrl("fonts/outfit-latin-800-normal.woff2") + ") format('woff2')}" +
    "@page{size:A4 landscape;margin:11mm 12mm 12mm}*{box-sizing:border-box}html{-webkit-print-color-adjust:exact;print-color-adjust:exact}" +
    "body{margin:0;padding:14px;font:300 10.5px/1.4 Outfit,system-ui,sans-serif;color:#1F1E1E;background:#fff}" +
    "header{display:flex;justify-content:space-between;align-items:flex-start;gap:20px;border-bottom:3px solid #7F0002;padding-bottom:10px}" +
    ".kicker{display:flex;align-items:center;gap:8px;font:800 9px/1 Outfit,sans-serif;letter-spacing:.14em;text-transform:uppercase;color:#7F0002}" +
    ".kicker span{display:inline-block;width:26px;height:5px;border-radius:3px;background:#7F0002}" +
    "h1{margin:6px 0 2px;font:800 21px/1.1 Outfit,sans-serif;text-transform:uppercase;letter-spacing:.02em;color:#030304}" +
    ".meta{font-size:11px;color:#1F1E1E}.logo{height:62px;width:auto;flex:none}" +
    ".info{display:flex;gap:26px;margin:10px 0 12px}.info div{display:flex;align-items:center;gap:8px}" +
    ".info b{font:400 24px/1 'Patua One',Georgia,serif;color:#030304;border-right:3px solid #7F0002;padding-right:8px}.info b small{font-size:13px;color:#6E6D6D}" +
    ".info span{font:800 8.5px/1.2 Outfit,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#6E6D6D}" +
    "table{border-collapse:collapse;width:100%;table-layout:fixed}" +
    "thead th{background:#7F0002;color:#fff;font:800 9px/1.2 Outfit,sans-serif;letter-spacing:.08em;text-transform:uppercase;padding:6px 2px;text-align:center}" +
    "thead th small{display:block;font:400 8.5px/1.2 Outfit,sans-serif;letter-spacing:0;opacity:.9;margin-top:2px}" +
    "thead th:first-child{width:22%;text-align:left;padding-left:8px}thead th.sum{width:5%}" +
    "tbody th{text-align:left;font-weight:400;padding:5px 8px;font-size:10.5px}tbody th b{font-weight:800;color:#030304}tbody th small{display:block;font-size:8.5px;color:#6E6D6D}" +
    "td{text-align:center;padding:3px 2px;border-left:1px solid #E7E6E6;vertical-align:middle}" +
    "tbody tr{border-bottom:1px solid #D9D8D8}tr.z{background:#F3F2F2}" +
    ".ok{color:#7F0002;font-weight:800;font-size:13px}td i{display:block;font-size:7.5px;line-height:1.15;color:#1F1E1E;font-style:italic;overflow-wrap:anywhere;hyphens:auto}" +
    "td.sum{font:400 13px/1 'Patua One',Georgia,serif;color:#030304}" +
    "tfoot th,tfoot td{border-top:2px solid #030304;padding:6px 2px;font:800 10px/1 Outfit,sans-serif;color:#030304}tfoot th{text-align:left;padding-left:8px;letter-spacing:.1em;text-transform:uppercase;font-size:8.5px}" +
    "section{margin-top:14px;break-inside:avoid}ul{margin:6px 0 0;padding:0;list-style:none;columns:2;column-gap:24px}" +
    "li{break-inside:avoid;padding:4px 0 4px 10px;border-left:3px solid #B3B2B2;margin-bottom:5px}li b{font-weight:800;color:#030304}li em{color:#6E6D6D}" +
    "footer{display:flex;justify-content:space-between;align-items:center;margin-top:16px;padding-top:8px;border-top:1px solid #B3B2B2;font-size:8.5px;color:#6E6D6D}footer img{height:22px}" +
    "@media screen and (max-width:760px){body{padding:8px;font-size:9px}h1{font-size:15px}.logo{height:40px}.info{gap:14px}.info b{font-size:18px}ul{columns:1}}";
  const html = "<!doctype html><html lang=de><head><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'><title>" + esc(iwFileName(c, "pdf").replace(/\.pdf$/, "")) + "</title><style>" + css + "</style></head><body>" +
    "<header><div><div class=kicker><span></span>Teilnehmerliste · Inner Warrior</div><h1>" + esc(c.name) + "</h1><div class=meta>" + esc([c.school, D.period].filter(Boolean).join("  ·  ")) + "</div></div>" +
    "<img class=logo src='" + assetUrl("brand/inner-warrior.png") + "' alt='Inner Warrior'></header>" +
    "<div class=info>" + info.map(([l, v]) => "<div><b>" + v + "</b><span>" + l + "</span></div>").join("") + "</div>" +
    "<table><thead><tr><th>Name</th>" + D.cols.map(k => "<th>T" + k + "<small>" + (D.dShort(k) || "&nbsp;") + "</small></th>").join("") + "<th class=sum>Σ</th></tr></thead><tbody>" + body + "</tbody>" +
    "<tfoot><tr><th>Anwesend</th>" + D.cols.map(k => "<td>" + (D.held.has(k) ? D.perSession(k) : "") + "</td>").join("") + "<td></td></tr></tfoot></table>" +
    list("Bemerkungen zu den Terminen", D.remarks.map(r => "<li><b>Termin " + r.k + (D.dShort(r.k) ? " · " + D.dShort(r.k) : "") + "</b><br>" + esc(r.t).replace(/\n/g, "<br>") + (r.by ? " <em>– " + esc(r.by) + "</em>" : "") + "</li>")) +
    list("Notizen zu Teilnehmern", D.notes.map(n => "<li><b>" + esc(D.nm(n.s)) + "</b> · Termin " + n.k + (D.dShort(n.k) ? " (" + D.dShort(n.k) + ")" : "") + ": " + esc(n.t) + "</li>")) +
    "<footer><img src='" + assetUrl("brand/ootb-coaching.png") + "' alt='Out-of-the-Box-Coaching'><span>Out-of-the-Box-Coaching · sysSport · Stand " + new Date().toLocaleDateString("de-DE") + "</span></footer>" +
    "<script>Promise.all([document.fonts.ready].concat([...document.images].map(i=>i.complete?0:new Promise(r=>{i.onload=i.onerror=r})))).then(()=>setTimeout(()=>print(),200))<\/script></body></html>";
  // A real (blob) document instead of document.write, so fonts and logos load reliably everywhere.
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const w = window.open(url, "_blank");
  if (!w) { toast("Bitte Pop-ups für die App erlauben"); URL.revokeObjectURL(url); return; }
  setTimeout(() => URL.revokeObjectURL(url), 120000);
}
const iwSub = (c, s) => [s.klasse ? "Kl. " + s.klasse : "", s.school && s.school !== c.school ? s.school : ""].filter(Boolean).join(" · ");
/* General remark per session (injuries, observations, talks with the school ...) – stored in iw_courses.remarks via rpc iw_set_remark. */
function iwRemarkBox(c, n) {
  const I = state.iw, r = (c.remarks || {})[n];
  const stamp = r ? "– " + (r.by || "") + (r.at ? ", " + new Date(r.at).toLocaleDateString("de-DE") + " " + fTime.format(new Date(r.at)) : "") : "";
  if (I.remarkEdit !== n) return h("div", { class: "iwremark" + (r ? " has" : "") },
    h("div", { class: "lbl" }, "Bemerkungen zum Termin " + n),
    r ? h("div", { class: "txt" }, r.t) : h("div", { class: "sub" }, "Keine – z. B. Verletzungen, Auffälligkeiten, Rücksprache mit der Schule."),
    r ? h("div", { class: "sub" }, stamp) : null,
    h("div", { class: "actions", style: "margin-top:6px" }, h("button", { class: "btn small", type: "button", onclick: () => { I.remarkEdit = n; paint(); } }, r ? "Bearbeiten" : "+ Bemerkung")));
  const f = h("form", { class: "box iwremark" },
    h("label", { class: "f" }, "Bemerkungen zum Termin " + n,
      h("textarea", { name: "t", rows: 4, maxlength: 2000, placeholder: "z. B. Verletzung (wer, was, Erste Hilfe), Auffälligkeiten, Rücksprache mit der Schule …" }, (r && r.t) || "")),
    h("div", { class: "chips", style: "margin-top:6px" }, ["Verletzung: ", "Auffälligkeit: ", "Rücksprache Schule: ", "Material: "].map(t =>
      h("button", { class: "chip", type: "button", onclick: () => { const ta = f.t; ta.value = (ta.value ? ta.value.replace(/\s*$/, "") + "\n" : "") + t; ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }, t.replace(": ", "")))),
    h("div", { class: "actions" }, h("button", { class: "btn cta small", type: "submit" }, "Speichern"),
      h("button", { class: "btn small", type: "button", onclick: () => { I.remarkEdit = null; paint(); } }, "Abbrechen"),
      r ? h("button", { class: "btn small danger", type: "button", onclick: () => { if (confirm("Bemerkung zu Termin " + n + " löschen?")) iwSaveRemark(c, n, ""); } }, "Löschen") : null));
  f.addEventListener("submit", e => { e.preventDefault(); iwSaveRemark(c, n, f.t.value); });
  setTimeout(() => { if (document.activeElement !== f.t) f.t.focus(); }, 0);
  return f;
}
async function iwSaveRemark(c, n, text) {
  const r = await sb.rpc("iw_set_remark", { p_course: c.id, p_session: n, p_text: text, p_by: state.me.name });
  if (r.error) { toast("Speichern nicht möglich"); return; }
  c.remarks = r.data || {}; state.iw.remarkEdit = null;
  // A remark marks the session as held: take the date like a first tick does
  if (text.trim() && !(c.dates || {})[n]) await iwSaveCourse(c, { dates: { ...(c.dates || {}), [n]: state.iw.day || todayKey() } });
  toast(text.trim() ? "Bemerkung gespeichert" : "Bemerkung gelöscht"); paint();
}
function iwStudentAdd(c) {
  const f = h("form", { class: "box iwadd" },
    h("div", { class: "kicker", style: "margin:0" }, "Teilnehmer hinzufügen"),
    h("div", { class: "row" }, h("input", { type: "text", name: "fn", placeholder: "Vorname", required: true, maxlength: 60, autocomplete: "off" }),
      h("input", { type: "text", name: "ln", placeholder: "Nachname", maxlength: 60, autocomplete: "off" })),
    h("div", { class: "row" }, h("input", { type: "text", name: "kl", placeholder: "Klasse", maxlength: 20, autocomplete: "off", style: "max-width:110px" }),
      h("input", { type: "text", name: "sc", placeholder: "Schule" + (c.school ? " (leer = " + c.school + ")" : ""), maxlength: 120, autocomplete: "off" })),
    h("button", { class: "btn cta", type: "submit" }, "Hinzufügen"));
  f.addEventListener("submit", async e => {
    e.preventDefault();
    const row = { course_id: c.id, first_name: f.fn.value.trim(), last_name: f.ln.value.trim(), klasse: f.kl.value.trim() || null, school: f.sc.value.trim() || c.school || null };
    if (!row.first_name) return;
    const r = await sb.from("iw_students").insert(row).select().single();
    if (r.error) { toast("Hinzufügen nicht möglich"); return; }
    state.iw.students.push(r.data); toast(row.first_name + " hinzugefügt"); paint();
    const nf = document.querySelector(".iwadd input[name=fn]"); if (nf) nf.focus();
  });
  return f;
}
function iwStudentEdit(c, s) {
  const f = h("form", { class: "box" },
    h("div", { class: "row" }, h("input", { type: "text", name: "fn", value: s.first_name, required: true, maxlength: 60, "aria-label": "Vorname" }),
      h("input", { type: "text", name: "ln", value: s.last_name || "", maxlength: 60, "aria-label": "Nachname" })),
    h("div", { class: "row" }, h("input", { type: "text", name: "kl", value: s.klasse || "", maxlength: 20, placeholder: "Klasse", "aria-label": "Klasse", style: "max-width:110px" }),
      h("input", { type: "text", name: "sc", value: s.school || "", maxlength: 120, placeholder: "Schule", "aria-label": "Schule" })),
    h("div", { class: "actions" }, h("button", { class: "btn cta small", type: "submit" }, "Speichern"),
      h("button", { class: "btn small", type: "button", onclick: () => { state.iw.editStudent = null; paint(); } }, "Abbrechen"),
      h("button", { class: "btn small danger", type: "button", onclick: async () => {
        if (!confirm(s.first_name + " aus der Liste entfernen (inkl. Häkchen)?")) return;
        const r = await sb.from("iw_students").delete().eq("id", s.id); if (r.error) { toast("Entfernen nicht möglich"); return; }
        state.iw.students = state.iw.students.filter(x => x.id !== s.id); state.iw.marks = state.iw.marks.filter(m => m.student_id !== s.id);
        state.iw.editStudent = null; paint(); } }, "Entfernen")));
  f.addEventListener("submit", async e => {
    e.preventDefault();
    const patch = { first_name: f.fn.value.trim(), last_name: f.ln.value.trim(), klasse: f.kl.value.trim() || null, school: f.sc.value.trim() || null };
    if (!patch.first_name) return;
    const r = await sb.from("iw_students").update(patch).eq("id", s.id);
    if (r.error) { toast("Speichern nicht möglich"); return; }
    Object.assign(s, patch); state.iw.editStudent = null; paint();
  });
  return f;
}
function wsCard(w) {
  const time = w.allDay ? "Ganztags" : fTime.format(new Date(w.s));
  const ms = matchDeals(w.title);
  return h("div", { class: "ws" + (w.e < Date.now() ? " past" : "") },
    h("div", { class: "time" }, w.allDay ? h("small", { style: "margin:0" }, "Ganztags") : time, h("small", null, keyLabel(dayKey(w.s)))),
    h("div", { class: "ttl" }, w.title),
    ms.map(d => dealDetails(d, ms.length > 1)),
    ms.length || WORKSHOP_HINT.test(w.title) ? prepBox(w) : null,
    iwButton(w),
    w.loc ? h("div", { class: "loc" }, h("a", { href: "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(w.loc), target: "_blank", rel: "noopener" }, w.loc)) : null,
    w.team.length ? h("div", { class: "team" }, w.team.map(n => h("span", null, n))) : null);
}
function trialCard(l) {
  const [st, cls] = LEAD[l.status] || [l.status || "–", "muted"];
  const tel = l.phone ? l.phone.replace(/[^\d+]/g, "") : "";
  return h("div", { class: "lead" },
    h("div", { class: "head" },
      h("div", { style: "min-width:0" }, h("div", { class: "when" }, keyLabel(l.date) + (l.time ? ", " + l.time : "")), h("div", { class: "ttl" }, l.name),
        l.interest ? h("div", { class: "sub" }, l.interest) : null),
      h("span", { class: "pill " + cls }, st)),
    tel ? h("div", { class: "actions" }, h("a", { class: "btn", href: "tel:" + tel }, "Anrufen"), h("a", { class: "btn", href: waLink(tel), target: "_blank", rel: "noopener" }, "WhatsApp"), copyNumBtn(tel)) : null);
}
const upcomingTrials = () => (trials() || []).filter(l => l.date >= todayKey() && l.status !== "Abgesagt");
function zeitButton() {
  const z = state.me && state.me.zeiterfassung;
  if (!z) return null;
  // Without a web address the Play Store page of the app is the fallback.
  const pkg = String(state.settings[z + "_android"] || "").trim();
  const url = safeUrl(state.settings[z + "_url"]) || (pkg ? "https://play.google.com/store/apps/details?id=" + encodeURIComponent(pkg) : safeUrl(state.settings[z + "_ios"]));
  if (!url) return h("p", { class: "note" }, "Zeiterfassung: " + ZE[z] + " (Link ist noch nicht hinterlegt).");
  const app = appLink(z, url);
  const hasWeb = !!safeUrl(state.settings[z + "_url"]);
  return h("div", { class: "zeit" },
    h("a", { class: "btn cta big", href: app.href, target: app.native ? null : "_blank", rel: "noopener" }, "Zeiterfassung · " + ZE[z]),
    app.native && hasWeb ? h("a", { class: "sub zeitweb", href: url, target: "_blank", rel: "noopener" }, "Stattdessen im Browser öffnen") : null);
}
/* Open the time-tracking vendor's native app when it is configured:
   Android starts the installed app by package name (falls back to the web address if it is missing),
   iOS opens the App Store page, which shows "Öffnen" when the app is installed. */
const IS_ANDROID = /Android/i.test(navigator.userAgent);
const IS_IOS = /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
/* Virtuagym (main app) – opens the app where possible, otherwise the web login. */
/* Month-end reminder: from two days before the month ends until the 1st, 10:00 (device time). */
function monthEndDeadline(now = new Date()) {
  const y = now.getFullYear(), m = now.getMonth();
  // Deadline of this month's close: 1st of next month, 10:00. After the 1st 10:00 the reminder is gone.
  const thisFirst = new Date(y, m, 1, 10, 0, 0);
  if (now < thisFirst) return thisFirst;                 // 1st of the month, before 10:00
  const next = new Date(y, m + 1, 1, 10, 0, 0);
  const start = new Date(y, m + 1, 1); start.setDate(start.getDate() - 2); // 00:00 two days before the 1st
  return now >= start ? next : null;
}
function monthEndBanner() {
  const dl = monthEndDeadline(); if (!dl) return null;
  const when = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "numeric", month: "numeric" }).format(dl);
  const z = state.me && state.me.zeiterfassung;
  const hrs = (dl - Date.now()) / 36e5;
  return h("div", { class: "monthend", role: "status" },
    h("div", { class: "me-ttl" }, "⏰ Monatsabschluss"),
    h("div", null, "Bitte trag alle deine Zeiten bis ", h("b", null, when + ", 10\u00a0Uhr"), " ein" + (z ? " (" + ZE[z] + ")" : "") + "."),
    hrs <= 24 ? h("div", { class: "me-sub" }, hrs < 1 ? "Weniger als eine Stunde!" : "Noch " + Math.floor(hrs) + " Stunden.") : null,
    z && state.route !== "heute" ? zeitButton() : null);
}
function vgButton() {
  const url = safeUrl(state.settings.virtuagym_url) || "https://virtuagym.com/login";
  const app = appLink("virtuagym", url);
  return h("div", { class: "zeit", style: "margin-top:10px" },
    h("a", { class: "btn small", href: app.href, target: app.native ? null : "_blank", rel: "noopener" }, "Virtuagym öffnen"),
    app.native ? h("a", { class: "sub zeitweb", href: url, target: "_blank", rel: "noopener" }, "im Browser") : null);
}
function appLink(z, url) {
  const pkg = String(state.settings[z + "_android"] || "").trim();
  const ios = safeUrl(state.settings[z + "_ios"]);
  if (IS_ANDROID && /^[a-zA-Z][\w.]+$/.test(pkg)) {
    // Chrome only hands "browsable" links to other apps. Try the app via its own web address (if it claims it),
    // otherwise fall back to the Play Store page, which shows "Öffnen" when the app is installed.
    const store = "https://play.google.com/store/apps/details?id=" + encodeURIComponent(pkg);
    const web = safeUrl(state.settings[z + "_url"]);
    if (web) { const u = new URL(web);
      return { native: true, href: "intent://" + u.host + u.pathname + u.search + "#Intent;scheme=https;package=" + pkg + ";S.browser_fallback_url=" + encodeURIComponent(store) + ";end" }; }
    return { native: true, href: store };
  }
  if (IS_IOS && ios) return { native: true, href: ios };
  return { native: false, href: url };
}
function tile(l, cls) {
  return h("a", { class: "tile" + (cls ? " " + cls : ""), href: safeUrl(l.url), target: "_blank", rel: "noopener" },
    h("div", null, h("div", { class: "t" }, l.title), l.note ? h("div", { class: "n" }, l.note) : null), h("div", { class: "sub", style: "color:inherit;opacity:.8;font-weight:800;font-size:11px;letter-spacing:.1em;text-transform:uppercase" }, "Öffnen →"));
}

/* ---------- views ---------- */
function viewHeute() {
  const t = todayKey(), now = Date.now();
  const ks = kurse(), tr = trials(), ws = schulTermine();
  const todayK = (ks || []).filter(e => dayKey(e.s) === t && !e.trial);
  const trialsToday = (tr || []).filter(l => l.date === t && l.status !== "Abgesagt");
  const wsToday = (ws || []).filter(w => dayKey(w.s) === t || (w.allDay && w.s <= now && w.e > now));
  const v = [h("h1", null, "Hallo " + ((state.me && state.me.name) || "") + "!"), h("p", { class: "sub", style: "margin:6px 0 0" }, fDayLong.format(new Date()))];
  v.push(zeitButton(), makeAlert(), isAdmin() && iwDue().length ? h("a", { class: "note", href: "#schulen", style: "display:block;margin-top:12px;text-decoration:none", onclick: () => { state.wsTab = "listen"; } },
    "🗂️ " + iwDue().length + (iwDue().length === 1 ? " archivierte Teilnehmerliste ist" : " archivierte Teilnehmerlisten sind") + " älter als 12 Monate – behalten oder löschen?") : null);
  if (haCfg() && hasArea("check")) v.push(h("a", { class: "btn big checkbtn", href: "#gym" }, "Feierabend-Check", haOpenCount() != null ? h("span", { class: "badge2" }, haOpenCount() ? haOpenCount() + " offen" : "✓ erledigt") : null));
  const backlog = Object.values(state.att).filter(a => !a.done).sort((x, y) => x.s - y.s);
  if (isAdmin() && backlog.length) { v.push(h("div", { class: "kicker" }, "Von Trainern abgehakt – in Virtuagym nachtragen", h("span", { class: "cnt" }, String(backlog.length)))); v.push(h("div", { class: "list" }, backlog.map(backlogCard))); }
  v.push(h("div", { class: "stats" },
    [["#training", todayK.length, "Kurse heute", "training"], ["#probe", trialsToday.length, "Probetrainings heute", "probe"],
     ["#schulen", wsToday.length, "Schul-Termine heute", "schulen"], ["#probe", upcomingTrials().filter(l => l.date <= addDaysKey(t, 7)).length, "Probetrainings 7 Tage", "probe"]]
      .filter(x => hasArea(x[3])).map(([href, n, l]) => h("a", { class: "stat", href }, h("span", { class: "bar" }), h("div", null, h("div", { class: "num" }, String(n)), h("div", { class: "lbl" }, l))))));
  if (hasArea("training")) {
    v.push(h("div", { class: "kicker" }, "Als Nächstes im Training"));
    if (!ks) v.push(noData("Virtuagym"));
    else { const next = todayK.filter(e => e.e > now); v.push(next.length ? h("div", { class: "list" }, next.map(e => eventCard(e))) : h("p", { class: "empty" }, "Heute keine Kurse mehr.")); }
  }
  if (trialsToday.length && hasArea("probe")) { v.push(h("div", { class: "kicker" }, "Probetrainings heute")); v.push(h("div", { class: "list" }, trialsToday.map(trialCard))); }
  if (wsToday.length && hasArea("schulen")) { v.push(h("div", { class: "kicker" }, "An Schulen heute")); v.push(h("div", { class: "list" }, wsToday.map(wsCard))); }
  return v;
}
/* ---------- Feierabend-Check (Home Assistant via edge function "ha") ---------- */
function haCfg() { try { const c = JSON.parse(state.settings.ha_config || ""); return c && c.tasks ? c : null; } catch { return null; } }
async function haFetch(payload) {
  const { data: s } = await sb.auth.getSession();
  const r = await fetch(cfg.supabaseUrl + "/functions/v1/ha", { method: "POST",
    headers: { "Content-Type": "application/json", apikey: cfg.supabaseKey, Authorization: "Bearer " + (s.session && s.session.access_token) }, body: JSON.stringify(payload) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ("Fehler " + r.status));
  return j;
}
/* ---------- Admin: Make scenarios (edge function "make") ---------- */
async function loadMake(force) {
  const m = state.make || (state.make = { list: null, err: null, at: 0, loading: false });
  if (m.loading || (!force && Date.now() - m.at < 10 * 60000)) return;
  m.loading = true; bgPaint();
  try {
    const { data: s } = await sb.auth.getSession();
    const r = await fetch(cfg.supabaseUrl + "/functions/v1/make", { method: "POST",
      headers: { "Content-Type": "application/json", apikey: cfg.supabaseKey, Authorization: "Bearer " + (s.session && s.session.access_token) }, body: "{}" });
    const j = await r.json().catch(() => ({}));
    if (j.error) { m.err = j.error; m.list = null; } else { m.list = j.scenarios || []; m.err = null; }
  } catch { m.err = "Make nicht erreichbar"; }
  m.at = Date.now(); m.loading = false; bgPaint();
}
const makeProblems = () => ((state.make && state.make.list) || []).filter(x => x.invalid || x.paused || x.lastStatus === 3 || x.dlq);
function makeAlert() {
  if (!isAdmin()) return null;
  const n = makeProblems().length; if (!n) return null;
  return h("a", { class: "note err", href: "#mehr", style: "display:block;margin-top:12px;text-decoration:none" },
    "⚠️ " + (n === 1 ? "1 Automation hat" : n + " Automationen haben") + " gerade ein Problem – Details unter Infos → Automationen.");
}
function makeBlock() {
  const m = state.make || {};
  const v = [h("div", { class: "kicker", id: "automationen" }, "Automationen (Make)", m.list ? h("span", { class: "cnt" }, String(m.list.length)) : null)];
  if (m.err === "no_token" || m.err === "bad_token") {
    v.push(h("div", { class: "note" }, m.err === "no_token" ? "Noch kein Make-Schlüssel hinterlegt." : "Der Make-Schlüssel wird nicht akzeptiert.",
      h("div", { class: "sub", style: "margin-top:6px" }, "In Make: Profil → API/MCP-Zugang → Token hinzufügen (Bereich „scenarios:read“). Den Token in Supabase unter Edge Functions → Secrets als MAKE_TOKEN speichern.")));
    return v;
  }
  if (m.err) { v.push(h("p", { class: "note err" }, m.err)); }
  if (!m.list) { v.push(h("p", { class: "sub" }, m.loading ? "Lade …" : "–")); return v; }
  const ST = { 1: ["OK", "ok"], 2: ["Warnung", "warn"], 3: ["Fehler", "live"] };
  v.push(h("div", { class: "list" }, m.list.map(x => {
    const [lbl, cls] = x.invalid ? ["Ungültig", "live"] : x.paused ? ["Pausiert", "warn"] : !x.active ? ["Aus", "muted"] : ST[x.lastStatus] || ["Noch nie", "muted"];
    const info = [x.lastRun ? "zuletzt " + ago(Date.parse(x.lastRun)) : "noch nicht gelaufen",
      x.next ? "nächster Lauf " + fDay.format(new Date(x.next)) + " " + fTime.format(new Date(x.next)) : (x.sched === "immediately" ? "startet bei Ereignis" : x.sched === "on-demand" ? "nur manuell" : "")].filter(Boolean).join(" · ");
    return h("div", { class: "lead" + (cls === "live" ? " bad" : "") },
      h("div", { class: "head" }, h("div", { class: "ttl", style: "min-width:0" }, x.name), h("span", { class: "pill " + cls }, lbl)),
      h("div", { class: "sub" }, info),
      x.errors7d ? h("div", { class: "sub", style: "color:var(--accent)" }, x.errors7d + (x.errors7d === 1 ? " Fehler" : " Fehler") + " in den letzten 7 Tagen") : null,
      x.dlq ? h("div", { class: "sub", style: "color:var(--accent)" }, x.dlq + " unvollständige Ausführung(en) warten in Make") : null,
      x.lastError && (x.lastStatus === 3 || x.errors7d) ? h("div", { class: "sub mono", style: "margin-top:4px;overflow-wrap:anywhere" }, "Letzter Fehler (" + ago(Date.parse(x.lastError.at)) + "): " + x.lastError.msg) : null,
      h("div", { class: "actions" }, h("a", { class: "btn small", href: "https://eu2.make.com/" + 2884947 + "/scenarios/" + x.id + "/edit", target: "_blank", rel: "noopener" }, "In Make öffnen")));
  })));
  v.push(h("div", { class: "actions" }, h("button", { class: "btn small", type: "button", disabled: !!m.loading, onclick: () => loadMake(true) }, m.loading ? "Lade …" : "Aktualisieren"),
    h("span", { class: "sub" }, m.at ? "Stand " + fTime.format(new Date(m.at)) : "")));
  return v;
}
async function loadHa(silent) {
  if (!haCfg() || state.ha.loading) return;
  state.ha.loading = true; if (!silent) paint();
  try { const j = await haFetch({ action: "states" }); state.ha.states = j.states || {}; state.ha.err = null; state.ha.at = Date.now(); }
  catch (e) { state.ha.err = "Home Assistant nicht erreichbar (" + e.message + ")"; }
  state.ha.loading = false; silent ? bgPaint() : paint();
}
setInterval(() => { if (state.session && state.route === "gym" && document.visibilityState === "visible") { if (state.gymTab === "putzen") loadPutz(true); else loadHa(true); } }, 20000);
const haState = id => (state.ha.states && state.ha.states[id]) || null;
function haOpenCount() {
  const c = haCfg(); if (!c || !state.ha.states) return null;
  const tasks = c.tasks.filter(t => (haState(t.id) || {}).state !== "Done").length;
  const checks = c.checks.filter(k => { const st = haState(k.id); return st && st.state !== "OK"; }).length;
  return tasks + checks;
}
function myDienstOption() {
  const c = haCfg(); const d = haState(c.dienst); const opts = (d && d.attrs && d.attrs.options) || [];
  const me = fold(state.me && state.me.name);
  return opts.find(o => fold(o) === me) || opts.find(o => me && fold(o).startsWith(me.slice(0, 3))) || null;
}
async function haCall(id, service, data, key) {
  state.ha.pending[key || id] = true; paint();
  try { await haFetch({ action: "call", entity: id, service, data }); }
  catch (e) { toast("Home Assistant: " + e.message); }
  delete state.ha.pending[key || id];
  await new Promise(r => setTimeout(r, 600));
  await loadHa(true);
}
async function ensureDienst() {
  const c = haCfg(); const mine = myDienstOption(); const cur = (haState(c.dienst) || {}).state;
  if (mine && cur !== mine) await haFetch({ action: "call", entity: c.dienst, service: "input_select.select_option", data: { option: mine } }).catch(() => {});
}
async function toggleTask(t) {
  const done = (haState(t.id) || {}).state === "Done";
  state.ha.pending[t.id] = true;
  if (state.ha.states && state.ha.states[t.id]) state.ha.states[t.id].state = done ? "To do" : "Done";
  paint();
  await ensureDienst();
  await haCall(t.id, "input_select.select_option", { option: done ? "To do" : "Done" });
}
/* ---------- Gym (Home Assistant): Feierabend-Check + Putzen ---------- */
function putzCfg() { try { const c = JSON.parse(state.settings.ha_putz || ""); return c && c.sections ? c : null; } catch { return null; } }
function viewGymHA() {
  const canCheck = hasArea("check") && !!haCfg(), canPutz = hasArea("putzen") && !!putzCfg();
  if (!canCheck) state.gymTab = "putzen"; else if (!canPutz) state.gymTab = "check";
  const v = [h("h1", null, "Gym")];
  if (canCheck && canPutz) v.push(h("div", { class: "chips", role: "group" }, [["check", "Feierabend-Check"], ["putzen", "Putzen"]].map(([k, l]) =>
    h("button", { class: "chip", type: "button", "aria-pressed": state.gymTab === k ? "true" : "false", onclick: () => { state.gymTab = k; paint(); if (k === "putzen") loadPutz(); else loadHa(); } }, l))));
  return v.concat(state.gymTab === "putzen" ? viewPutz() : viewCheck());
}
async function loadPutz(silent) {
  if (!putzCfg() || state.putz.loading) return;
  state.putz.loading = true; if (!silent) paint();
  try { const j = await haFetch({ action: "states", entity: "putzen" }); state.putz.states = j.states || {}; state.putz.err = null; state.putz.at = Date.now(); }
  catch (e) { state.putz.err = "Home Assistant nicht erreichbar (" + e.message + ")"; }
  state.putz.loading = false; silent ? bgPaint() : paint();
}
const PUTZ_NEXT = { "Offen": "Erledigt", "Erledigt": "Übersprungen", "Übersprungen": "Offen" };
async function cyclePutz(id) {
  const st = state.putz.states[id]; if (!st) return;
  const next = PUTZ_NEXT[st.state] || "Erledigt";
  st.state = next; state.putz.pending[id] = true; paint();
  await ensureDienst();
  try { await haFetch({ action: "call", entity: id, service: "input_select.select_option", data: { option: next } }); }
  catch (e) { toast("Home Assistant: " + e.message); }
  delete state.putz.pending[id];
  setTimeout(() => loadPutz(true), 600);
}
function viewPutz() {
  const c = putzCfg(); const P = state.putz;
  const v = [];
  if (P.err) v.push(h("p", { class: "note err" }, P.err));
  if (!P.states) return v.concat(h("div", { class: "list" }, [1, 2, 3].map(() => h("div", { class: "skel" }))));
  const ps = id => P.states[id] || {};
  if (c.hint && ps(c.hint.id).state === "on") v.push(h("p", { class: "note err" }, c.hint.text));
  const all = c.sections.flatMap(x => x.items), open = all.filter(id => ps(id).state === "Offen").length;
  v.push(h("div", { class: "checkhead " + (open ? "bad" : "good") }, open ? open + (open === 1 ? " Punkt offen" : " Punkte offen") : "✅ Alles geputzt",
    h("small", null, "Antippen wechselt: Offen → Erledigt → Übersprungen (nicht nötig) → Offen")));
  const d = state.ha.states && state.ha.states[c.dienst];
  v.push(h("div", { class: "actions", style: "margin-top:10px" },
    c.reset ? h("button", { class: "btn small", type: "button", onclick: async () => {
      if (!confirm(c.reset.confirm || "Alle Putzlisten zurücksetzen?")) return;
      try { await haFetch({ action: "call", entity: c.reset.id, service: "input_button.press" }); toast("Listen neu gestartet"); } catch (e) { toast(e.message); }
      setTimeout(() => loadPutz(true), 1200); } }, "🧹 " + (c.reset.label || "Heute Putztag")) : null));
  for (const sec of c.sections) {
    const o = sec.items.filter(id => ps(id).state === "Offen").length;
    v.push(h("div", { class: "kicker" }, sec.title, h("span", { class: "cnt" }, o ? o + " offen" : "✓")));
    v.push(h("div", { class: "list" }, sec.items.map(id => { const st = ps(id); const s0 = st.state || "–";
      const cls = s0 === "Erledigt" ? "done" : s0 === "Übersprungen" ? "skip" : "";
      return h("button", { class: "lead task putz " + cls, type: "button", disabled: !!P.pending[id], onclick: () => cyclePutz(id) },
        h("span", { class: "mark" + (s0 === "Erledigt" ? " yes" : "") }, s0 === "Erledigt" ? "✓" : s0 === "Übersprungen" ? "–" : ""),
        h("span", { class: "nm" }, (st.attrs && st.attrs.friendly_name) || id, h("small", { class: "stamp" }, s0))); })));
  }
  return v;
}
function viewCheck() {
  const c = haCfg();
  const v = [];
  if (!c) return v.concat(h("p", { class: "empty" }, "Noch nicht eingerichtet."));
  if (state.ha.err) v.push(h("p", { class: "note err" }, state.ha.err));
  if (!state.ha.states) return v.concat(h("div", { class: "list" }, [1, 2, 3].map(() => h("div", { class: "skel" }))));
  const open = haOpenCount();
  v.push(h("div", { class: "checkhead " + (open ? "bad" : "good") }, open ? "❗ Noch etwas zu tun" : "✅ Alles erledigt – schönen Feierabend!",
    h("small", null, "Stand " + fTime.format(new Date(state.ha.at)) + " · aktualisiert sich automatisch")));
  // Dienst
  const d = haState(c.dienst), mine = myDienstOption(), cur = d ? d.state : "—";
  v.push(h("div", { class: "kicker" }, "Wer hat Dienst?"));
  v.push(h("div", { class: "lead" }, h("div", { class: "head" }, h("div", { class: "ttl" }, cur && cur !== "—" ? cur : "Noch niemand gewählt"),
    mine && cur !== mine ? h("button", { class: "btn cta small", type: "button", disabled: !!state.ha.pending[c.dienst], onclick: () => haCall(c.dienst, "input_select.select_option", { option: mine }) }, "Ich habe Dienst") : (mine ? h("span", { class: "pill ok" }, "Du") : null)),
    !mine ? h("div", { class: "sub" }, "Dein Name ist in Home Assistant nicht als Trainer hinterlegt.") : null));
  // Hints
  const hints = (c.hints || []).filter(x => (haState(x.id) || {}).state === "on");
  if (hints.length) v.push(h("div", { class: "list", style: "margin-top:8px" }, hints.map(x => h("div", { class: "note err" }, x.text))));
  // Auto checks
  v.push(h("div", { class: "kicker" }, "Automatisch geprüft"));
  v.push(h("div", { class: "tiles" }, c.checks.map(k => { const st = haState(k.id); const ok = st && st.state === "OK";
    return h("div", { class: "tile chk" }, h("div", { class: "t" }, h("span", { class: "dot " + (st ? (ok ? "g" : "r") : "") }), k.label), h("div", { class: "n" }, st ? (ok ? "alles gut" : st.state) : "–")); })));
  if (c.fensterHinweis) v.push(h("p", { class: "note" }, c.fensterHinweis));
  // Tasks
  v.push(h("div", { class: "kicker" }, "Abhaken (antippen)"));
  v.push(h("div", { class: "list" }, c.tasks.map(t => { const st = haState(t.id); const done = st && st.state === "Done";
    return h("button", { class: "lead task" + (done ? " done" : ""), type: "button", disabled: !!state.ha.pending[t.id], onclick: () => toggleTask(t) },
      h("span", { class: "mark" + (done ? " yes" : "") }, done ? "✓" : ""),
      h("span", { class: "nm" }, t.label, h("small", { class: "stamp" }, done ? "Erledigt" + (st.changed ? " · " + stamp(null, st.changed).replace(/^jemand, /, "") : "") : "To do"))); })));
  // Robots
  v.push(h("div", { class: "kicker" }, "Roboter starten"));
  v.push(h("div", { class: "tiles" }, c.robots.map(rb => h("button", { class: "tile robot", type: "button", disabled: !!state.ha.pending[rb.id],
    onclick: () => { if (confirm(rb.confirm || (rb.label + " starten?"))) haCall(rb.id, rb.service).then(() => toast(rb.label + " gestartet")); } },
    h("div", { class: "t" }, "🤖 " + rb.label), h("div", { class: "n" }, state.ha.pending[rb.id] ? "startet …" : "Antippen zum Starten")))));
  v.push(h("p", { class: "sub", style: "margin-top:16px" }, "Alles wird direkt in Home Assistant gespeichert – die Feierabend-Warnung arbeitet damit weiter."));
  if (isAdmin()) v.push(h("div", { class: "box", style: "margin-top:12px" },
    h("div", { class: "sub" }, "Aufbau aus dem Home-Assistant-Dashboard „Trainer“ übernommen" + (c.syncedAt ? ": " + stamp(null, c.syncedAt).replace(/^jemand, /, "") : "") + " · automatisch stündlich."),
    h("button", { class: "btn small", type: "button", disabled: !!state.busy.hasync, onclick: syncHaConfig }, state.busy.hasync ? "Übernehme …" : "Jetzt aus Home Assistant übernehmen")));
  return v;
}
async function syncHaConfig() {
  state.busy.hasync = true; paint();
  try {
    const j = await haFetch({ action: "sync_config" });
    const r = await sb.from("app_settings").select("value").eq("key", "ha_config").single();
    if (r.data) state.settings.ha_config = r.data.value;
    toast("Übernommen: " + j.tasks + " Aufgaben, " + j.checks + " Prüfungen, " + j.robots + " Roboter");
    await loadHa(true);
  } catch (e) { toast("Übernehmen fehlgeschlagen: " + e.message); }
  state.busy.hasync = false; paint();
}
/* ---------- Chat: channels per area, realtime, push ---------- */
let chatSub = null;
async function loadChat() {
  const [ch, rd, ms] = await Promise.all([
    sb.from("chat_channels").select("*").order("sort"),
    sb.from("chat_reads").select("*"),
    sb.from("chat_messages").select("*").order("created_at", { ascending: false }).limit(400)
  ]);
  state.chat.channels = ch.data || [];
  state.chat.reads = Object.fromEntries((rd.data || []).map(r => [r.channel, r.last_read_at]));
  state.chat.msgs = (ms.data || []).reverse();
  state.chat.loaded = true;
  if (!chatSub) chatSub = sb.channel("chat-live").on("postgres_changes", { event: "INSERT", schema: "public", table: "chat_messages" }, p => {
      if (!state.chat.msgs.some(m => m.id === p.new.id)) state.chat.msgs.push(p.new);
      if (state.route === "chat" && state.chat.open === p.new.channel) markRead(); else paintKeepFocus("chatInput");
    }).on("postgres_changes", { event: "DELETE", schema: "public", table: "chat_messages" }, p => {
      state.chat.msgs = state.chat.msgs.filter(m => m.id !== p.old.id); paintKeepFocus("chatInput");
    }).subscribe();
  if (state.route === "chat") markRead();
  paintKeepFocus("chatInput");
}
function chatUnreadFor(ch) {
  const since = state.chat.reads[ch] ? Date.parse(state.chat.reads[ch]) : 0;
  const me = state.me && state.me.id;
  return state.chat.msgs.filter(m => m.channel === ch && m.user_id !== me && Date.parse(m.created_at) > since).length;
}
function chatUnread() { return state.chat.channels.reduce((n, c) => n + chatUnreadFor(c.id), 0); }
async function markRead() {
  const ch = state.chat.open; if (!ch || !state.me) return;
  const now = new Date().toISOString();
  state.chat.reads[ch] = now; paintKeepFocus("chatInput");
  await sb.from("chat_reads").upsert({ user_id: state.me.id, channel: ch, last_read_at: now });
}
async function sendChat() {
  const inp = document.getElementById("chatInput"); const body = (inp && inp.value || "").trim();
  if (!body || state.chat.sending) return;
  state.chat.sending = true;
  const r = await sb.from("chat_messages").insert({ channel: state.chat.open, user_id: state.me.id, user_name: state.me.name, body }).select().single();
  state.chat.sending = false;
  if (r.error) { toast("Senden nicht möglich"); return; }
  if (!state.chat.msgs.some(m => m.id === r.data.id)) state.chat.msgs.push(r.data);
  if (inp) inp.value = "";
  markRead(); setTimeout(() => window.scrollTo(0, document.body.scrollHeight), 50);
}
/* Push subscription */
function b64ToBytes(b64) { const p = "=".repeat((4 - b64.length % 4) % 4); const s0 = atob((b64 + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from(s0, c => c.charCodeAt(0)); }
async function checkPush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) { state.chat.push = "unsupported"; return; }
  try { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription();
    state.chat.push = sub && Notification.permission === "granted" ? "on" : (Notification.permission === "denied" ? "denied" : "off"); } catch { state.chat.push = "off"; }
  paintKeepFocus("chatInput");
}
async function enablePush() {
  try {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") { toast("Benachrichtigungen wurden nicht erlaubt"); await checkPush(); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = (await reg.pushManager.getSubscription()) || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(state.settings.vapid_public) });
    const j = sub.toJSON();
    const r = await sb.from("push_subscriptions").upsert({ endpoint: j.endpoint, user_id: state.me.id, p256dh: j.keys.p256dh, auth: j.keys.auth });
    if (r.error) throw new Error(r.error.message);
    toast("Benachrichtigungen aktiv");
  } catch (e) { toast("Aktivieren nicht möglich: " + e.message); }
  checkPush();
}
async function disablePush() {
  try { const reg = await navigator.serviceWorker.ready; const sub = await reg.pushManager.getSubscription();
    if (sub) { await sb.from("push_subscriptions").delete().eq("endpoint", sub.endpoint); await sub.unsubscribe(); } toast("Benachrichtigungen aus"); } catch {}
  checkPush();
}
function pushBox() {
  const st = state.chat.push;
  if (st === "on") return h("p", { class: "sub" }, "🔔 Benachrichtigungen sind auf diesem Handy aktiv. ", h("button", { class: "linkbtn", type: "button", onclick: disablePush }, "Ausschalten"));
  if (st === "unsupported") return h("p", { class: "note" }, IS_IOS ? "📲 Für Benachrichtigungen auf dem iPhone: App erst über Safari → Teilen → „Zum Home-Bildschirm“ hinzufügen und von dort öffnen." : "Dieses Gerät unterstützt keine Benachrichtigungen.");
  if (st === "denied") return h("p", { class: "note err" }, "Benachrichtigungen sind für die App blockiert. In den Handy-Einstellungen bei Chrome bzw. der App erlauben.");
  return h("div", { class: "note ok" }, h("div", null, "🔔 Bei neuen Nachrichten benachrichtigt werden?"),
    h("button", { class: "btn cta small", type: "button", style: "margin-top:8px", onclick: enablePush }, "Benachrichtigungen aktivieren"));
}
function viewChat() {
  const C = state.chat;
  if (!C.loaded) return [h("h1", null, "Chat"), h("div", { class: "list" }, [1, 2, 3].map(() => h("div", { class: "skel" })))];
  const ch = C.open && C.channels.find(c => c.id === C.open);
  if (!ch) {
    const v = [h("h1", null, "Chat"), pushBox()];
    v.push(h("div", { class: "list", style: "margin-top:12px" }, C.channels.map(c => {
      const last = [...C.msgs].reverse().find(m => m.channel === c.id); const n = chatUnreadFor(c.id);
      return h("a", { class: "doc chanrow", href: "#chat/" + c.id }, h("span", { class: "ic" }, "#"),
        h("div", { class: "body" }, h("div", { class: "t" }, c.name), h("div", { class: "n" }, last ? last.user_name + ": " + last.body.slice(0, 60) : "Noch keine Nachrichten")),
        n ? h("span", { class: "badge2" }, String(n)) : null);
    })));
    return v;
  }
  const msgs = C.msgs.filter(m => m.channel === ch.id);
  const v = [h("div", { class: "chathead" }, h("a", { class: "btn small", href: "#chat" }, "← Kanäle"), h("h1", { style: "margin:0" }, "# " + ch.name))];
  if (!msgs.length) v.push(h("p", { class: "empty", style: "margin-top:12px" }, "Noch keine Nachrichten in diesem Kanal."));
  let lastDay = null;
  const list = h("div", { class: "msgs" });
  for (const m of msgs) {
    const dk = dayKey(Date.parse(m.created_at));
    if (dk !== lastDay) { lastDay = dk; list.append(h("div", { class: "day", style: "text-align:center" }, keyLabel(dk))); }
    const mine = state.me && m.user_id === state.me.id;
    list.append(h("div", { class: "msg" + (mine ? " mine" : "") },
      mine ? null : h("div", { class: "who" }, m.user_name),
      h("div", { class: "txt" }, m.body),
      h("div", { class: "when" }, fTime.format(new Date(m.created_at)),
        mine || isAdmin() ? h("button", { class: "linkbtn", type: "button", "aria-label": "Nachricht löschen", onclick: async () => { if (!confirm("Nachricht löschen?")) return;
          const r = await sb.from("chat_messages").delete().eq("id", m.id); if (r.error) toast("Löschen nicht möglich"); else { C.msgs = C.msgs.filter(x => x.id !== m.id); paint(); } } }, " · löschen") : null)));
  }
  v.push(list);
  const inp = h("textarea", { id: "chatInput", rows: 1, maxlength: 2000, placeholder: "Nachricht an #" + ch.name, "aria-label": "Nachricht" });
  inp.addEventListener("keydown", e => { if (e.key === "Enter" && !e.shiftKey && !IS_ANDROID && !IS_IOS) { e.preventDefault(); sendChat(); } });
  v.push(h("div", { class: "composer" }, inp, h("button", { class: "btn cta", type: "button", onclick: sendChat }, "Senden")));
  setTimeout(() => { if (state.route === "chat" && !document.activeElement?.id) window.scrollTo(0, document.body.scrollHeight); }, 30);
  return v;
}
function viewGym() {
  const ks = kurse();
  const v = [h("h1", null, "Kurse im Gym"), vgButton()];
  if (!ks) return v.concat(noData("Virtuagym"));
  const t = todayKey();
  const days = [...new Set(ks.map(e => dayKey(e.s)))].filter(d => d >= t);
  const trainers = [...new Set(ks.map(e => e.trainer).filter(Boolean))].sort();
  v.push(h("div", { class: "chips", role: "group", "aria-label": "Tag" },
    ["alle", ...days].map(d => h("button", { class: "chip", type: "button", "aria-pressed": state.dayFilter === d ? "true" : "false",
      onclick: () => { state.dayFilter = d; paint(); } }, d === "alle" ? "Alle Tage" : keyLabel(d)))));
  v.push(trainerChips(trainers, "trainer", "syssport-tr"));
  const okT = trainerMatch("trainer", trainers);
  let list = ks.filter(e => dayKey(e.s) >= t && !e.trial);
  if (state.dayFilter !== "alle") list = list.filter(e => dayKey(e.s) === state.dayFilter);
  list = list.filter(e => okT([e.trainer]));
  if (!list.length) v.push(h("p", { class: "empty", style: "margin-top:12px" }, "Keine Kurse für diese Auswahl."));
  let cur = null;
  for (const e of list) {
    const k = dayKey(e.s);
    if (k !== cur) { cur = k; v.push(h("div", { class: "day" }, keyLabel(k) === fDay.format(new Date(e.s)) ? keyLabel(k) : keyLabel(k) + " · " + fDay.format(new Date(e.s)))); }
    v.push(h("div", { style: "margin-bottom:8px" }, eventCard(e)));
  }
  v.push(h("p", { class: "sub", style: "margin-top:16px" }, "Stand Virtuagym: " + ago(snapTime("kurse")) + ". Tippen zeigt die Teilnehmer."));
  return v;
}
/* Admin: start the HubSpot school sync right away (Make webhook; URL lives in app_settings, not in the public code). */
async function syncHubspotNow() {
  const url = safeUrl(state.settings.sync_hook_url);
  if (!url || state.busy.sync) return;
  state.busy.sync = true; paint();
  try { await fetch(url, { method: "POST", mode: "no-cors", body: JSON.stringify({ source: "app" }) }); toast("Abgleich läuft – neue Daten in ca. 20 Sekunden"); }
  catch { toast("Abgleich konnte nicht gestartet werden"); state.busy.sync = false; paint(); return; }
  setTimeout(async () => { state.busy.sync = false; await loadAll(true); toast("Schul-Daten aktualisiert"); }, 20000);
}
function syncButton() {
  if (!isAdmin() || !safeUrl(state.settings.sync_hook_url)) return null;
  return h("button", { class: "btn small", type: "button", disabled: !!state.busy.sync, onclick: syncHubspotNow }, state.busy.sync ? "Abgleich läuft …" : "HubSpot jetzt abgleichen");
}
function viewSchulen() {
  const ws = schulTermine(), ds = deals();
  const v = [h("h1", null, "Kurse an Schulen"), iwTabs()];
  if (state.wsTab === "listen") return v.concat(viewIwList());
  const sb0 = syncButton(); if (sb0) v.push(h("div", { class: "actions", style: "margin-top:10px" }, sb0));
  if (!ws && !ds) return v.concat(noData("Kalender/HubSpot"));
  const now = Date.now();
  const upcoming = (ws || []).filter(w => w.e > now - 12 * 3600e3);
  const names = [...new Set(upcoming.flatMap(w => w.team))].sort((a, b) => a.localeCompare(b, "de"));
  if (names.length) v.push(trainerChips(names, "wsTrainer", "syssport-wstr"));
  const okW = trainerMatch("wsTrainer", names);
  const filtered = state.wsTrainer !== "alle" && names.length && (state.wsTrainer === "meine" || names.includes(state.wsTrainer));
  const list = upcoming.filter(w => okW(w.team));
  // Termine (calendar) with HubSpot details
  v.push(h("div", { class: "kicker" }, "Termine", h("span", { class: "cnt" }, String(list.length))));
  if (!list.length) v.push(h("p", { class: "empty" }, !ws ? "Kalender noch nicht abgeglichen." : filtered ? "Keine Schul-Termine für diese Auswahl." : "Keine Schul-Termine in den nächsten Wochen."));
  let cur = null;
  for (const w of list) {
    const k = dayKey(w.s);
    if (k !== cur) { cur = k; v.push(h("div", { class: "day" }, keyLabel(k))); }
    v.push(h("div", { style: "margin-bottom:8px" }, wsCard(w)));
  }
  // Deals without an upcoming appointment: open requests, offers, confirmed but not yet in the calendar
  if (ds && filtered) v.push(h("p", { class: "sub", style: "margin-top:12px" }, "Anfragen & Aufträge ohne Termin sind ausgeblendet, solange nach Trainer gefiltert wird."));
  if (ds && !filtered) {
    const used = new Set(list.flatMap(w => matchDeals(w.title).map(d => d.id)));
    const order = Object.keys(DEAL_STAGES);
    const rest = ds.filter(d => !used.has(d.id)).sort((a, b) => order.indexOf(a.stage) - order.indexOf(b.stage));
    v.push(h("div", { class: "kicker" }, "Anfragen & Aufträge ohne Termin", h("span", { class: "cnt" }, String(rest.length))));
    v.push(rest.length ? h("div", { class: "list" }, rest.map(d => {
      const [st, cls] = DEAL_STAGES[d.stage] || ["–", "muted"];
      return h("div", { class: "lead" },
        h("div", { class: "head" }, h("div", { class: "ttl", style: "min-width:0" }, d.name), h("span", { class: "pill " + cls }, st)),
        d.termine ? h("div", { class: "sub" }, "Termine laut HubSpot: " + d.termine) : null,
        dealDetails(d, false),
        isAdmin() ? h("div", { class: "actions" }, h("a", { class: "btn small", href: "https://app.hubspot.com/contacts/" + HUBSPOT_PORTAL + "/record/0-3/" + encodeURIComponent(d.id), target: "_blank", rel: "noopener" }, "In HubSpot öffnen")) : null);
    })) : h("p", { class: "empty" }, "Alle Aufträge haben einen Termin im Kalender."));
  }
  v.push(h("p", { class: "sub", style: "margin-top:16px" }, "Stand Kalender: " + ago(snapTime("schulen")) + " · HubSpot: " + ago(snapTime("deals")) + "."));
  return v;
}
function viewProbe() {
  const tr = trials();
  const v = [h("h1", null, "Probeschüler")];
  if (!tr) return v.concat(noData("HubSpot"));
  const t = todayKey();
  v.push(h("div", { class: "chips", role: "group" },
    [["an", "Kommen noch"], ["war", "Waren da (30 Tage)"]].map(([k, l]) => h("button", { class: "chip", type: "button", "aria-pressed": state.probeTab === k ? "true" : "false",
      onclick: () => { state.probeTab = k; paint(); } }, l))));
  const list = state.probeTab === "an" ? tr.filter(l => l.date >= t && l.status !== "Abgesagt") : tr.filter(l => l.date < t).reverse();
  v.push(list.length ? h("div", { class: "list", style: "margin-top:12px" }, list.map(trialCard)) : h("p", { class: "empty", style: "margin-top:12px" }, "Niemand in dieser Liste."));
  v.push(h("p", { class: "sub", style: "margin-top:16px" }, "Stand HubSpot: " + ago(snapTime("probe")) + "."));
  return v;
}
async function openDoc(d) {
  const w = window.open("", "_blank");
  const { data, error } = await sb.storage.from("bibliothek").createSignedUrl(d.file_path, 600);
  if (error || !data) { if (w) w.close(); toast("Datei konnte nicht geöffnet werden"); return; }
  if (w) w.location = data.signedUrl; else location.href = data.signedUrl;
}
function docKind(d) { const x = (d.file_name.split(".").pop() || "").toUpperCase(); return x.length <= 4 ? x : "DATEI"; }
const telHref = p => "tel:" + String(p || "").replace(/[^\d+]/g, "");
/* WhatsApp links. On Android the user can pick which WhatsApp opens (stored per device):
   "" = system default, "com.whatsapp" = WhatsApp, "com.whatsapp.w4b" = WhatsApp Business. */
const WA_APPS = [["", "Standard (Handy entscheidet)"], ["ask", "Jedes Mal fragen (auch Dual-WhatsApp)"], ["com.whatsapp", "WhatsApp"], ["com.whatsapp.w4b", "WhatsApp Business"]];
function waPref() { try { return localStorage.getItem("syssport-wa") || ""; } catch { return ""; } }
function waNumber(p) { let d = String(p || "").replace(/[^\d+]/g, ""); if (d.startsWith("+")) d = d.slice(1); else if (d.startsWith("00")) d = d.slice(2); else if (d.startsWith("0")) d = "49" + d.slice(1); return d; }
function waLink(phone, text) {
  const num = phone ? waNumber(phone) : "";
  const web = "https://wa.me/" + num + (text ? "?text=" + encodeURIComponent(text) : "");
  const pkg = waPref();
  if (!pkg || pkg === "ask" || !IS_ANDROID) return web; // "ask": plain wa.me link lets Samsung show its own picker where supported
  const q = [num ? "phone=" + num : "", text ? "text=" + encodeURIComponent(text) : ""].filter(Boolean).join("&");
  // "ask": no package -> Android shows its app picker (WhatsApp, WhatsApp Business, Dual Messenger copy).
  return "intent://send/?" + q + "#Intent;scheme=whatsapp;" + (pkg === "ask" ? "" : "package=" + pkg + ";") + "S.browser_fallback_url=" + encodeURIComponent(web) + ";end";
}
const waHref = p => waLink(p);
/* Copy a phone number (international format) – fallback for apps a web link cannot reach, e.g. Samsung Dual Messenger. */
function copyNumBtn(phone, small) {
  const n = "+" + waNumber(phone);
  return h("button", { class: "btn" + (small ? " small" : ""), type: "button", onclick: async () => {
    try { await navigator.clipboard.writeText(n); toast("Nummer kopiert: " + n); } catch { toast(n); } } }, "Nr. kopieren");
}
function viewMehr() {
  const v = [h("h1", null, "Infos")];
  // Team
  v.push(h("div", { class: "kicker" }, "Team"));
  v.push(state.team.length ? h("div", { class: "list" }, state.team.map(t => h("div", { class: "lead" },
    h("div", { class: "head" }, h("div", { style: "min-width:0" }, h("div", { class: "ttl" }, t.name), t.role ? h("div", { class: "sub" }, t.role) : null),
      t.phone ? h("a", { class: "sub mono", href: telHref(t.phone) }, t.phone) : h("span", { class: "sub" }, "keine Nummer")),
    t.phone ? h("div", { class: "actions" }, h("a", { class: "btn small", href: telHref(t.phone) }, "Anrufen"), h("a", { class: "btn small", href: waHref(t.phone), target: "_blank", rel: "noopener" }, "WhatsApp"), copyNumBtn(t.phone, true)) : null,
    isAdmin() ? teamEdit(t) : null))) : h("p", { class: "empty" }, "Noch keine Kontakte."));
  if (isAdmin()) v.push(teamAdd());
  // Info items (e.g. tablet PINs)
  v.push(h("div", { class: "kicker" }, "Wichtige Infos"));
  v.push(state.infos.length ? h("div", { class: "list" }, state.infos.map(i => h("div", { class: "docrow" },
    h("div", { class: "doc" }, h("div", { class: "body" }, h("div", { class: "n" }, i.label), h("div", { class: "pin" }, i.value))),
    isAdmin() ? h("button", { class: "del", type: "button", "aria-label": i.label + " löschen", onclick: async () => {
      const r = await sb.from("info_items").delete().eq("id", i.id); if (r.error) toast("Löschen nicht möglich"); else { state.infos = state.infos.filter(x => x.id !== i.id); paint(); } } }, "✕") : null))) : h("p", { class: "empty" }, "Noch keine Infos."));
  if (isAdmin()) v.push(infoAdd());
  // Library
  const cats = ["Alle", ...[...new Set(state.docs.map(d => d.category))].sort()];
  const q = state.docQ.trim().toLowerCase();
  const docs = state.docs.filter(d => (state.docCat === "Alle" || d.category === state.docCat) &&
    (!q || (d.title + " " + (d.note || "") + " " + d.file_name).toLowerCase().includes(q)));
  v.push(h("div", { class: "kicker" }, "Bücherei", h("span", { class: "cnt" }, String(state.docs.length))));
  const search = h("input", { type: "search", id: "docSearch", placeholder: "Unterlage suchen", value: state.docQ, "aria-label": "Unterlagen durchsuchen" });
  search.addEventListener("input", e => { state.docQ = e.target.value; paintKeepFocus("docSearch"); });
  v.push(search);
  if (cats.length > 2) v.push(h("div", { class: "chips" }, cats.map(c => h("button", { class: "chip", type: "button", "aria-pressed": state.docCat === c ? "true" : "false", onclick: () => { state.docCat = c; paint(); } }, c))));
  v.push(h("div", { style: "height:8px" }));
  v.push(docs.length ? h("div", { class: "list" }, docs.map(d => {
    const btn = h("button", { class: "doc", type: "button", onclick: () => openDoc(d) }, h("span", { class: "ic" }, docKind(d)),
      h("div", { class: "body" }, h("div", { class: "t" }, d.title), h("div", { class: "n" }, [d.category, d.note, fmtSize(d.size)].filter(Boolean).join(" · "))));
    if (!isAdmin()) return btn;
    return h("div", { class: "docrow" }, btn, state.confirmDel === d.id
      ? h("button", { class: "btn danger", type: "button", onclick: () => deleteDoc(d) }, "Löschen?")
      : h("button", { class: "del", type: "button", "aria-label": d.title + " löschen", onclick: () => { state.confirmDel = d.id; paint(); } }, "✕"));
  })) : h("p", { class: "empty" }, q ? "Nichts gefunden." : "Noch keine Unterlagen."));
  if (isAdmin()) v.push(uploadForm());
  // Tools
  const z = state.me && state.me.zeiterfassung;
  const tools = state.links.filter(l => l.cat === "tools");
  v.push(h("div", { class: "kicker" }, "Zeiterfassung"));
  v.push(z ? zeitButton() : h("p", { class: "empty" }, "Für dich ist noch keine Zeiterfassung hinterlegt."));
  if (tools.length) { v.push(h("div", { class: "kicker" }, "Apps & Links")); v.push(h("div", { class: "tiles" }, tools.map(l => tile(l)))); }
  if (isAdmin()) v.push(...adminView());
  if (IS_ANDROID) {
    v.push(h("div", { class: "kicker" }, "WhatsApp öffnen mit"));
    const sel = h("select", { "aria-label": "WhatsApp öffnen mit", onchange: e => { try { localStorage.setItem("syssport-wa", e.target.value); } catch {} toast("Gespeichert – gilt für dieses Handy"); paint(); } },
      WA_APPS.map(([v2, l]) => h("option", { value: v2 }, l)));
    sel.value = waPref(); v.push(sel);
    v.push(h("p", { class: "sub", style: "margin-top:6px" }, "Gilt nur für dieses Handy. „Jedes Mal fragen“ zeigt – wo das Handy es unterstützt – die Auswahl inklusive Dual-WhatsApp. Klappt das nicht: „Nr. kopieren“ antippen und die Nummer im Dual-WhatsApp einfügen."));
  }
  v.push(h("div", { class: "kicker" }, "Konto"));
  v.push(h("p", { class: "sub" }, "Angemeldet als " + (state.me ? state.me.email : "")));
  v.push(h("button", { class: "btn", type: "button", style: "margin-top:8px", onclick: async () => { await sb.auth.signOut(); } }, "Abmelden"));
  return v;
}
function teamEdit(t) {
  const f = h("form", { class: "row", style: "margin-top:4px" },
    h("input", { type: "text", name: "phone", value: t.phone || "", placeholder: "Telefonnummer", inputmode: "tel", maxlength: 40, "aria-label": "Telefonnummer " + t.name }),
    h("div", { class: "actions", style: "flex:none;min-width:0" },
      h("button", { class: "btn small", type: "submit" }, "Speichern"),
      h("button", { class: "btn small danger", type: "button", onclick: async () => {
        if (!confirm(t.name + " aus dem Team-Block entfernen?")) return;
        const r = await sb.from("team_contacts").delete().eq("id", t.id); if (r.error) toast("Löschen nicht möglich"); else { state.team = state.team.filter(x => x.id !== t.id); paint(); } } }, "Entfernen")));
  f.addEventListener("submit", async e => {
    e.preventDefault();
    const phone = f.elements["phone"].value.trim() || null;
    const r = await sb.from("team_contacts").update({ phone }).eq("id", t.id);
    if (r.error) toast("Speichern nicht möglich"); else { t.phone = phone; toast("Gespeichert"); paint(); }
  });
  return f;
}
function teamAdd() {
  const f = h("form", { class: "box" }, h("div", { class: "kicker", style: "margin:0" }, "Kontakt hinzufügen"),
    h("div", { class: "row" }, h("input", { type: "text", name: "name", placeholder: "Name", required: true, maxlength: 60 }),
      h("input", { type: "text", name: "phone", placeholder: "Telefonnummer", inputmode: "tel", maxlength: 40 })),
    h("input", { type: "text", name: "role", placeholder: "Funktion (optional), z. B. Gym-Leitung", maxlength: 60 }),
    h("button", { class: "btn cta", type: "submit" }, "Hinzufügen"));
  f.addEventListener("submit", async e => {
    e.preventDefault();
    const name = f.elements["name"].value.trim(); if (!name) return;
    const r = await sb.from("team_contacts").insert({ name, phone: f.elements["phone"].value.trim() || null, role: f.elements["role"].value.trim() || null, sort: 50 + state.team.length }).select().single();
    if (r.error) { toast("Speichern nicht möglich"); return; }
    state.team.push(r.data); toast("Hinzugefügt"); paint();
  });
  return f;
}
function infoAdd() {
  const f = h("form", { class: "box" }, h("div", { class: "kicker", style: "margin:0" }, "Info hinzufügen"),
    h("div", { class: "row" }, h("input", { type: "text", name: "label", placeholder: "Bezeichnung, z. B. WLAN-Passwort", required: true, maxlength: 80 }),
      h("input", { type: "text", name: "value", placeholder: "Wert", required: true, maxlength: 200 })),
    h("button", { class: "btn cta", type: "submit" }, "Hinzufügen"));
  f.addEventListener("submit", async e => {
    e.preventDefault();
    const label = f.elements["label"].value.trim(), value = f.elements["value"].value.trim(); if (!label || !value) return;
    const r = await sb.from("info_items").insert({ label, value, sort: 50 + state.infos.length }).select().single();
    if (r.error) { toast("Speichern nicht möglich"); return; }
    state.infos.push(r.data); toast("Hinzugefügt"); paint();
  });
  return f;
}
/* Upload form state lives in state.up, so a repaint (e.g. when returning from the phone's file picker) keeps the selection. */
function uploadForm() {
  const U = state.up || (state.up = { file: null, title: "", cat: "", note: "" });
  const cats = [...new Set(state.docs.map(d => d.category))].sort();
  const dl = h("datalist", { id: "catList" }, cats.map(c => h("option", { value: c })));
  const fileIn = h("input", { type: "file", id: "upFile", style: "display:none" });
  // Read the file right away: files from cloud providers (Drive, mail attachments) can become unreadable later on Android.
  fileIn.addEventListener("change", async () => {
    const f0 = fileIn.files && fileIn.files[0]; if (!f0) return;
    if (f0.size > 50 * 1024 * 1024) { toast("Datei ist größer als 50 MB"); return; }
    U.reading = true; paint();
    try {
      const buf = await Promise.race([f0.arrayBuffer(), new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 30000))]);
      U.file = { name: f0.name, size: f0.size, type: f0.type || "application/octet-stream", blob: new Blob([buf], { type: f0.type || "application/octet-stream" }) };
      if (!U.title) U.title = f0.name.replace(/\.[^.]+$/, "");
    } catch { toast("Datei konnte nicht gelesen werden. Bitte die Datei erst aufs Handy herunterladen (z. B. in „Downloads“) und dort auswählen."); }
    U.reading = false; paint();
  });
  const bind = (id, key, attrs) => { const el = h("input", { type: "text", id, value: U[key], ...attrs }); el.addEventListener("input", () => { U[key] = el.value; }); return el; };
  const f = h("form", { class: "box" },
    h("div", { class: "kicker", style: "margin:0" }, "Unterlage hochladen"),
    fileIn,
    h("button", { class: "btn filepick", type: "button", disabled: !!U.reading, onclick: () => fileIn.click() }, U.reading ? "Datei wird gelesen …" : U.file ? "📄 " + U.file.name + " (" + fmtSize(U.file.size) + ") – ändern" : "📎 Datei auswählen"),
    bind("upTitle", "title", { placeholder: "Titel, z. B. Notfallplan Gym", maxlength: 100 }),
    h("div", { class: "row" }, bind("upCat", "cat", { placeholder: "Kategorie, z. B. Abläufe", list: "catList", maxlength: 40 }), dl,
      bind("upNote", "note", { placeholder: "Kurzinfo (optional)", maxlength: 140 })),
    h("button", { class: "btn cta", type: "submit", disabled: !!state.busy.upload || !U.file }, state.busy.upload ? "Lade hoch …" : "Hochladen"));
  f.addEventListener("submit", async e => {
    e.preventDefault();
    const file = U.file;
    if (!file) { toast("Bitte eine Datei auswählen"); return; }
    if (file.size > 50 * 1024 * 1024) { toast("Datei ist größer als 50 MB"); return; }
    const title = U.title.trim() || file.name.replace(/\.[^.]+$/, "");
    const category = U.cat.trim() || "Allgemein";
    const note = U.note.trim() || null;
    const safe = file.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\w.-]+/g, "_").slice(-80) || "datei";
    const path = crypto.randomUUID() + "/" + safe;
    state.busy.upload = true; paint();
    let up;
    try {
      up = await Promise.race([sb.storage.from("bibliothek").upload(path, file.blob, { contentType: file.type }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("Zeitüberschreitung – bitte Internetverbindung prüfen und erneut versuchen")), 60000))]);
    } catch (err) { up = { error: err }; }
    if (up.error) { state.busy.upload = false; toast("Hochladen fehlgeschlagen: " + up.error.message); paint(); return; }
    const ins = await sb.from("documents").insert({ title, category, note, file_path: path, file_name: file.name, mime: file.type, size: file.size, uploaded_by: state.me.id }).select().single();
    state.busy.upload = false;
    if (ins.error) { await sb.storage.from("bibliothek").remove([path]); toast("Speichern fehlgeschlagen: " + ins.error.message); paint(); return; }
    state.docs.push(ins.data); state.docs.sort((a, b) => a.category.localeCompare(b.category) || a.title.localeCompare(b.title));
    state.up = null;
    toast("Hochgeladen – alle Trainer sehen es jetzt"); paint();
  });
  return f;
}
async function deleteDoc(d) {
  state.confirmDel = null;
  const r = await sb.from("documents").delete().eq("id", d.id);
  if (r.error) { toast("Löschen nicht möglich"); paint(); return; }
  await sb.storage.from("bibliothek").remove([d.file_path]);
  state.docs = state.docs.filter(x => x.id !== d.id); toast("Gelöscht"); paint();
}

/* ---------- admin ---------- */
async function adminCall(action, id) {
  const { data: s } = await sb.auth.getSession();
  const r = await fetch(cfg.supabaseUrl + "/functions/v1/admin", { method: "POST",
    headers: { "Content-Type": "application/json", apikey: cfg.supabaseKey, Authorization: "Bearer " + (s.session && s.session.access_token) },
    body: JSON.stringify({ action, id }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || "Fehler");
  return j;
}
function shareCode(name, email, code) {
  const appUrl = location.origin + location.pathname;
  const text = "Hallo " + name + "! Dein Zugang zur sysSport Trainer-App:\n" + appUrl + "\nAuf „Erstes Mal hier“ tippen, E-Mail " + email + " und Code " + code + " eingeben und ein Passwort wählen. Danach im Browser-Menü „Zum Startbildschirm hinzufügen“.";
  return h("div", { class: "actions" },
    h("button", { class: "btn small", type: "button", onclick: async () => { try { await navigator.clipboard.writeText(text); toast("Text kopiert"); } catch { toast("Kopieren nicht möglich"); } } }, "Text kopieren"),
    h("a", { class: "btn small", href: waLink(null, text), target: "_blank", rel: "noopener" }, "Per WhatsApp senden"));
}
function areaPicker(current, onsave) {
  return h("div", { class: "areas" }, h("div", { class: "lbl" }, "Sieht diese Bereiche:"),
    h("div", { class: "chips", style: "margin-top:4px;flex-wrap:wrap" }, AREAS.map(([k, l]) => {
      const on = current.includes(k);
      return h("button", { class: "chip", type: "button", "aria-pressed": on ? "true" : "false",
        onclick: () => onsave(on ? current.filter(x => x !== k) : [...current, k]) }, (on ? "✓ " : "") + l); })));
}
function zeSelect(value, onchange) {
  const s = h("select", { "aria-label": "Zeiterfassung", onchange: e => onchange(e.target.value || null) },
    h("option", { value: "" }, "Keine Zeiterfassung"), h("option", { value: "timetrack" }, "Timetrack"), h("option", { value: "crewmaster" }, "Crewmeister"));
  s.value = value || ""; return s;
}
function adminView() {
  const a = state.admin;
  const v = [h("div", { class: "kicker" }, "Admin · Trainer", h("span", { class: "cnt" }, a.loaded ? String(a.profiles.length) : ""))];
  if (!a.loaded) { v.push(h("p", { class: "sub" }, "Lade …")); return v; }
  if (a.lastCode) v.push(h("div", { class: "note ok" }, h("div", null, "Einladungscode für " + a.lastCode.name + ":"), h("div", { class: "code" }, a.lastCode.code), shareCode(a.lastCode.name, a.lastCode.email, a.lastCode.code)));
  v.push(h("div", { class: "list" }, a.profiles.map(p => h("div", { class: "lead" },
    h("div", { class: "head" }, h("div", { style: "min-width:0" }, h("div", { class: "ttl" }, p.name), h("div", { class: "sub" }, p.email)),
      h("span", { class: "pill " + (p.active ? (p.role === "admin" ? "live" : "ok") : "muted") }, p.active ? (p.role === "admin" ? "Admin" : "Trainer") : "Gesperrt")),
    zeSelect(p.zeiterfassung, async val => {
      const r = await sb.from("profiles").update({ zeiterfassung: val }).eq("id", p.id);
      if (r.error) toast("Speichern nicht möglich"); else { p.zeiterfassung = val; if (p.id === state.me.id) state.me.zeiterfassung = val; toast("Gespeichert"); paint(); }
    }),
    h("label", { class: "chk", style: "margin-top:8px" }, h("input", { type: "checkbox", checked: !!p.virtuagym, onchange: async e => {
      const val = e.target.checked; const r = await sb.from("profiles").update({ virtuagym: val }).eq("id", p.id);
      if (r.error) { toast("Speichern nicht möglich"); e.target.checked = !val; return; }
      p.virtuagym = val; if (p.id === state.me.id) state.me.virtuagym = val;
      toast(val ? p.name + " bestätigt in Virtuagym – kein Abhaken in der App" : p.name + " kann in der App abhaken"); paint();
    } }), "Hat eigenen Virtuagym-Zugang (hakt dort ab, nicht in der App)"),
    p.role === "admin" ? h("div", { class: "sub" }, "Admins sehen alle Bereiche.") : areaPicker(p.areas || DEFAULT_AREAS, async list => {
      const r = await sb.from("profiles").update({ areas: list }).eq("id", p.id);
      if (r.error) toast("Speichern nicht möglich"); else { p.areas = list; toast("Bereiche gespeichert"); paint(); }
    }),
    p.id === state.me.id ? null : h("div", { class: "actions" },
      h("button", { class: "btn small", type: "button", onclick: async () => {
        try { const j = await adminCall("reset", p.id); a.lastCode = { name: p.name, email: p.email, code: j.code }; await loadAdmin(); toast("Zugang zurückgesetzt"); } catch (e) { toast(e.message); } } }, "Zugang zurücksetzen"),
      h("button", { class: "btn small " + (p.active ? "danger" : ""), type: "button", onclick: async () => {
        try { await adminCall(p.active ? "lock" : "unlock", p.id); await loadAdmin(); toast(p.active ? "Gesperrt" : "Entsperrt"); } catch (e) { toast(e.message); } } }, p.active ? "Sperren" : "Entsperren"))))));
  if (a.invites.length) {
    v.push(h("div", { class: "day" }, "Offene Einladungen"));
    v.push(h("div", { class: "list" }, a.invites.map(i => h("div", { class: "lead" },
      h("div", { class: "head" }, h("div", { style: "min-width:0" }, h("div", { class: "ttl" }, i.name), h("div", { class: "sub" }, i.email)), h("span", { class: "code", style: "font-size:20px" }, i.code)),
      shareCode(i.name, i.email, i.code),
      h("div", { class: "actions" }, h("button", { class: "btn small danger", type: "button", onclick: async () => { await sb.from("invites").delete().eq("email", i.email); loadAdmin(); } }, "Einladung löschen"))))));
  }
  const f = h("form", { class: "box" },
    h("div", { class: "kicker", style: "margin:0" }, "Trainer einladen"),
    h("div", { class: "row" }, h("input", { type: "text", id: "invName", placeholder: "Vorname", required: true, maxlength: 40 }),
      h("input", { type: "email", id: "invEmail", placeholder: "E-Mail", required: true })),
    h("div", { class: "row" }, zeSelect(null, () => {}), h("select", { id: "invRole", "aria-label": "Rolle" }, h("option", { value: "trainer" }, "Trainer"), h("option", { value: "admin" }, "Admin"))),
    h("div", { class: "areas" }, h("div", { class: "lbl" }, "Bereiche:"), h("div", { class: "chkrow" }, AREAS.map(([k, l]) =>
      h("label", { class: "chk" }, h("input", { type: "checkbox", name: "invArea", value: k, checked: DEFAULT_AREAS.includes(k) }), l)))),
    h("label", { class: "chk" }, h("input", { type: "checkbox", id: "invVg" }), "Hat eigenen Virtuagym-Zugang (hakt dort ab, nicht in der App)"),
    h("button", { class: "btn cta", type: "submit" }, "Einladung erstellen"));
  f.querySelector("select").id = "invZe";
  f.addEventListener("submit", async e => {
    e.preventDefault();
    const name = f.querySelector("#invName").value.trim(), email = f.querySelector("#invEmail").value.trim().toLowerCase();
    if (!name || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { toast("Bitte Name und gültige E-Mail angeben"); return; }
    const code = newCode();
    const areas = [...f.querySelectorAll("input[name=invArea]:checked")].map(x => x.value);
    const r = await sb.from("invites").upsert({ email, name, role: f.querySelector("#invRole").value, zeiterfassung: f.querySelector("#invZe").value || null, areas, virtuagym: f.querySelector("#invVg").checked, code, used_at: null });
    if (r.error) { toast("Einladung nicht möglich: " + r.error.message); return; }
    a.lastCode = { name, email, code }; await loadAdmin(); window.scrollTo(0, 0); paint();
  });
  v.push(f);
  // Settings: Zeiterfassung URLs
  const sf = h("form", { class: "box" },
    h("div", { class: "kicker", style: "margin:0" }, "Zeiterfassung & Apps"),
    h("label", { class: "f" }, "Timetrack-Adresse (Web)", h("input", { type: "url", id: "setTT", value: state.settings.timetrack_url || "", placeholder: "https://…" })),
    h("label", { class: "f" }, "Crewmeister-Adresse (Web)", h("input", { type: "url", id: "setCM", value: state.settings.crewmaster_url || "", placeholder: "https://…" })),
    h("label", { class: "f" }, "Timetrack-App Android (Paketname, aus der Play-Store-Adresse „id=…“)", h("input", { type: "text", id: "setTTa", value: state.settings.timetrack_android || "", placeholder: "z. B. de.firma.app" })),
    h("label", { class: "f" }, "Timetrack-App iPhone (App-Store-Link)", h("input", { type: "url", id: "setTTi", value: state.settings.timetrack_ios || "", placeholder: "https://apps.apple.com/…" })),
    h("label", { class: "f" }, "Crewmeister-App Android (Paketname)", h("input", { type: "text", id: "setCMa", value: state.settings.crewmaster_android || "", placeholder: "com.crewmeister.timetrackCM" })),
    h("label", { class: "f" }, "Crewmeister-App iPhone (App-Store-Link)", h("input", { type: "url", id: "setCMi", value: state.settings.crewmaster_ios || "", placeholder: "https://apps.apple.com/…" })),
    h("div", { class: "kicker", style: "margin:14px 0 0" }, "Virtuagym"),
    h("label", { class: "f" }, "Virtuagym-Adresse (Web, optional)", h("input", { type: "url", id: "setVG", value: state.settings.virtuagym_url || "", placeholder: "https://virtuagym.com/login" })),
    h("label", { class: "f" }, "Virtuagym-App Android (Paketname)", h("input", { type: "text", id: "setVGa", value: state.settings.virtuagym_android || "", placeholder: "digifit.virtuagym.client.android" })),
    h("label", { class: "f" }, "Virtuagym-App iPhone (App-Store-Link)", h("input", { type: "url", id: "setVGi", value: state.settings.virtuagym_ios || "", placeholder: "https://apps.apple.com/…" })),
    h("button", { class: "btn cta", type: "submit" }, "Speichern"));
  sf.addEventListener("submit", async e => {
    e.preventDefault();
    const vals = { timetrack_url: sf.querySelector("#setTT").value.trim(), crewmaster_url: sf.querySelector("#setCM").value.trim(),
      timetrack_ios: sf.querySelector("#setTTi").value.trim(), crewmaster_ios: sf.querySelector("#setCMi").value.trim(),
      virtuagym_url: sf.querySelector("#setVG").value.trim(), virtuagym_ios: sf.querySelector("#setVGi").value.trim() };
    if (Object.values(vals).some(x => x && !safeUrl(x))) { toast("Adressen müssen mit https:// beginnen"); return; }
    const pk = { timetrack_android: sf.querySelector("#setTTa").value.trim(), crewmaster_android: sf.querySelector("#setCMa").value.trim(), virtuagym_android: sf.querySelector("#setVGa").value.trim() };
    if (Object.values(pk).some(x => x && !/^[a-zA-Z][\w.]+$/.test(x))) { toast("Paketname ungültig (nur Buchstaben, Ziffern, Punkte)"); return; }
    Object.assign(vals, pk);
    const rs = await Promise.all(Object.entries(vals).map(([key, value]) => sb.from("app_settings").update({ value }).eq("key", key)));
    if (rs.some(r => r.error)) { toast("Speichern nicht möglich"); return; }
    Object.assign(state.settings, vals); toast("Gespeichert"); paint();
  });
  v.push(sf);
  // Links
  const lf = h("form", { class: "box" },
    h("div", { class: "kicker", style: "margin:0" }, "Link hinzufügen"),
    h("input", { type: "text", id: "lTitle", placeholder: "Titel, z. B. Licht Halle", required: true, maxlength: 60 }),
    h("input", { type: "url", id: "lUrl", placeholder: "https://…", required: true }),
    h("div", { class: "row" }, h("select", { id: "lCat", "aria-label": "Bereich" }, h("option", { value: "tools" }, "Apps & Links")),
      h("input", { type: "text", id: "lNote", placeholder: "Kurzinfo (optional)", maxlength: 80 })),
    h("button", { class: "btn cta", type: "submit" }, "Speichern"));
  lf.addEventListener("submit", async e => {
    e.preventDefault();
    const url = safeUrl(lf.querySelector("#lUrl").value), title = lf.querySelector("#lTitle").value.trim();
    if (!title || !url) { toast("Titel und https://-Adresse angeben"); return; }
    const r = await sb.from("links").insert({ title, url, cat: lf.querySelector("#lCat").value, note: lf.querySelector("#lNote").value.trim() || null }).select().single();
    if (r.error) { toast("Speichern nicht möglich"); return; }
    state.links.push(r.data); toast("Gespeichert"); paint();
  });
  v.push(lf);
  if (state.links.length) v.push(h("div", { class: "list", style: "margin-top:8px" }, state.links.map(l => h("div", { class: "docrow" },
    h("a", { class: "doc", href: safeUrl(l.url), target: "_blank", rel: "noopener" }, h("span", { class: "ic" }, l.cat === "ha" ? "HA" : "LINK"), h("div", { class: "body" }, h("div", { class: "t" }, l.title), h("div", { class: "n" }, l.url))),
    h("button", { class: "del", type: "button", "aria-label": l.title + " löschen", onclick: async () => {
      const r = await sb.from("links").delete().eq("id", l.id); if (r.error) toast("Löschen nicht möglich"); else { state.links = state.links.filter(x => x.id !== l.id); paint(); } } }, "✕")))));
  // Label colours for workshop material
  const cf = h("form", { class: "box" }, h("div", { class: "kicker", style: "margin:0" }, "Anhängerfarben für Workshop-Material"),
    state.colors.length ? h("div", { class: "list" }, state.colors.map(c => h("div", { class: "docrow" },
      h("div", { class: "doc" }, h("span", { class: "swatch", style: "background:" + c.hex }), h("div", { class: "body" }, h("div", { class: "t" }, c.name), h("div", { class: "n" }, c.hex))),
      h("button", { class: "del", type: "button", "aria-label": c.name + " löschen", onclick: async () => {
        const r = await sb.from("label_colors").delete().eq("id", c.id); if (r.error) toast("Löschen nicht möglich"); else { state.colors = state.colors.filter(x => x.id !== c.id); paint(); } } }, "✕")))) : null,
    h("div", { class: "row" }, h("input", { type: "text", name: "cname", placeholder: "Name, z. B. Türkis", maxlength: 30, required: true }),
      h("input", { type: "color", name: "chex", value: "#00A3A3", "aria-label": "Farbe", style: "min-width:60px;flex:none;height:44px" })),
    h("button", { class: "btn cta", type: "submit" }, "Farbe hinzufügen"));
  cf.addEventListener("submit", async e => {
    e.preventDefault();
    const name = cf.elements["cname"].value.trim(), hex = cf.elements["chex"].value.toUpperCase();
    if (!name || !/^#[0-9A-F]{6}$/.test(hex)) return;
    const r = await sb.from("label_colors").insert({ name, hex, sort: 100 + state.colors.length }).select().single();
    if (r.error) { toast("Speichern nicht möglich"); return; }
    state.colors.push(r.data); toast("Farbe hinzugefügt"); paint();
  });
  v.push(cf);
  const st = ["kurse", "probe", "schulen", "deals", "contacts"].map(k => (({ kurse: "Virtuagym", probe: "Probeschüler", schulen: "Kalender Schulen", deals: "Schul-Aufträge", contacts: "Ansprechpartner" })[k]) + ": " + (state.snaps[k] ? ago(snapTime(k)) : "noch nie"));
  v.push(h("div", { class: "kicker" }, "Abgleich (Make)"), h("p", { class: "sub" }, st.join(" · ")), syncButton());
  v.push(...makeBlock());
  return v;
}

/* ---------- shell ---------- */
const ICONS = {
  heute: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
  gym: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="17"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>',
  schulen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 9l10-5 10 5-10 5z"/><path d="M6 11v5c0 1.5 3 3 6 3s6-1.5 6-3v-5"/></svg>',
  probe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="8" r="4"/><path d="M2 21c0-4 3-7 7-7s7 3 7 7M19 8v6M16 11h6"/></svg>',
  mehr: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z"/></svg>'
};
ICONS.training = ICONS.gym;
ICONS.gym = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10l9-6 9 6v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M9 21v-6h6v6"/><path d="M8 11h.01M16 11h.01"/></svg>';
ICONS.chat = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';
ICONS.eye = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
ICONS.refresh = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>';
const ALL_TABS = [["heute", "Heute"], ["training", "Training"], ["schulen", "Schulen"], ["probe", "Probe"], ["gym", "Gym"], ["mehr", "Infos"]];
const tabAllowed = k => k === "heute" || k === "mehr" || (k === "gym" ? (hasArea("check") && !!haCfg()) || (hasArea("putzen") && !!putzCfg()) : hasArea(k));
const visibleTabs = () => ALL_TABS.filter(([k]) => tabAllowed(k));
const TABS = ALL_TABS;
function icon(k) { const s = document.createElement("span"); s.innerHTML = ICONS[k]; return s.firstChild; }

function paint() {
  const app = $("#app");
  if (!state.session) { document.body.className = "auth"; app.replaceChildren(viewAuth()); return; }
  document.body.className = "";
  if (!state.loading && (!state.me || !state.me.active)) {
    app.replaceChildren(h("div", { class: "auth-wrap" }, h("h1", null, "Kein Zugriff"),
      h("p", { class: "note err" }, "Dein Zugang ist gesperrt oder noch nicht freigeschaltet. Bitte melde dich bei René."),
      h("button", { class: "btn", type: "button", onclick: () => sb.auth.signOut() }, "Abmelden")));
    return;
  }
  const parts = [];
  if (state.snaps.kurse) parts.push("Virtuagym " + ago(snapTime("kurse")));
  if (state.snaps.probe) parts.push("HubSpot " + ago(snapTime("probe")));
  const header = h("header", { class: "top" }, h("div", { class: "wrap" },
    h("div", { class: "brand" }, h("b", null, "sysSport ", h("span", null, "Trainer")), h("span", { class: "stand" }, state.loading ? "Lade …" : (parts.length ? "Stand: " + parts.join(" · ") : "Noch kein Abgleich"))),
    h("a", { class: "iconbtn chatbtn", href: "#chat", "aria-label": "Chat" + (chatUnread() ? " – " + chatUnread() + " ungelesen" : "") }, icon("chat"),
      chatUnread() ? h("span", { class: "badge" }, String(chatUnread() > 99 ? "99+" : chatUnread())) : null),
    realAdmin() ? h("button", { class: "iconbtn" + (state.preview ? " on" : ""), type: "button", "aria-pressed": state.preview ? "true" : "false",
      "aria-label": state.preview ? "Zurück zur Admin-Ansicht" : "Ansicht als Trainer", title: state.preview ? "Zurück zur Admin-Ansicht" : "Ansicht als Trainer",
      onclick: () => { state.preview = !state.preview; paint(); toast(state.preview ? "Ansicht als Trainer" : "Admin-Ansicht"); } }, icon("eye")) : null,
    h("button", { class: "iconbtn" + (state.loading ? " spin" : ""), type: "button", "aria-label": "Neu laden", onclick: loadAll },
      icon("refresh"))));
  const r = state.route;
  const nodes = r === "chat" ? viewChat() : !tabAllowed(r) ? viewHeute() : r === "gym" ? viewGymHA() : r === "training" ? viewGym() : r === "schulen" ? (state.iw.open ? viewIwCourse(state.iw.open) : viewSchulen()) : r === "probe" ? viewProbe() : r === "mehr" ? viewMehr() : viewHeute();
  const banner = state.preview ? h("div", { class: "preview" }, h("span", null, "Ansicht als Trainer – so sieht dein Team die App."),
    h("button", { class: "btn small", type: "button", onclick: () => { state.preview = false; paint(); } }, "Beenden")) : null;
  const main = h("main", { class: "wrap" }, banner, r !== "chat" ? monthEndBanner() : null, state.err ? h("p", { class: "note err" }, state.err) : null, nodes);
  const n = hasArea("probe") ? upcomingTrials().filter(l => l.date <= addDaysKey(todayKey(), 1)).length : 0;
  const tabs = visibleTabs();
  const nav = h("nav", { class: "tabs", "aria-label": "Bereiche" }, h("div", { class: "wrap", style: "grid-template-columns:repeat(" + tabs.length + ",1fr)" }, tabs.map(([k, l]) =>
    h("a", { href: "#" + k, "aria-current": r === k ? "page" : null }, icon(k), l, k === "probe" && n ? h("span", { class: "badge" }, String(n)) : null))));
  app.replaceChildren(header, main, nav, ...(state.haOpen && safeUrl(state.settings.ha_dashboard_url) ? [haOverlay()] : []));
  document.body.style.overflow = state.haOpen ? "hidden" : "";
}
// Repaint triggered in the background (timer, chat, reload): keep anything the user is typing.
const fieldKey = (el, i) => el.id || [el.tagName, el.type, el.name, el.placeholder, i].join("|");
function bgPaint() {
  const fields = [...document.querySelectorAll("#app input, #app textarea, #app select")];
  const saved = new Map(); const seen = {};
  fields.forEach(el => { const sig = [el.tagName, el.type, el.name, el.placeholder].join("|"); seen[sig] = (seen[sig] || 0) + 1;
    if (el.dataset.dirty) saved.set(fieldKey(el, seen[sig]), el.type === "checkbox" || el.type === "radio" ? { c: el.checked } : { v: el.value }); });
  const act = document.activeElement; let focusKey = null, pos = null;
  if (act && fields.includes(act)) { const sig = [act.tagName, act.type, act.name, act.placeholder].join("|"); let n = 0;
    for (const el of fields) { if ([el.tagName, el.type, el.name, el.placeholder].join("|") === sig) n++; if (el === act) break; }
    focusKey = fieldKey(act, n); try { pos = act.selectionStart; } catch {} }
  paint();
  if (!saved.size && !focusKey) return;
  const seen2 = {};
  document.querySelectorAll("#app input, #app textarea, #app select").forEach(el => {
    const sig = [el.tagName, el.type, el.name, el.placeholder].join("|"); seen2[sig] = (seen2[sig] || 0) + 1;
    const k = fieldKey(el, seen2[sig]); const v = saved.get(k);
    if (v) { if ("c" in v) el.checked = v.c; else el.value = v.v; el.dataset.dirty = "1"; }
    if (k === focusKey) { el.focus(); try { if (pos != null) el.setSelectionRange(pos, pos); } catch {} }
  });
}
document.addEventListener("input", e => { if (e.target && e.target.dataset) e.target.dataset.dirty = "1"; }, true);
document.addEventListener("change", e => { if (e.target && e.target.dataset) e.target.dataset.dirty = "1"; }, true);
function paintKeepFocus(id) { if (id) return bgPaint();
  const el = document.getElementById(id); const pos = el ? el.selectionStart : null;
  paint(); const n = document.getElementById(id); if (n) { n.focus(); try { if (pos != null) n.setSelectionRange(pos, pos); } catch {} }
}
function route() {
  const [r, arg] = (location.hash || "").slice(1).split("/");
  state.route = r === "check" ? "gym" : r === "chat" ? "chat" : r === "iw" ? "schulen" : (ALL_TABS.some(([k]) => k === r) ? r : "heute");
  const wasOpen = state.iw.open; state.iw.open = r === "iw" ? (arg || null) : null;
  if (state.iw.open !== wasOpen) { state.iw.edit = false; state.iw.editStudent = null; if (!state.iw.open) { state.iw.sess = null; state.iw.day = null; } }
  if (state.route === "schulen" && hasArea("schulen")) loadIw();
  if (state.route === "chat") { state.chat.open = arg || null; if (!state.chat.loaded) loadChat(); else markRead(); checkPush(); }
  paint(); window.scrollTo(0, 0);
  if (state.route === "mehr" && isAdmin() && !state.admin.loaded) loadAdmin();
  if (state.route === "gym") { if (state.gymTab === "putzen" && hasArea("putzen")) loadPutz(); else loadHa(); }
}
window.addEventListener("hashchange", route);
// Refresh when the app comes back to the foreground (data changes every 15 min).
// Reload when the app comes back to the foreground – but not right after a short switch (e.g. the file picker).
let lastLoadAt = 0;
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && state.session && !state.loading && !state.busy.upload && Date.now() - lastLoadAt > 120000) loadAll(true); });
setInterval(() => { if (state.session && document.visibilityState === "visible") bgPaint(); }, 60000);

sb.auth.onAuthStateChange((ev, session) => {
  const had = !!state.session;
  state.session = session;
  if (session && !had) { route(); loadAll().then(() => { if (!state.chat.loaded) loadChat(); }); }
  if (!session) { state.me = null; state.admin = { profiles: [], invites: [], loaded: false, lastCode: null }; paint(); }
});
sb.auth.getSession().then(({ data }) => { if (!data.session) { state.loading = false; paint(); } });

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
})();
