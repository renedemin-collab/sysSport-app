"use strict";
// me – persönliches Wohlbefinden. Alle Daten bleiben lokal auf dem Gerät (localStorage).

const KEY = "me.v1";
const RATINGS = ["miserabel", "naja", "geht", "top"];
const RATE_COLORS = ["var(--r0)", "var(--r1)", "var(--r2)", "var(--r3)"];
const CATS = [
  { id: "essen", name: "Essen", sub: "Wie gut hast du gegessen?",
    icon: '<path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M16 21V3c-2 1.5-3 4-3 7v3h3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' },
  { id: "schlafen", name: "Schlafen", sub: "Wie erholsam war die Nacht?",
    icon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>' },
  { id: "bewegen", name: "Bewegen", sub: "Wie viel warst du in Bewegung?",
    icon: '<circle cx="14" cy="4.5" r="1.8" fill="currentColor"/><path d="M8 21l3-6 3 2v4M10.5 12l1.5-4 3 2.5 3 .5M12 8l-4 1.5-1.5 3.5M11 15l1-3" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' },
  { id: "ruecken", name: "Rücken", sub: "Wie fühlt sich dein Rücken an?",
    icon: '<rect x="9" y="2.5" width="6" height="3.2" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="8.5" y="7.3" width="7" height="3.2" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="8.5" y="12.1" width="7" height="3.2" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.7"/><rect x="9" y="16.9" width="6" height="3.2" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.7"/>' },
];
const MAX = CATS.length * 3;

const $ = s => document.querySelector(s);
const pad = n => String(n).padStart(2, "0");
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const todayDate = () => { const d = new Date(); d.setHours(12, 0, 0, 0); return d; };
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const MO = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];

// ---------- Speicher ----------
function load() {
  try { const d = JSON.parse(localStorage.getItem(KEY)); if (d && d.days) return d; } catch (e) {}
  return { v: 1, days: {} };
}
let data = load();
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(data)); }
  catch (e) { toast("Speichern fehlgeschlagen"); }
}
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

const dayEntry = k => data.days[k] || {};
function dayScore(k) {
  const e = dayEntry(k); let s = 0, n = 0;
  for (const c of CATS) if (e[c.id] != null) { s += e[c.id]; n++; }
  return { sum: s, n, glow: s / MAX };
}

// ---------- Zustand ----------
let cur = todayDate();
let range = 7;

// ---------- Leuchtturm ----------
function setGlow(g) {
  document.documentElement.style.setProperty("--b", g.toFixed(3));
}

// ---------- Heute ----------
function dayLabel(d) {
  const diff = Math.round((todayDate() - d) / 864e5);
  if (diff === 0) return "Heute";
  if (diff === 1) return "Gestern";
  return `${WD[d.getDay()]}, ${d.getDate()}. ${MO[d.getMonth()]}`;
}

function renderToday() {
  const k = iso(cur), e = dayEntry(k);
  $("#day-label").textContent = dayLabel(cur);
  $("#day-next").disabled = iso(cur) >= iso(todayDate());

  $("#cats").innerHTML = CATS.map(c => {
    const v = e[c.id];
    return `<article class="card cat">
      <div class="cat-head">
        <div class="cat-ico ${v != null ? "done" : ""}"><svg viewBox="0 0 24 24" width="22" height="22">${c.icon}</svg></div>
        <div><h2 class="cat-title">${c.name}</h2><div class="cat-sub">${v != null ? RATINGS[v] : c.sub}</div></div>
      </div>
      <div class="rates" role="radiogroup" aria-label="${c.name}">
        ${RATINGS.map((r, i) => `<button class="rate ${v === i ? "on" : ""}" data-c="${c.id}" data-v="${i}" role="radio" aria-checked="${v === i}"><span class="bulb"></span>${r}</button>`).join("")}
      </div>
    </article>`;
  }).join("");

  const sc = dayScore(k);
  setGlow(sc.glow);
  const pct = Math.round(sc.glow * 100);
  const el = $("#glow-pct");
  el.textContent = `${pct} %`;
  el.classList.toggle("lit", sc.glow >= .5);
  $("#glow-label").textContent = sc.n === 0
    ? (dayLabel(cur) === "Heute" ? "Wie geht's dir heute?" : "Noch nichts eingetragen")
    : sc.n < CATS.length ? `Leuchtkraft · ${sc.n} von ${CATS.length} bewertet` : "Leuchtkraft";
}

