"use strict";
// Löwenherz – Gefühls-App für Kinder. Alle Daten bleiben lokal auf dem Gerät (localStorage + IndexedDB für eigene Bilder).

const KEY = "kids.v1";
const $ = s => document.querySelector(s);
const pad = n => String(n).padStart(2, "0");
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const todayDate = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; };
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const MO = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const esc = t => String(t ?? "").replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
const uid = () => Math.random().toString(36).slice(2, 9);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------- Vorgaben ----------
const DEFAULT_CATS = () => [
  { id: "schlafen", name: "Schlafen", emoji: "😴", color: "#7e8fd8", subs: [] },
  { id: "essen", name: "Essen", emoji: "🍎", color: "#e0705a", subs: [{ id: "fruehstueck", name: "Frühstück" }, { id: "mittag", name: "Mittagessen" }, { id: "abend", name: "Abendessen" }] },
  { id: "schule", name: "Schule", emoji: "🎒", color: "#5fb0c9", subs: [{ id: "lernen", name: "Lernen" }, { id: "freunde", name: "Freunde" }, { id: "pause", name: "Pausen" }] },
  { id: "bewegen", name: "Bewegen", emoji: "⚽", color: "#7cc46a", subs: [] },
  { id: "familie", name: "Familie", emoji: "🏡", color: "#e3a54a", subs: [] },
];
const DEFAULT_RATES = () => [
  { emoji: "😢", label: "traurig", color: "#6e6a66" },
  { emoji: "😕", label: "naja", color: "#a08f7a" },
  { emoji: "🙂", label: "gut", color: "#d0b070" },
  { emoji: "😄", label: "super", color: "#f2b632" },
];
const THEMES = [
  { id: "savanne", name: "Savanne", bg: "#140e08", ac: "#f0b23a" },
  { id: "ozean", name: "Ozean", bg: "#08131f", ac: "#f4c542" },
  { id: "wald", name: "Wald", bg: "#0b1a12", ac: "#8fd16a" },
  { id: "beere", name: "Beere", bg: "#1c0b18", ac: "#ff7eb6" },
  { id: "himmel", name: "Himmel", bg: "#0d1430", ac: "#7ec8ff" },
  { id: "feuer", name: "Feuer", bg: "#1a0a06", ac: "#ff7a3d" },
];
// Eingebaute Bilder. fx/fy = Bildpunkt, der auf dem Schirm bei ~30 % Höhe sitzen soll (Kopf, Lampe …).
// zoom = Bildbreite im Verhältnis zur Bildschirmbreite, cover = Bild muss die Höhe ganz füllen.
const SCENES = [
  { id: "loewe", name: "Löwe",
    sad: { src: "loewe-traurig.jpg", w: 1054, h: 1492, fx: .42, fy: .7, zoom: 1.15, cover: 0, ty: .34 },
    strong: { src: "loewe-stark.jpg", w: 853, h: 1844, fx: .6, fy: .27, zoom: 1, cover: 1, ty: .26 },
    glow: { x: .72, y: .16 } },
  { id: "leuchtturm", name: "Leuchtturm",
    sad: { src: "leuchtturm-sturm.jpg", w: 852, h: 1846, fx: .507, fy: .295, zoom: 1, cover: 1, ty: .295 },
    strong: { src: "leuchtturm-klar.jpg", w: 852, h: 1846, fx: .507, fy: .295, zoom: 1, cover: 1, ty: .295 },
    glow: { x: .507, y: .295 } },
];

// ---------- Speicher ----------
function fresh() {
  return { v: 1, name: "", cats: DEFAULT_CATS(), rates: DEFAULT_RATES(), theme: { id: "savanne", bg: THEMES[0].bg, ac: THEMES[0].ac }, scene: "loewe", scenes: [], days: {} };
}
function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && d.days) { const f = fresh(); return { ...f, ...d, theme: { ...f.theme, ...(d.theme || {}) } }; }
  } catch (e) {}
  return fresh();
}
let data = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); }
  catch (e) { toast("Speichern fehlgeschlagen"); }
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

// Eigene Bilder in IndexedDB
const idb = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open("kids", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("img");
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  }));
  const tx = (mode, fn) => open().then(db => new Promise((res, rej) => {
    const t = db.transaction("img", mode), st = t.objectStore("img"), q = fn(st);
    t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error);
  }));
  return { get: k => tx("readonly", s => s.get(k)), put: (k, v) => tx("readwrite", s => s.put(v, k)), del: k => tx("readwrite", s => s.delete(k)) };
})();
const urlCache = {};
async function imgUrl(key) {
  if (urlCache[key]) return urlCache[key];
  const b = await idb.get(key).catch(() => null);
  return b ? (urlCache[key] = URL.createObjectURL(b)) : "";
}

