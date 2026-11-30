// =========================================================
// REISEROUTE AUF DER KARTE (Reiter "Reiseroute" auf der Seite Route)
//
// Unterkunfts-Orte in Reihenfolge + Transportweg zwischen je zwei Orten.
//   routemap: {
//     stops: [{ id, kind, name, lat, lon, link, note }],    // in Reiseroute-Reihenfolge
//     kind: "stay" (Unterkunft, nummeriert) | "airport" | "bus" | "pier" | "other" (Stationen, ohne Nummer)
//     legs:  { "<vonId>><nachId>": { mode, path, km, min, real } }
//   }
//   mode: "flug" | "auto" | "boot"
//   path: Liste von [lat, lon] – die Strecke wird einmal berechnet und
//         gespeichert, damit sie beim nächsten Öffnen sofort da ist.
//
// Straßenverlauf: OSRM (router.project-osrm.org, kostenloser Demo-Server
// auf OpenStreetMap-Basis).
// Boote: Für Fähren gibt es keinen freien Routendienst. Deshalb liegt in
// assets/sea-grid.json ein grobes Raster (ca. 4 km pro Feld), das sagt,
// wo Land und wo Meer ist. Darauf wird ein Weg nur über Wasser gesucht
// (A*-Suche) und danach geglättet – eine grobe Linie durchs Meer.
// =========================================================
import { store, newId } from "./store.js";
import { $, esc } from "./utils.js";
import { openForm, toast } from "./ui.js";

const MODES = {
  flug: { label: "Flugzeug", icon: "✈", color: "#d97706", dash: "2 8" },
  auto: { label: "Auto / Bus", icon: "▬", color: "#0f766e", dash: null },
  boot: { label: "Boot / Fähre", icon: "≈", color: "#2563eb", dash: "8 7" },
};

// Arten von Orten: Unterkünfte werden nummeriert, Stationen bekommen ein Symbol
const KINDS = {
  stay: { label: "Unterkunft" },
  airport: { label: "Flughafen", icon: "✈" },
  bus: { label: "Busbahnhof / Bahnhof", icon: "B" },
  pier: { label: "Hafen / Pier", icon: "⚓" },
  other: { label: "Sonstige Station", icon: "•" },
};
const isStay = (s) => !s.kind || s.kind === "stay";

// Nummer jeder Unterkunft (Stationen zählen nicht mit)
function stayNumbers() {
  const nums = {};
  let n = 0;
  for (const s of data.stops) if (isStay(s)) nums[s.id] = ++n;
  return nums;
}

function pinHtml(s, nums, extra = "") {
  return isStay(s)
    ? `<span class="stop-pin${extra}">${nums[s.id]}</span>`
    : `<span class="stop-pin stop-pin--station${extra}" title="${KINDS[s.kind]?.label || ""}">${KINDS[s.kind]?.icon || "•"}</span>`;
}

let data = { stops: [], legs: {} };
let map, layer;
let fitted = false;

export function load() {
  data = store.load("routemap", null) || { stops: [], legs: {} };
  data.legs ||= {};
  // Bootsstrecken aus der ersten Version (Straßenverlauf) einmal neu übers Meer berechnen
  for (const l of Object.values(data.legs)) if (l.mode === "boot" && !l.sea) l.path = null;
}

function save() {
  store.save("routemap", data);
  render();
}

const legKey = (a, b) => `${a.id}>${b.id}`;

// Alle Etappen in Reihenfolge (fehlende werden mit "Auto" angelegt)
function legs() {
  const out = [];
  for (let i = 0; i < data.stops.length - 1; i++) {
    const a = data.stops[i], b = data.stops[i + 1];
    const key = legKey(a, b);
    // Neue Strecke: über 500 km Luftlinie wird ein Flug vorgeschlagen
    data.legs[key] ||= { mode: kmBetween(a, b) > 500 ? "flug" : "auto", path: null };
    out.push({ key, a, b, leg: data.legs[key] });
  }
  return out;
}