$("#cats").addEventListener("click", ev => {
  const b = ev.target.closest(".rate"); if (!b) return;
  const k = iso(cur), c = b.dataset.c, v = +b.dataset.v;
  const e = { ...dayEntry(k) };
  if (e[c] === v) delete e[c]; else e[c] = v;
  if (Object.keys(e).length) data.days[k] = e; else delete data.days[k];
  save();
  if (navigator.vibrate) navigator.vibrate(8);
  renderToday();
});
$("#day-prev").onclick = () => { cur = addDays(cur, -1); renderToday(); };
$("#day-next").onclick = () => { if (iso(cur) < iso(todayDate())) { cur = addDays(cur, 1); renderToday(); } };
$("#day-label").onclick = () => { cur = todayDate(); renderToday(); };

// ---------- Statistik ----------
function daysBack(n, offset = 0) {
  const t = todayDate(), out = [];
  for (let i = n - 1 + offset; i >= offset; i--) out.push(addDays(t, -i));
  return out;
}
function avgGlow(days) {
  const vals = days.map(d => iso(d)).filter(k => data.days[k]).map(k => dayScore(k).glow);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}
function catStats(days, id) {
  const vals = days.map(d => dayEntry(iso(d))[id]).filter(v => v != null);
  const dist = [0, 0, 0, 0]; vals.forEach(v => dist[v]++);
  return { vals, dist, avg: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null };
}
function streak() {
  let d = todayDate(), n = 0;
  if (!data.days[iso(d)]) d = addDays(d, -1); // heute noch offen zählt nicht als Bruch
  while (data.days[iso(d)]) { n++; d = addDays(d, -1); }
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
  [0.5, 1].forEach(y => { const yy = top + h * (1 - y); s += `<line x1="0" x2="${W}" y1="${yy}" y2="${yy}" stroke="rgba(182,194,206,.12)" stroke-dasharray="2 3"/>`; });
  days.forEach((d, i) => {
    const k = iso(d), x = i * (bw + gap);
    if (data.days[k]) {
      const g = dayScore(k).glow, bh = Math.max(3, h * g);
      const op = (0.25 + 0.75 * g).toFixed(2);
      s += `<rect x="${x.toFixed(1)}" y="${(top + h - bh).toFixed(1)}" width="${bw.toFixed(1)}" height="${bh.toFixed(1)}" rx="${Math.min(3, bw / 2).toFixed(1)}" fill="${g >= .5 ? "#f4c542" : "#8fb0cf"}" fill-opacity="${op}"><title>${dayLabel(d)}: ${Math.round(g * 100)} %</title></rect>`;
    } else {
      s += `<rect x="${x.toFixed(1)}" y="${top + h - 2}" width="${bw.toFixed(1)}" height="2" fill="rgba(125,139,153,.35)"/>`;
    }
  });
  const labelIdx = n <= 7 ? days.map((_, i) => i) : [0, Math.floor(n / 3), Math.floor(2 * n / 3), n - 1];
  labelIdx.forEach(i => {
    const d = days[i], x = i * (bw + gap) + bw / 2;
    const t = n <= 7 ? WD[d.getDay()] : `${d.getDate()}.${d.getMonth() + 1}.`;
    s += `<text x="${x.toFixed(1)}" y="${H - 4}" text-anchor="middle">${t}</text>`;
  });
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${s}</svg>`;
}

function spark(days, id) {
  const W = 320, H = 36, n = days.length, pts = [];
  days.forEach((d, i) => {
    const v = dayEntry(iso(d))[id];
    if (v != null) pts.push([n === 1 ? W / 2 : i / (n - 1) * W, 4 + (H - 8) * (1 - v / 3), v]);
  });
  if (!pts.length) return "";
  const line = pts.length > 1 ? `<polyline points="${pts.map(p => p[0].toFixed(1) + "," + p[1].toFixed(1)).join(" ")}" fill="none" stroke="rgba(143,176,207,.6)" stroke-width="1.5" vector-effect="non-scaling-stroke"/>` : "";
  const dots = pts.map(p => `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="${n > 40 ? 1.6 : 2.6}" fill="${["#5a6572", "#8d9cab", "#c9b874", "#f4c542"][p[2]]}"/>`).join("");
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">${line}${dots}</svg>`;
}