// ---------- Werte ----------
const cats = () => data.cats;
const rates = () => data.rates;
const dayEntry = k => data.days[k] || {};
// Wert einer Kategorie (0..3). Mit Unterkategorien: Durchschnitt der bewerteten Unterkategorien.
function catVal(e, c) {
  const v = e[c.id];
  if (v == null) return null;
  if (typeof v === "number") return v;
  const ids = c.subs.length ? c.subs.map(s => s.id) : Object.keys(v);
  const xs = ids.map(id => v[id]).filter(x => x != null);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
}
// Tageswert = Durchschnitt der bewerteten Kategorien (0..1). Unbewertete ziehen nicht runter.
function dayScore(k) {
  const e = dayEntry(k); let s = 0, n = 0;
  for (const c of cats()) { const v = catVal(e, c); if (v != null) { s += v; n++; } }
  return { n, g: n ? s / n / 3 : null };
}
const hasDay = k => dayScore(k).n > 0;
const rateIdx = v => clamp(Math.round(v), 0, 3);

// ---------- Farben ----------
const hex2rgb = h => { const x = parseInt(h.slice(1), 16); return [x >> 16 & 255, x >> 8 & 255, x & 255]; };
const rgb2hex = a => "#" + a.map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("");
const mix = (a, b, t) => rgb2hex(hex2rgb(a).map((v, i) => v + (hex2rgb(b)[i] - v) * t));
const lum = h => { const [r, g, b] = hex2rgb(h).map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * r + .7152 * g + .0722 * b; };
const onColor = h => lum(h) > .35 ? "#16110b" : "#ffffff";

function applyTheme() {
  const r = document.documentElement.style, { bg, ac } = data.theme;
  const light = lum(bg) > .4;
  r.setProperty("--bg", bg); r.setProperty("--bg-rgb", hex2rgb(bg).join(", "));
  r.setProperty("--ac", ac); r.setProperty("--ac-rgb", hex2rgb(ac).join(", ")); r.setProperty("--on-ac", onColor(ac));
  r.setProperty("--panel", mix(bg, light ? "#000000" : "#ffffff", .07));
  r.setProperty("--panel2", mix(bg, light ? "#000000" : "#ffffff", .13));
  r.setProperty("--fg", light ? "#1c1712" : "#f1ebe3");
  r.setProperty("--fg2", light ? "#463d33" : "#c9bfb2");
  r.setProperty("--fg3", light ? "#6d6357" : "#8f8578");
  r.setProperty("--line", light ? "rgba(0,0,0,.14)" : "rgba(241,235,227,.14)");
  rates().forEach((x, i) => r.setProperty("--r" + i, x.color));
  document.querySelector('meta[name="theme-color"]').content = bg;
}

// ---------- Bild ----------
let scene = null; // { sad, strong, glow } mit aufgelösten Bild-URLs
async function resolveScene() {
  let s = SCENES.find(x => x.id === data.scene);
  if (!s) {
    const c = data.scenes.find(x => x.id === data.scene);
    if (c) {
      const strongUrl = await imgUrl(c.strong.key), sadUrl = c.sad ? await imgUrl(c.sad.key) : strongUrl;
      if (strongUrl) {
        const lay = (m, src) => ({ src, w: m.w, h: m.h, fx: .5, fy: .35, zoom: 1, cover: 1, ty: .3 });
        s = { id: c.id, sad: lay(c.sad || c.strong, sadUrl), strong: lay(c.strong, strongUrl), glow: { x: .5, y: .3 } };
      }
    }
  }
  if (!s) { data.scene = "loewe"; s = SCENES[0]; }
  scene = s;
  $("#img-sad").src = s.sad.src; $("#img-strong").src = s.strong.src;
  layoutScene();
}
// Bildebene so legen, dass fx/fy bei ty (Anteil der Bildschirmhöhe) sitzt und der Schirm gefüllt ist
function placeLayer(el, m, W, H) {
  const wide = W / H > .75;
  let s = Math.max(W * m.zoom / m.w, H * m.cover / m.h);
  if (wide) s = Math.min(s, H * 1.25 / m.h * Math.max(1, m.zoom * (m.cover ? 1 : .8)));
  const iw = m.w * s, ih = m.h * s;
  let x = W / 2 - m.fx * iw, y = H * m.ty - m.fy * ih;
  if (iw >= W) x = clamp(x, W - iw, 0); else x = (W - iw) / 2;
  y = Math.min(0, y); if (m.cover && ih >= H) y = Math.max(y, H - ih);
  Object.assign(el.style, { left: x + "px", top: y + "px", width: iw + "px", height: ih + "px" });
  el.classList.toggle("fade-x", iw < W - 1);
  el.classList.toggle("fade-y", y + ih < H - 1);
  return { x, y, iw, ih };
}
function layoutScene() {
  if (!scene) return;
  const W = innerWidth, H = Math.max(innerHeight, $("#probe").offsetHeight || 0);
  placeLayer($(".layer.sad"), scene.sad, W, H);
  const p = placeLayer($(".layer.strong"), scene.strong, W, H);
  Object.assign($("#glow").style, { left: p.x + scene.glow.x * p.iw + "px", top: p.y + scene.glow.y * p.ih + "px" });
}
addEventListener("resize", layoutScene);