// ---------- Strecken berechnen ----------
const toRad = (d) => (d * Math.PI) / 180;
function kmBetween(a, b) {
  const R = 6371, dLat = toRad(b.lat - a.lat), dLon = toRad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

// Geschwungener Bogen (für Flüge und Boote ohne bekannte Route)
function arc(a, b, bend = 0.18, steps = 48) {
  const mx = (a.lat + b.lat) / 2, my = (a.lon + b.lon) / 2;
  const cx = mx - (b.lon - a.lon) * bend, cy = my + (b.lat - a.lat) * bend;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, u = 1 - t;
    pts.push([u * u * a.lat + 2 * u * t * cx + t * t * b.lat, u * u * a.lon + 2 * u * t * cy + t * t * b.lon]);
  }
  return pts;
}

// ---------- Weg übers Meer ----------
let gridPromise = null;
function seaGrid() {
  gridPromise ||= fetch("assets/sea-grid.json").then((r) => r.json()).then((g) => {
    const bin = atob(g.land);
    g.bits = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return g;
  });
  return gridPromise;
}

function seaRoute(g, a, b) {
  const { w, h, step, lon0, lat0, bits } = g;
  const isLand = (c, r) => c < 0 || r < 0 || c >= w || r >= h || ((bits[(r * w + c) >> 3] >> ((r * w + c) & 7)) & 1);
  const cell = (p) => [Math.floor((p.lon - lon0) / step), Math.floor((p.lat - lat0) / step)];
  const toLatLon = (c, r) => [+(lat0 + (r + 0.5) * step).toFixed(4), +(lon0 + (c + 0.5) * step).toFixed(4)];
  const [ac, ar] = cell(a), [bc, br] = cell(b);
  if (ac < 0 || ar < 0 || ac >= w || ar >= h || bc < 0 || br < 0 || bc >= w || br >= h) return null;

  // Häfen liegen oft auf einem "Land"-Feld: zum nächsten Wasserfeld springen
  const nearestWater = (c, r) => {
    for (let d = 0; d <= 12; d++)
      for (let dr = -d; dr <= d; dr++)
        for (let dc = -d; dc <= d; dc++)
          if (Math.max(Math.abs(dr), Math.abs(dc)) === d && !isLand(c + dc, r + dr)) return [c + dc, r + dr];
    return null;
  };
  const start = nearestWater(ac, ar), goal = nearestWater(bc, br);
  if (!start || !goal) return null;

  // Felder direkt an der Küste sind etwas "teurer" → die Linie hält Abstand zum Land
  const coastal = (c, r) => isLand(c + 1, r) || isLand(c - 1, r) || isLand(c, r + 1) || isLand(c, r - 1);
  const key = (c, r) => r * w + c;
  const H = (c, r) => Math.hypot(c - goal[0], r - goal[1]);
  const gScore = new Map([[key(...start), 0]]);
  const came = new Map();
  // einfache Prioritätswarteschlange (binärer Heap)
  const heap = [[H(...start), start[0], start[1]]];
  const push = (n) => { heap.push(n); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0], last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
  let found = false, steps = 0;
  while (heap.length && steps++ < 400000) {
    const [, c, r] = pop();
    if (c === goal[0] && r === goal[1]) { found = true; break; }
    const gc = gScore.get(key(c, r));
    for (const [dc, dr] of DIRS) {
      const nc = c + dc, nr = r + dr;
      if (isLand(nc, nr)) continue;
      if (dc && dr && (isLand(c + dc, r) || isLand(c, r + dr))) continue; // nicht diagonal über Landecken
      const ng = gc + (dc && dr ? Math.SQRT2 : 1) + (coastal(nc, nr) ? 0.8 : 0);
      const k = key(nc, nr);
      if (ng < (gScore.get(k) ?? Infinity)) {
        gScore.set(k, ng);
        came.set(k, [c, r]);
        push([ng + H(nc, nr), nc, nr]);
      }
    }
  }
  if (!found) return null;

  let cells = [goal];
  for (let k = key(...goal); came.has(k); ) { const p = came.get(k); cells.push(p); k = key(...p); }
  cells.reverse();

  // Vereinfachen: Zwischenpunkte weglassen, solange die gerade Linie übers Wasser geht
  const clear = (p, q) => {
    const n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) * 2);
    for (let i = 1; i < n; i++) {
      const c = Math.round(p[0] + ((q[0] - p[0]) * i) / n), r = Math.round(p[1] + ((q[1] - p[1]) * i) / n);
      if (isLand(c, r) || coastal(c, r)) return false;
    }
    return true;
  };
  const simple = [cells[0]];
  let i = 0;
  while (i < cells.length - 1) {
    let j = cells.length - 1;
    while (j > i + 1 && !clear(cells[i], cells[j])) j--;
    simple.push(cells[j]);
    i = j;
  }

  // Glätten (Chaikin), damit die Linie geschwungen aussieht
  let pts = [[a.lat, a.lon], ...simple.map(([c, r]) => toLatLon(c, r)), [b.lat, b.lon]];
  for (let it = 0; it < 2; it++) {
    const out = [pts[0]];
    for (let k = 0; k < pts.length - 1; k++) {
      const [p, q] = [pts[k], pts[k + 1]];
      out.push([0.75 * p[0] + 0.25 * q[0], 0.75 * p[1] + 0.25 * q[1]], [0.25 * p[0] + 0.75 * q[0], 0.25 * p[1] + 0.75 * q[1]]);
    }
    out.push(pts.at(-1));
    pts = out;
  }
  pts = pts.map(([la, lo]) => [+la.toFixed(4), +lo.toFixed(4)]);

  let km = 0;
  for (let k = 1; k < pts.length; k++) km += kmBetween({ lat: pts[k - 1][0], lon: pts[k - 1][1] }, { lat: pts[k][0], lon: pts[k][1] });
  return { path: pts, km: Math.round(km) };
}