function renderStats() {
  const days = daysBack(range), prev = daysBack(range, range);
  const logged = days.filter(d => data.days[iso(d)]).length;
  const a = avgGlow(days), ap = avgGlow(prev);

  if (!Object.keys(data.days).length) {
    $("#stats").innerHTML = `<div class="card empty">Noch keine Einträge.<br>Bewerte unter <b>Heute</b> deinen Tag – dann siehst du hier, wie hell dein Leuchtturm über die Zeit strahlt.</div>`;
    setGlow(0); return;
  }
  setGlow(a || 0);

  const per = CATS.map(c => ({ c, s: catStats(days, c.id), p: catStats(prev, c.id) }));
  const rated = per.filter(x => x.s.avg != null).sort((x, y) => y.s.avg - x.s.avg);
  let insight = "";
  if (rated.length >= 2 && rated[0].s.avg - rated[rated.length - 1].s.avg >= .5) {
    insight = `<div class="card"><h3>Auf einen Blick</h3><p class="muted" style="margin:0">Am hellsten: <b style="color:var(--yellow)">${rated[0].c.name}</b> · Braucht Licht: <b style="color:var(--gray-100)">${rated[rated.length - 1].c.name}</b></p></div>`;
  }

  $("#stats").innerHTML = `
    <div class="kpis">
      <div class="card kpi"><b class="y">${pctTxt(a)}</b><span>Ø Leuchtkraft</span></div>
      <div class="card kpi"><b>${logged}<small style="font-size:14px;color:var(--gray-500)">/${range}</small></b><span>Tage erfasst</span></div>
      <div class="card kpi"><b>${streak()}</b><span>Tage in Folge</span></div>
    </div>
    <div class="card">
      <h3>Leuchtkraft pro Tag</h3>
      <p class="muted">${trendTxt(a, ap) || "Je höher, desto heller die Lampe."}</p>
      ${barChart(days)}
    </div>
    ${insight}
    ${per.map(({ c, s, p }) => {
      const tot = s.vals.length;
      const word = s.avg == null ? "–" : RATINGS[Math.round(s.avg)];
      return `<div class="card">
        <div class="rubric-row">
          <div class="cat-head" style="margin:0"><div class="cat-ico ${s.avg != null && s.avg >= 2 ? "done" : ""}"><svg viewBox="0 0 24 24" width="22" height="22">${c.icon}</svg></div>
          <div><h3 style="margin:0">${c.name}</h3><div class="cat-sub">${tot} ${tot === 1 ? "Eintrag" : "Einträge"}${s.avg != null && p.avg != null ? " · " + (s.avg - p.avg > .25 ? '<span class="trend-up">besser</span>' : s.avg - p.avg < -.25 ? "schwächer" : "stabil") : ""}</div></div></div>
          <div class="avg" style="color:${s.avg == null ? "var(--gray-500)" : RATE_COLORS[Math.round(s.avg)]}">${word}</div>
        </div>
        ${tot ? `<div class="dist">${s.dist.map((n, i) => n ? `<i style="width:${n / tot * 100}%;background:${RATE_COLORS[i]}" title="${RATINGS[i]}: ${n}"></i>` : "").join("")}</div>
        <div class="legend">${s.dist.map((n, i) => `<span style="--c:${RATE_COLORS[i]}">${RATINGS[i]} ${n}</span>`).join("")}</div>
        ${spark(days, c.id)}` : `<p class="muted" style="margin:10px 0 0">In diesem Zeitraum noch nicht bewertet.</p>`}
      </div>`;
    }).join("")}`;
}

$("#range").addEventListener("click", ev => {
  const b = ev.target.closest("button"); if (!b) return;
  range = +b.dataset.r;
  document.querySelectorAll("#range button").forEach(x => x.classList.toggle("on", x === b));
  renderStats();
});

// ---------- Navigation ----------
function show(view) {
  document.querySelectorAll(".tabs button").forEach(b => b.classList.toggle("on", b.dataset.view === view));
  document.querySelectorAll(".view").forEach(v => v.classList.toggle("active", v.id === "view-" + view));
  window.scrollTo(0, 0);
  if (view === "stats") renderStats(); else renderToday();
}
document.querySelector(".tabs").addEventListener("click", ev => {
  const b = ev.target.closest("button"); if (b) show(b.dataset.view);
});

// ---------- Einstellungen ----------
const sheet = open => { $("#sheet").hidden = !open; $("#sheet-bg").hidden = !open; };
$("#btn-menu").onclick = () => sheet(true);
$("#btn-close").onclick = $("#sheet-bg").onclick = () => sheet(false);
$("#btn-export").onclick = () => {
  const blob = new Blob([JSON.stringify(data, null, 1)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = `me-sicherung-${iso(todayDate())}.json`;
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
    if (!confirm(`Sicherung mit ${n} Tagen laden? Einträge vom gleichen Tag werden überschrieben.`)) return;
    data.days = { ...data.days, ...d.days }; save(); sheet(false); show("today"); toast(`${n} Tage geladen`);
  } catch (e) { toast("Datei ist keine me-Sicherung"); }
};
$("#btn-wipe").onclick = () => {
  if (!confirm("Wirklich alle Einträge löschen? Das lässt sich nicht rückgängig machen.")) return;
  data = { v: 1, days: {} }; save(); sheet(false); show("today"); toast("Alles gelöscht");
};

let tt;
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(tt); tt = setTimeout(() => { t.hidden = true; }, 2200);
}

// Neuer Tag, während die App offen ist
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && $("#view-today").classList.contains("active")) renderToday();
});

const topbar = $(".top");
addEventListener("scroll", () => topbar.classList.toggle("scrolled", scrollY > 30), { passive: true });

renderToday();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