// g: 0..1 oder null (noch nichts eingetragen)
function setScene(g) {
  const r = document.documentElement.style, sc = $("#scene");
  if (g == null) { r.setProperty("--mix", 1); r.setProperty("--bright", .5); r.setProperty("--glowop", 0); sc.classList.remove("rainy", "sparkle"); return; }
  r.setProperty("--mix", smooth(.38, .62, g).toFixed(3));
  r.setProperty("--bright", (.55 + .5 * g).toFixed(3));
  r.setProperty("--glowop", (Math.max(0, (g - .55) / .45) ** 1.4).toFixed(3));
  sc.classList.toggle("rainy", g < .2);
  sc.classList.toggle("sparkle", g >= .85);
}

// ---------- Heute ----------
let cur = todayDate();
function dayLabel(d) {
  const diff = Math.round((todayDate() - d) / 864e5);
  if (diff === 0) return "Heute";
  if (diff === 1) return "Gestern";
  return `${WD[d.getDay()]}, ${d.getDate()}. ${MO[d.getMonth()]}`;
}
function mood(g) {
  if (g < .2) return "Ein schwerer Tag. Das ist okay – morgen wird's heller.";
  if (g < .4) return "Nicht so leicht heute. Du schaffst das!";
  if (g < .6) return "Es geht aufwärts!";
  if (g < .8) return "Schon richtig gut!";
  if (g < .95) return "Stark!";
  return "Volle Kraft!";
}
function rateButtons(c, sub, val, small) {
  return `<div class="rates ${small ? "small" : ""}" role="radiogroup" aria-label="${esc(sub ? sub.name : c.name)}">
    ${rates().map((r, i) => `<button class="rate ${val === i ? "on" : ""} ${i === 3 ? "best" : ""}" style="--c:${r.color};--on-c:${onColor(r.color)}" data-c="${c.id}" ${sub ? `data-s="${sub.id}"` : ""} data-v="${i}" role="radio" aria-checked="${val === i}"><span class="emo">${esc(r.emoji)}</span>${esc(r.label)}</button>`).join("")}
  </div>`;
}
function renderToday() {
  const k = iso(cur), e = dayEntry(k);
  $("#day-label").textContent = dayLabel(cur);
  $("#day-next").disabled = k >= iso(todayDate());

  $("#cats").innerHTML = cats().length ? cats().map(c => {
    const v = catVal(e, c);
    const head = `<div class="cat-head">
        <div class="cat-ico" style="--cc:${c.color}">${esc(c.emoji || "⭐")}</div>
        <div><h2 class="cat-title">${esc(c.name)}</h2><div class="cat-sub">${v == null ? (c.subs.length ? c.subs.map(s => esc(s.name)).join(" · ") : "Wie war es?") : (c.subs.length ? "Ø " : "") + esc(rates()[rateIdx(v)].emoji + " " + rates()[rateIdx(v)].label)}</div></div>
      </div>`;
    if (c.subs.length) {
      const sv = (e[c.id] && typeof e[c.id] === "object") ? e[c.id] : {};
      return `<article class="card cat">${head}${c.subs.map(s => `<div class="sub"><div class="sub-name">${esc(s.name)}</div>${rateButtons(c, s, sv[s.id], true)}</div>`).join("")}</article>`;
    }
    return `<article class="card cat">${head}${rateButtons(c, null, typeof e[c.id] === "number" ? e[c.id] : null)}</article>`;
  }).join("") : `<div class="card empty">Noch keine Kategorien.<br>Lege unter <b>Einstellen</b> welche an.</div>`;

  const sc = dayScore(k);
  setScene(sc.g);
  const pct = $("#pct");
  pct.textContent = sc.g == null ? (data.name ? `Hallo ${data.name}!` : "Hallo!") : `${Math.round(sc.g * 100)} %`;
  pct.classList.toggle("lit", sc.g != null && sc.g >= .6);
  $("#label").textContent = sc.g == null
    ? (k === iso(todayDate()) ? "Wie geht's dir heute?" : "An diesem Tag ist nichts eingetragen.")
    : mood(sc.g) + (sc.n < cats().length ? ` · ${sc.n} von ${cats().length}` : "");
}
$("#cats").addEventListener("click", ev => {
  const b = ev.target.closest(".rate"); if (!b) return;
  const k = iso(cur), c = b.dataset.c, sub = b.dataset.s, v = +b.dataset.v;
  const e = { ...dayEntry(k) };
  if (sub) {
    const m = (e[c] && typeof e[c] === "object") ? { ...e[c] } : {};
    if (m[sub] === v) delete m[sub]; else m[sub] = v;
    if (Object.keys(m).length) e[c] = m; else delete e[c];
  } else if (e[c] === v) delete e[c]; else e[c] = v;
  if (Object.keys(e).length) data.days[k] = e; else delete data.days[k];
  save();
  if (navigator.vibrate) navigator.vibrate(v === 3 ? [10, 40, 10] : 8);
  renderToday();
});
$("#day-prev").onclick = () => { cur = addDays(cur, -1); renderToday(); };
$("#day-next").onclick = () => { if (iso(cur) < iso(todayDate())) { cur = addDays(cur, 1); renderToday(); } };
$("#day-label").onclick = () => { cur = todayDate(); renderToday(); };