async function osrm(a, b) {
  const url = `https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=simplified&geometries=geojson`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("OSRM " + res.status);
  const json = await res.json();
  const r = json.routes?.[0];
  if (!r) throw new Error("keine Route");
  return {
    path: r.geometry.coordinates.map(([lon, lat]) => [+lat.toFixed(5), +lon.toFixed(5)]),
    km: Math.round(r.distance / 1000),
    min: Math.round(r.duration / 60),
  };
}

async function computeLeg(a, b, leg) {
  const straight = kmBetween(a, b);
  if (leg.mode === "flug") {
    return { path: arc(a, b, 0.18), km: Math.round(straight), min: null, real: false };
  }
  if (leg.mode === "boot") {
    try {
      const r = seaRoute(await seaGrid(), a, b);
      if (r) return { ...r, min: null, real: false, sea: true };
    } catch { /* Raster nicht geladen → Bogen */ }
    return { path: arc(a, b, 0.12, 32), km: Math.round(straight), min: null, real: false, sea: true };
  }
  try {
    return { ...(await osrm(a, b)), real: true };
  } catch {
    toast("Straßenverlauf nicht gefunden – es wird eine Luftlinie gezeigt.");
    return { path: arc(a, b, 0, 32), km: Math.round(straight), min: null, real: false };
  }
}

// Fehlende Strecken nacheinander berechnen (der Demo-Server mag keine Flut an Anfragen)
let computing = false;
async function computeMissing() {
  if (computing) return;
  computing = true;
  let changed = false;
  for (const { a, b, leg } of legs()) {
    if (leg.path) continue;
    Object.assign(leg, await computeLeg(a, b, leg));
    changed = true;
    render();
  }
  computing = false;
  if (changed) save();
}