// ---------- Statistik ----------
let range = 7;
function daysBack(n, offset = 0) {
  const t = todayDate(), out = [];
  for (let i = n - 1 + offset; i >= offset; i--) out.push(addDays(t, -i));
  return out;
}
function avgG(days) {
  const vals = days.map(d => dayScore(iso(d)).g).filter(g => g != null);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}
function catStats(days, c) {
  const vals = days.map(d => catVal(dayEntry(iso(d)), c)).filter(v => v != null);
  const dist = [0, 0, 0, 0]; vals.forEach(v => dist[rateIdx(v)]++);
  return { vals, dist, avg: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null };
}
function streak() {
  let d = todayDate(), n = 0;
  if (!hasDay(iso(d))) d = addDays(d, -1);
  while (hasDay(iso(d))) { n++; d = addDays(d, -1); }
  return n;
}
const pctTxt = g => g == null ? "–" : `${Math.round(g * 100)} %`;
function trendTxt(now, prev) {
  if (now == null || prev == null) return "";
  const d = Math.round((now - prev) * 100);
  if (Math.abs(d) < 3) return `<span class="muted">gleich wie davor</span>`;
  return d > 0 ? `<span class="trend-up">▲ ${d} % zu davor</span>` : `<span class="trend-down">▼ ${-d} % zu davor</span>`;
}
function barChart(days) {
  const W = 320, H = 150, top = 8, bottom = 18, h = H - top - bottom;
  const n = days.length, gap = n > 40 ? 1 : 3, bw = (W - gap * (n - 1)) / n;
  let s = "";
  [.5, 1].forEach(y => { const yy = top + h * (1 - y); s += `<line x1="0" x2="${W}" y1="${yy}" y2="${yy}" stroke="currentColor" stroke-opacity=".15" stroke-dasharray="2 3"/>`; });
  days.forEach((d, i) => {
    const g = dayScore(iso(d)).g, x = i * (bw + gap);
    if (g != null) {
      const bh = Math.max(3, h * g);
      s += `<rect x="${x.toFixed(1)}" y="${(top + h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(3, bw / 2).toFixed(1)}" fill="${rates()[rateIdx(g * 3)].color}" fill-opacity="${(.45 + .55 * g).toFixed(2)}"><title>${dayLabel(d)}: ${Math.round(g * 100)} %</title></rect>`;
    } else s += `<rect x="${x.toFixed(1)}" y="${top + h - 2}" width="${bw.toFixed(1)}" height="2" fill="currentColor" fill-opacity=".25"/>`;
  });
  const labelIdx = n <= 7 ? days.map((_, i) => i) : [0, Math.floor(n / 3), Math.floor(2 * n / 3), n - 1];
  labelIdx.forEach(i => {
    const d = days[i], x = i * (bw + gap) + bw / 2;
    s += `<text x="${x.toFixed(1)}" y="${H - 4}" text-anchor="middle">${n <= 7 ? WD[d.getDay()] : `${d.getDate()}.${d.getMonth() + 1}.`}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="color:var(--fg3)">${s}</svg>`;
}
function spark(days, c) {
  const W = 320, H = 36, n = days.length, pts = [];
  days.forEach((d, i) => {
    const v = catVal(dayEntry(iso(d)), c);
    if (v != null) pts.push([n === 1 ? W / 2 : i / (n - 1) * W, 4 + (H - 8) * (1 - v / 3), rateIdx(v)]);
  });
  if (!pts.length) return "";
  const line = pts.length > 1 ? `<polyline points="${pts.map(p => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ")}" fill="none" stroke="${c.color}" stroke-opacity=".6" stroke-width="1.5" vector-effect="non-scaling-stroke"/>` : "";
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${line}${pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${n > 40 ? 1.6 : 2.6}" fill="${rates()[p[2]].color}"/>`).join("")}</svg>`;
}
function subSummary(days, c) {
  const rows = c.subs.map(s => {
    const xs = days.map(d => dayEntry(iso(d))[c.id]).filter(v => v && typeof v === "object" && v[s.id] != null).map(v => v[s.id]);
    if (!xs.length) return "";
    const r = rates()[rateIdx(xs.reduce((a, b) => a + b, 0) / xs.length)];
    return `<div class="sub-stat"><span>${esc(s.name)}</span><b style="color:${r.color}">${esc(r.emoji + " " + r.label)}</b></div>`;
  }).join("");
  return rows ? `<div class="sub-stats">${rows}</div>` : "";
}
function renderStats() {
  const days = daysBack(range), prev = daysBack(range, range);
  const logged = days.filter(d => hasDay(iso(d))).length;
  const a = avgG(days), ap = avgG(prev);
  if (!Object.keys(data.days).some(hasDay)) {
    $("#stats").innerHTML = `<div class="card empty">Noch keine Einträge.<br>Bewerte unter <b>Heute</b> deinen Tag – dann siehst du hier, wie stark dein Bild über die Zeit wird.</div>`;
    setScene(null); return;
  }
  setScene(a);
  const per = cats().map(c => ({ c, s: catStats(days, c), p: catStats(prev, c) }));
  const rated = per.filter(x => x.s.avg != null).sort((x, y) => y.s.avg - x.s.avg);
  const insight = rated.length >= 2 && rated[0].s.avg - rated[rated.length - 1].s.avg >= .5
    ? `<div class="card"><h3>Auf einen Blick</h3><p class="muted" style="margin:0">Am besten: <b style="color:var(--ac)">${esc(rated[0].c.emoji + " " + rated[0].c.name)}</b> · Braucht Kraft: <b style="color:var(--fg)">${esc(rated[rated.length - 1].c.emoji + " " + rated[rated.length - 1].c.name)}</b></p></div>` : "";
  $("#stats").innerHTML = `
    <div class="kpis">
      <div class="card kpi"><b class="y">${pctTxt(a)}</b><span>Ø Kraft</span></div>
      <div class="card kpi"><b>${logged}<small style="font-size:14px;color:var(--fg3)">/${range}</small></b><span>Tage erfasst</span></div>
      <div class="card kpi"><b>${streak()}</b><span>Tage in Folge</span></div>
    </div>
    <div class="card"><h3>Kraft pro Tag</h3><p class="muted">${trendTxt(a, ap) || "Je höher, desto stärker."}</p>${barChart(days)}</div>
    ${insight}
    ${per.map(({ c, s, p }) => {
      const tot = s.vals.length, r = s.avg == null ? null : rates()[rateIdx(s.avg)];
      return `<div class="card">
        <div class="rubric-row">
          <div class="cat-head" style="margin:0"><div class="cat-ico" style="--cc:${c.color}">${esc(c.emoji || "⭐")}</div>
          <div><h3 style="margin:0">${esc(c.name)}</h3><div class="cat-sub">${tot} ${tot === 1 ? "Eintrag" : "Einträge"}${s.avg != null && p.avg != null ? " · " + (s.avg - p.avg > .25 ? '<span class="trend-up">besser</span>' : s.avg - p.avg < -.25 ? "schwächer" : "stabil") : ""}</div></div></div>
          <div class="avg" style="color:${r ? r.color : "var(--fg3)"}">${r ? esc(r.emoji + " " + r.label) : "–"}</div>
        </div>
        ${tot ? `<div class="dist">${s.dist.map((n, i) => n ? `<i style="width:${n / tot * 100}%;background:${rates()[i].color}" title="${esc(rates()[i].label)}: ${n}"></i>` : "").join("")}</div>
        <div class="legend">${s.dist.map((n, i) => `<span style="--c:${rates()[i].color}">${esc(rates()[i].label)} ${n}</span>`).join("")}</div>
        ${spark(days, c)}${c.subs.length ? subSummary(days, c) : ""}` : `<p class="muted" style="margin:10px 0 0">In diesem Zeitraum noch nicht bewertet.</p>`}
      </div>`;
    }).join("")}`;
}
$("#range").addEventListener("click", ev => {
  const b = ev.target.closest("button"); if (!b) return;
  range = +b.dataset.r;
  document.querySelectorAll("#range button").forEach(x => x.classList.toggle("on", x === b));
  renderStats();
});

// ---------- Einstellen ----------
let st;
function saved() {
  save();
  clearTimeout(st);
  $("#saved").textContent = "Gespeichert ✓";
  st = setTimeout(() => { $("#saved").textContent = "Änderungen werden automatisch gespeichert."; }, 1400);
}
async function renderScenes() {
  const custom = await Promise.all(data.scenes.map(async c => ({ id: c.id, name: c.name, strong: await imgUrl(c.strong.key), sad: c.sad ? await imgUrl(c.sad.key) : "", custom: true })));
  const all = SCENES.map(s => ({ id: s.id, name: s.name, strong: s.strong.src, sad: s.sad.src })).concat(custom);
  $("#s-scenes").innerHTML = all.map(s => `<button class="scene-opt ${data.scene === s.id ? "on" : ""}" data-scene="${s.id}" aria-label="${esc(s.name)}">
      <img src="${esc(s.strong)}" alt="">${s.sad && s.sad !== s.strong ? `<img class="sad" src="${esc(s.sad)}" alt="">` : ""}
      <span>${esc(s.name)}</span>${s.custom ? `<b class="del" data-del="${s.id}" role="button" aria-label="Löschen">×</b>` : ""}</button>`).join("");
}
function renderCatEditor() {
  $("#s-cats").innerHTML = cats().map((c, i) => `<div class="ecat" data-ci="${i}">
      <div class="ecat-row">
        <input class="field emoji" data-f="emoji" value="${esc(c.emoji)}" maxlength="8" aria-label="Symbol">
        <input class="field name" data-f="name" value="${esc(c.name)}" maxlength="30" placeholder="Name der Kategorie">
        <input type="color" data-f="color" value="${esc(c.color)}" aria-label="Farbe">
      </div>
      ${c.subs.length ? `<div class="esubs">${c.subs.map((s, j) => `<div class="esub"><input class="field" data-sub="${j}" value="${esc(s.name)}" maxlength="30" placeholder="Unterkategorie"><button class="x" data-act="sub-del" data-sj="${j}" aria-label="Unterkategorie löschen">×</button></div>`).join("")}</div>` : ""}
      <div class="ecat-actions">
        <button class="btn small grow" data-act="sub-add">+ Unterkategorie</button>
        <button class="btn small" data-act="up" ${i === 0 ? "disabled" : ""} aria-label="Nach oben">↑</button>
        <button class="btn small" data-act="down" ${i === cats().length - 1 ? "disabled" : ""} aria-label="Nach unten">↓</button>
        <button class="btn small danger" data-act="del">Löschen</button>
      </div>
    </div>`).join("");
}
function renderRateEditor() {
  $("#s-rates").innerHTML = rates().map((r, i) => `<div class="erate" data-ri="${i}">
      <input class="field emoji" data-f="emoji" value="${esc(r.emoji)}" maxlength="8" aria-label="Symbol Stufe ${i + 1}">
      <input class="field" data-f="label" value="${esc(r.label)}" maxlength="14" aria-label="Wort Stufe ${i + 1}">
      <input type="color" data-f="color" value="${esc(r.color)}" aria-label="Farbe Stufe ${i + 1}">
    </div>`).join("");
}
function renderThemes() {
  $("#s-themes").innerHTML = THEMES.map(t => `<button class="theme ${data.theme.bg === t.bg && data.theme.ac === t.ac ? "on" : ""}" data-theme="${t.id}" style="--t-bg:${t.bg};--t-ac:${t.ac}"><i></i>${t.name}</button>`).join("");
  $("#c-accent").value = data.theme.ac; $("#c-bg").value = data.theme.bg;
}
function renderSetup() {
  $("#s-name").value = data.name || "";
  renderScenes(); renderCatEditor(); renderRateEditor(); renderThemes();
}

$("#s-name").addEventListener("input", ev => { data.name = ev.target.value.trim(); saved(); });

// Bild wählen / löschen
$("#s-scenes").addEventListener("click", async ev => {
  const del = ev.target.closest("[data-del]");
  if (del) {
    ev.stopPropagation();
    const c = data.scenes.find(x => x.id === del.dataset.del); if (!c) return;
    if (!confirm(`Bild „${c.name}“ löschen?`)) return;
    data.scenes = data.scenes.filter(x => x !== c);
    [c.strong, c.sad].filter(Boolean).forEach(m => idb.del(m.key).catch(() => {}));
    if (data.scene === c.id) { data.scene = "loewe"; await resolveScene(); }
    saved(); renderScenes(); return;
  }
  const b = ev.target.closest("[data-scene]"); if (!b) return;
  data.scene = b.dataset.scene; saved();
  await resolveScene(); renderScenes();
  toast("Bild gewechselt");
});

// Eigenes Bild hinzufügen: verkleinern und als JPEG in IndexedDB ablegen
const pending = { sad: null, strong: null };
async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * s), h = Math.round(bmp.height * s);
  const cv = document.createElement("canvas"); cv.width = w; cv.height = h;
  cv.getContext("2d").drawImage(bmp, 0, 0, w, h);
  const blob = await new Promise(res => cv.toBlob(res, "image/jpeg", .85));
  return { blob, w, h };
}
["sad", "strong"].forEach(which => {
  $("#ns-" + which).addEventListener("change", async ev => {
    const f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
    const l = $(`#ns-${which}-l`); l.textContent = "lädt …";
    try { pending[which] = await shrink(f); l.textContent = f.name; l.parentElement.classList.add("ok"); }
    catch (e) { pending[which] = null; l.textContent = "auswählen"; toast("Bild konnte nicht gelesen werden"); }
  });
});
$("#ns-save").onclick = async () => {
  const strong = pending.strong || pending.sad, sad = pending.sad;
  if (!strong) { toast("Bitte mindestens ein Bild auswählen"); return; }
  const id = "c-" + uid(), name = $("#ns-name").value.trim() || "Mein Bild";
  try {
    const meta = { id, name, strong: { key: id + "-strong", w: strong.w, h: strong.h }, sad: null };
    await idb.put(meta.strong.key, strong.blob);
    if (sad && sad !== strong) { meta.sad = { key: id + "-sad", w: sad.w, h: sad.h }; await idb.put(meta.sad.key, sad.blob); }
    data.scenes.push(meta); data.scene = id; saved();
    pending.sad = pending.strong = null; $("#ns-name").value = "";
    ["sad", "strong"].forEach(w => { const l = $(`#ns-${w}-l`); l.textContent = "auswählen"; l.parentElement.classList.remove("ok"); });
    $("#add-scene").open = false;
    await resolveScene(); renderScenes(); toast("Bild gespeichert");
  } catch (e) { toast("Speichern fehlgeschlagen – zu wenig Platz?"); }
};

// Kategorien bearbeiten
$("#s-cats").addEventListener("input", ev => {
  const t = ev.target, box = t.closest(".ecat"); if (!box) return;
  const c = cats()[+box.dataset.ci];
  if (t.dataset.f) c[t.dataset.f] = t.value;
  else if (t.dataset.sub != null) c.subs[+t.dataset.sub].name = t.value;
  saved();
});
$("#s-cats").addEventListener("click", ev => {
  const b = ev.target.closest("[data-act]"); if (!b) return;
  const i = +b.closest(".ecat").dataset.ci, c = cats()[i], act = b.dataset.act;
  if (act === "sub-add") {
    // Bisherige Direkt-Bewertungen bleiben erhalten; neue Tage werden je Unterkategorie bewertet.
    c.subs.push({ id: uid(), name: "" });
    saved(); renderCatEditor();
    const ins = document.querySelectorAll(`.ecat[data-ci="${i}"] [data-sub]`); ins[ins.length - 1].focus();
    return;
  }
  if (act === "sub-del") {
    const s = c.subs[+b.dataset.sj];
    if (s.name && !confirm(`Unterkategorie „${s.name}“ löschen?`)) return;
    c.subs.splice(+b.dataset.sj, 1);
  } else if (act === "up" && i > 0) [cats()[i - 1], cats()[i]] = [cats()[i], cats()[i - 1]];
  else if (act === "down" && i < cats().length - 1) [cats()[i + 1], cats()[i]] = [cats()[i], cats()[i + 1]];
  else if (act === "del") {
    if (!confirm(`Kategorie „${c.name || "ohne Name"}“ löschen? Die Einträge dazu zählen dann nicht mehr.`)) return;
    cats().splice(i, 1);
  }
  saved(); renderCatEditor();
});
$("#cat-add").onclick = () => {
  const colors = ["#7e8fd8", "#e0705a", "#5fb0c9", "#7cc46a", "#e3a54a", "#c77dd6", "#e6c34a"];
  cats().push({ id: uid(), name: "", emoji: "⭐", color: colors[cats().length % colors.length], subs: [] });
  saved(); renderCatEditor();
  const ins = document.querySelectorAll("#s-cats .name"); ins[ins.length - 1].focus();
};

// Bewertungsstufen
$("#s-rates").addEventListener("input", ev => {
  const t = ev.target, row = t.closest(".erate"); if (!row || !t.dataset.f) return;
  rates()[+row.dataset.ri][t.dataset.f] = t.value;
  if (t.dataset.f === "color") applyTheme();
  saved();
});

// Farben
$("#s-themes").addEventListener("click", ev => {
  const b = ev.target.closest("[data-theme]"); if (!b) return;
  const t = THEMES.find(x => x.id === b.dataset.theme);
  data.theme = { id: t.id, bg: t.bg, ac: t.ac }; applyTheme(); renderThemes(); saved();
});
$("#c-accent").addEventListener("input", ev => { data.theme.ac = ev.target.value; data.theme.id = ""; applyTheme(); renderThemes(); saved(); });
$("#c-bg").addEventListener("input", ev => { data.theme.bg = ev.target.value; data.theme.id = ""; applyTheme(); renderThemes(); saved(); });
$("#c-reset").onclick = () => {
  data.theme = { id: "savanne", bg: THEMES[0].bg, ac: THEMES[0].ac }; data.rates = DEFAULT_RATES().map((r, i) => ({ ...rates()[i], color: r.color }));
  applyTheme(); renderThemes(); renderRateEditor(); saved();
};

// Sicherung
$("#btn-export").onclick = () => {
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = `loewenherz-sicherung-${iso(todayDate())}.json`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  toast("Sicherung gespeichert");
};
$("#file-import").onchange = async ev => {
  const f = ev.target.files[0]; ev.target.value = ""; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!d || typeof d.days !== "object") throw 0;
    const n = Object.keys(d.days).length;
    if (!confirm(`Sicherung mit ${n} Tagen laden? Kategorien, Bewertung und Farben werden übernommen, Einträge vom gleichen Tag überschrieben.`)) return;
    const keepScenes = data.scenes;
    data = { ...fresh(), ...d, days: { ...data.days, ...d.days }, scenes: keepScenes };
    if (!SCENES.some(s => s.id === data.scene) && !keepScenes.some(s => s.id === data.scene)) data.scene = "loewe";
    save(); applyTheme(); await resolveScene(); renderSetup(); toast(`${n} Tage geladen`);
  } catch (e) { toast("Datei ist keine Löwenherz-Sicherung"); }
};
$("#btn-wipe").onclick = () => {
  if (!confirm("Wirklich alle Einträge löschen? Kategorien, Bilder und Farben bleiben. Das lässt sich nicht rückgängig machen.")) return;
  data.days = {}; save(); toast("Alle Einträge gelöscht");
};

// ---------- Navigation ----------
function show(view) {
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.view === view));
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("active", v.id === "view-" + view));
  window.scrollTo(0, 0);
  if (view === "stats") renderStats();
  else if (view === "setup") { renderSetup(); setScene(dayScore(iso(cur)).g); }
  else renderToday();
}
document.querySelector(".tabs").addEventListener("click", ev => {
  const b = ev.target.closest("button"); if (b) show(b.dataset.view);
});

let tt;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, 2200);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && $("#view-today").classList.contains("active")) renderToday();
});
const topbar = $(".top");
addEventListener("scroll", () => topbar.classList.toggle("scrolled", scrollY > 30), { passive: true });

applyTheme();
resolveScene();
renderToday();
setInterval(() => { if (!document.hidden && $("#view-today").classList.contains("active") && iso(cur) !== iso(todayDate()) && $("#day-label").textContent === "Heute") { cur = todayDate(); renderToday(); } }, 60000);
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