// ---------- Darstellung ----------
const fmtDur = (min) => (min == null ? "" : min < 60 ? `${min} Min` : `${Math.floor(min / 60)} Std ${String(min % 60).padStart(2, "0")}`);
const safeLink = (u) => (/^https?:\/\//i.test(u || "") ? u : "");

export function render() {
  renderList();
  if (!map) return;
  layer.clearLayers();

  const all = legs();
  for (const { leg, a, b } of all) {
    const m = MODES[leg.mode] || MODES.auto;
    const path = leg.path || [[a.lat, a.lon], [b.lat, b.lon]];
    L.polyline(path, { color: "#fff", weight: 7, opacity: 0.85 }).addTo(layer);
    L.polyline(path, { color: m.color, weight: 4, dashArray: m.dash, opacity: leg.path ? 1 : 0.4 })
      .bindTooltip(`${m.label}${leg.km ? ` · ${leg.km} km` : ""}${leg.min ? ` · ${fmtDur(leg.min)}` : ""}`, { sticky: true })
      .addTo(layer);
  }

  const nums = stayNumbers();
  data.stops.forEach((s) => {
    const size = isStay(s) ? 28 : 22;
    const icon = L.divIcon({ className: "stop-pin-wrap", html: pinHtml(s, nums), iconSize: [size, size], iconAnchor: [size / 2, size / 2] });
    const link = safeLink(s.link);
    L.marker([s.lat, s.lon], { icon, title: s.name, zIndexOffset: isStay(s) ? 100 : 0 })
      .bindPopup(`<strong>${isStay(s) ? nums[s.id] + ". " : ""}${esc(s.name)}</strong>
        ${!isStay(s) ? `<br><span class="rm-popup__note">${esc(KINDS[s.kind]?.label || "")}</span>` : ""}
        ${s.note ? `<br><span class="rm-popup__note">${esc(s.note)}</span>` : ""}
        ${link ? `<br><a href="${esc(link)}" target="_blank" rel="noopener noreferrer">Unterkunft ansehen ↗</a>` : ""}`)
      .addTo(layer);
  });

  if (!fitted && data.stops.length) {
    map.fitBounds(data.stops.map((s) => [s.lat, s.lon]), { padding: [40, 40], maxZoom: 9 });
    fitted = true;
  }
  if (all.some((l) => !l.leg.path)) computeMissing();
}

function renderList() {
  const list = $("rm-list");
  if (!list) return;
  if (!data.stops.length) {
    list.innerHTML = '<li class="empty">Noch keine Orte. Such oben nach eurer ersten Unterkunft oder tippe auf die Karte.</li>';
    $("rm-summary").textContent = "";
    return;
  }
  const all = legs();
  const nums = stayNumbers();
  list.innerHTML = data.stops.map((s, i) => {
    const link = safeLink(s.link);
    const stop = `<li class="rm-stop${isStay(s) ? "" : " rm-stop--station"}">
      ${pinHtml(s, nums, " stop-pin--static")}
      <button class="rm-stop__main" data-focus="${s.id}">
        <span class="rm-stop__name">${esc(s.name)}</span>
        ${!isStay(s) ? `<span class="rm-stop__kind">${esc(KINDS[s.kind]?.label || "")}</span>` : ""}
        ${s.note ? `<span class="rm-stop__note">${esc(s.note)}</span>` : ""}
      </button>
      ${link ? `<a class="rm-stop__link" href="${esc(link)}" target="_blank" rel="noopener noreferrer" title="Unterkunft öffnen">↗</a>` : ""}
      <span class="rm-stop__tools">
        <button data-move="${s.id}" data-dir="-1" ${i === 0 ? "disabled" : ""} aria-label="Nach oben">↑</button>
        <button data-move="${s.id}" data-dir="1" ${i === data.stops.length - 1 ? "disabled" : ""} aria-label="Nach unten">↓</button>
        <button data-edit-stop="${s.id}" aria-label="Bearbeiten">✎</button>
      </span>
    </li>`;
    const l = all[i];
    if (!l) return stop;
    const info = !l.leg.path ? "wird berechnet …"
      : [l.leg.km ? `${l.leg.mode === "boot" ? "ca. " : ""}${l.leg.km} km` : "", fmtDur(l.leg.min), l.leg.mode === "auto" && !l.leg.real ? "Luftlinie" : ""].filter(Boolean).join(" · ");
    return stop + `<li class="rm-leg" style="--c:${(MODES[l.leg.mode] || MODES.auto).color}">
      <select data-leg="${l.key}" aria-label="Transportmittel">
        ${Object.entries(MODES).map(([k, m]) => `<option value="${k}"${k === l.leg.mode ? " selected" : ""}>${m.icon}  ${m.label}</option>`).join("")}
      </select>
      <span class="rm-leg__info">${info}</span>
    </li>`;
  }).join("");

  const road = all.filter((l) => l.leg.mode !== "flug").reduce((s, l) => s + (l.leg.km || 0), 0);
  const flights = all.filter((l) => l.leg.mode === "flug").length;
  const stays = data.stops.filter(isStay).length;
  $("rm-summary").textContent = `${stays} ${stays === 1 ? "Unterkunft" : "Unterkünfte"} · ${flights} ${flights === 1 ? "Flug" : "Flüge"} · ${road} km auf Straße und Wasser`;
}

// ---------- Bearbeiten ----------
function stayNames() {
  const nights = store.load("nights", {});
  return [...new Set(Object.values(nights).map((n) => n?.stay).filter(Boolean))];
}

function editStop(stop, isNew = false) {
  openForm({
    title: isNew ? "Ort auf der Route" : stop.name,
    fields: [
      { name: "kind", label: "Art", type: "select", options: Object.entries(KINDS).map(([value, k]) => ({ value, label: k.label })),
        hint: "Nur Unterkünfte werden nummeriert." },
      { name: "name", label: "Name", type: "text", required: true, placeholder: "z. B. Railay Bay Resort oder Flughafen Krabi" },
      { name: "link", label: "Link (optional)", type: "text", placeholder: "https://www.booking.com/…" },
      { name: "note", label: "Notiz", type: "textarea", rows: 2, placeholder: "z. B. 3 Nächte, Check-in ab 14 Uhr" },
      ...(isNew && data.stops.length ? [{ name: "pos", label: "Einfügen", type: "select",
        options: [{ value: "end", label: "Am Ende der Route" }, ...data.stops.map((s, i) => ({ value: String(i), label: `Vor ${s.name}` }))] }] : []),
    ],
    values: { kind: "stay", ...stop, pos: "end" },
    onSave: (v) => {
      const link = v.link && !/^https?:\/\//i.test(v.link) ? "https://" + v.link : v.link;
      if (isNew) {
        const s = { id: newId(), kind: v.kind, name: v.name, lat: stop.lat, lon: stop.lon, link, note: v.note };
        if (v.pos && v.pos !== "end") data.stops.splice(+v.pos, 0, s);
        else data.stops.push(s);
      } else Object.assign(data.stops.find((s) => s.id === stop.id), { kind: v.kind, name: v.name, link, note: v.note });
      save();
    },
    onDelete: isNew ? null : () => {
      data.stops = data.stops.filter((s) => s.id !== stop.id);
      cleanLegs();
      save();
    },
  });
  // Vorschläge aus den Unterkünften im Kalender
  const input = document.querySelector("dialog.dialog input[name=name]");
  if (input) {
    let dl = document.getElementById("rm-stay-names");
    if (!dl) { dl = document.createElement("datalist"); dl.id = "rm-stay-names"; document.body.append(dl); }
    dl.innerHTML = stayNames().map((n) => `<option value="${esc(n)}">`).join("");
    input.setAttribute("list", "rm-stay-names");
  }
}

// Strecken löschen, deren Orte es nicht mehr gibt
function cleanLegs() {
  const ids = new Set(data.stops.map((s) => s.id));
  for (const k of Object.keys(data.legs)) {
    const [a, b] = k.split(">");
    if (!ids.has(a) || !ids.has(b)) delete data.legs[k];
  }
}

// ---------- Suche (Nominatim) ----------
async function search(query) {
  const box = $("rm-results");
  box.hidden = false;
  box.innerHTML = '<li class="results__msg">Suche …</li>';
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=6&countrycodes=th,sg,my&accept-language=de&q=${encodeURIComponent(query)}`;
    const results = await (await fetch(url)).json();
    box.innerHTML = results.length
      ? results.map((r, i) => `<li><button data-result="${i}"><strong>${esc(r.name || r.display_name.split(",")[0])}</strong>
          <span>${esc(r.display_name)}</span></button></li>`).join("")
      : '<li class="results__msg">Nichts gefunden. Tipp: Ort statt Hotelname suchen, oder direkt auf die Karte tippen.</li>';
    box.onclick = (e) => {
      const btn = e.target.closest("[data-result]");
      if (!btn) return;
      const r = results[btn.dataset.result];
      box.hidden = true;
      $("rm-query").value = "";
      map?.flyTo([+r.lat, +r.lon], 11);
      // Flughäfen, Busbahnhöfe und Häfen anhand der OpenStreetMap-Daten vorschlagen
      const kind = r.type === "aerodrome" || /airport|flughafen/i.test(r.display_name) ? "airport"
        : r.category === "amenity" && r.type === "bus_station" ? "bus"
        : /pier|ferry|harbour|hafen/i.test(`${r.type} ${r.name}`) ? "pier" : "stay";
      editStop({ kind, name: r.name || r.display_name.split(",")[0], lat: +r.lat, lon: +r.lon, link: "", note: "" }, true);
    };
  } catch {
    box.innerHTML = '<li class="results__msg">Suche gerade nicht möglich. Du kannst den Ort direkt auf der Karte antippen.</li>';
  }
}

// ---------- Start ----------
export function show() {
  if (!window.L) {
    $("rm-map").innerHTML = '<p class="empty">Die Karte konnte nicht geladen werden. Bist du online?</p>';
    return;
  }
  if (!map) {
    map = L.map("rm-map", { zoomControl: false }).setView([9.5, 100.5], 6);
    L.control.zoom({ zoomInTitle: "Hineinzoomen", zoomOutTitle: "Herauszoomen" }).addTo(map);
    map.attributionControl.setPrefix(false);
    L.tileLayer("https://tile.openstreetmap.de/{z}/{x}/{y}.png", {
      maxZoom: 18,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>-Mitwirkende · Routen: <a href="https://project-osrm.org">OSRM</a>',
    }).addTo(map);
    layer = L.layerGroup().addTo(map);
    map.on("click", (e) => editStop({ name: "", lat: e.latlng.lat, lon: e.latlng.lng, link: "", note: "" }, true));
  }
  render();
  setTimeout(() => map.invalidateSize(), 0);
}

export function init() {
  $("rm-search").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("rm-query").value.trim();
    if (q) search(q);
  });

  $("rm-list").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const d = btn.dataset;
    if (d.focus) {
      const s = data.stops.find((x) => x.id === d.focus);
      if (s && map) map.flyTo([s.lat, s.lon], 11);
    } else if (d.editStop) {
      editStop(data.stops.find((x) => x.id === d.editStop));
    } else if (d.move) {
      const i = data.stops.findIndex((x) => x.id === d.move), j = i + Number(d.dir);
      if (j < 0 || j >= data.stops.length) return;
      // Strecken bleiben gespeichert: schiebt man zurück, ist alles wieder wie vorher
      [data.stops[i], data.stops[j]] = [data.stops[j], data.stops[i]];
      save();
    }
  });

  $("rm-list").addEventListener("change", (e) => {
    const key = e.target.dataset.leg;
    if (!key) return;
    data.legs[key] = { mode: e.target.value, path: null }; // neu berechnen lassen
    save();
  });

  $("rm-recalc").addEventListener("click", () => {
    for (const l of Object.values(data.legs)) l.path = null;
    save();
  });
}
