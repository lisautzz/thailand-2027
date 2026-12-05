// =========================================================
// UNTERKÜNFTE: Reservierungen pro Station vergleichen
//
// Nutzt dieselbe Liste wie früher die Zeile "Reserviert" im Kalender:
// reservations: [{ id, station, name, who, checkIn, nights, cancelBy,
//                  status, link, note, price, rating: { komfort, lage, ausstattung } }]
//   status: "offen" (reserviert, noch stornierbar) | "behalten" | "storniert"
//   price:  Gesamtpreis in € für alle Nächte (für beide zusammen)
//   rating: je 1–5 Sterne
// =========================================================
import { PEOPLE, STATIONS } from "./config.js";
import { store, newId } from "./store.js";
import { $, esc, euro, addDays, daysBetween, fmtShort, todayIso } from "./utils.js";
import { openForm, toast } from "./ui.js";

const CRITERIA = [
  { key: "komfort", label: "Komfort", hint: "Zimmer, Bett, Ruhe" },
  { key: "lage", label: "Lage", hint: "Strand, Zentrum, Anbindung" },
  { key: "ausstattung", label: "Ausstattung", hint: "Pool, Frühstück, WLAN" },
];
const NONE = "__ohne";

let reservations = [];
let active = (() => {
  try { return localStorage.getItem("thai27:stays-station") || STATIONS[0]; } catch { return STATIONS[0]; }
})();

export function load() {
  reservations = store.load("reservations", []);
}

function save() {
  store.save("reservations", reservations);
  render();
}

// ---------- Station einer Reservierung ----------
const norm = (t) => (t || "").toLowerCase().replace(/^ko\s/, "koh ");
function guessStation(r) {
  if (r.station) return r.station;
  const hit = (text) => STATIONS.find((st) => norm(text).includes(norm(st)) || norm(text).includes(norm(st).replace("koh ", "")));
  // 1) Name der Unterkunft, 2) Etappe/Abschnitt im Kalender an diesem Tag, 3) Unterkunft im Kalender
  const fromName = hit(r.name);
  if (fromName) return fromName;
  const blocks = store.load("blocks", []).filter((b) => b.from <= r.checkIn && r.checkIn <= b.to)
    .sort((a, b) => (a.parentId ? -1 : 1) - (b.parentId ? -1 : 1)); // Abschnitte zuerst
  for (const b of blocks) { const s = hit(b.name); if (s) return s; }
  return hit(store.load("nights", {})[r.checkIn]?.stay) || NONE;
}

// Zeitraum, den der Kalender für eine Station kennt (für neue Einträge)
function stationRange(station) {
  const b = store.load("blocks", []).filter((x) => norm(x.name).includes(norm(station)) || norm(x.name).includes(norm(station).replace("koh ", "")))
    .sort((a, c) => (a.parentId ? -1 : 1) - (c.parentId ? -1 : 1))[0];
  return b ? { checkIn: b.from, nights: Math.max(1, daysBetween(b.from, b.to) + 1) } : { checkIn: "", nights: 1 };
}

// ---------- Bewertung ----------
const perNight = (r) => (r.price > 0 && r.nights > 0 ? r.price / r.nights : null);

// Gesamtnote 1–5: Durchschnitt aus den Sternen und einer Preisnote
// (günstigste Unterkunft der Station pro Nacht = 5, doppelt so teuer = 2,5 …)
function scores(list) {
  const active = list.filter((r) => r.status !== "storniert");
  const prices = active.map(perNight).filter((p) => p != null);
  const min = prices.length ? Math.min(...prices) : null;
  const out = {};
  for (const r of list) {
    const parts = CRITERIA.map((c) => r.rating?.[c.key]).filter((v) => v > 0);
    const pn = perNight(r);
    const priceScore = pn != null && min ? Math.min(5, (5 * min) / pn) : null; // höchstens 5
    if (priceScore != null) parts.push(priceScore);
    // Stornierte bekommen keine Gesamtnote
    const total = r.status !== "storniert" && parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : null;
    out[r.id] = { priceScore: r.status === "storniert" ? null : priceScore, total };
  }
  const ranked = active.filter((r) => out[r.id].total != null).sort((a, b) => out[b.id].total - out[a.id].total);
  if (ranked.length > 1) out[ranked[0].id].best = true;
  return out;
}

const fmtNote = (n) => (n == null ? "–" : n.toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }));
const safeLink = (u) => (/^https?:\/\//i.test(u || "") ? u : "");
const stars = (r, key) => {
  const v = r.rating?.[key] || 0;
  return `<span class="stars" role="radiogroup" aria-label="${key}">${[1, 2, 3, 4, 5].map((n) =>
    `<button class="star${n <= v ? " is-on" : ""}" data-rate="${r.id}" data-key="${key}" data-val="${n}" aria-label="${n} Sterne">★</button>`).join("")}</span>`;
};

// ---------- Darstellung ----------
export function render() {
  const byStation = {};
  for (const r of reservations) (byStation[guessStation(r)] ||= []).push(r);
  const tabs = [...STATIONS, ...(byStation[NONE]?.length ? [NONE] : [])];
  if (!tabs.includes(active)) active = STATIONS[0];

  // Reiter
  $("stays-tabs").innerHTML = tabs.map((st) => {
    const list = byStation[st] || [];
    const kept = list.some((r) => r.status === "behalten");
    return `<button class="seg${st === active ? " is-active" : ""}" data-station="${esc(st)}">
      ${st === NONE ? "Ohne Station" : esc(st)}${list.length ? `<span class="seg__count${kept ? " is-done" : ""}">${kept ? "✓" : list.length}</span>` : ""}
</button>`;
  }).join("");

  // Offene Stornierungen über alle Stationen
  const toCancel = reservations.filter((r) => r.status === "offen" && byStation[guessStation(r)]?.some((x) => x.status === "behalten"));
  $("stays-alert").hidden = !toCancel.length;
  $("stays-alert").innerHTML = toCancel.length
    ? `<strong>Nicht vergessen zu stornieren:</strong> ${toCancel.map((r) => `${esc(r.name)} (${esc(guessStation(r) === NONE ? "ohne Station" : guessStation(r))}, ${esc(r.who)}${r.cancelBy ? `, bis ${fmtShort(r.cancelBy)}` : ""})`).join(" · ")}`
    : "";

  const list = (byStation[active] || []).slice().sort((a, b) => (a.status === "storniert") - (b.status === "storniert") || (a.checkIn || "").localeCompare(b.checkIn || ""));
  const sc = scores(list);
  const today = todayIso();

  if (!list.length) {
    $("stays-cards").hidden = false;
    $("stays-cards").innerHTML = `<p class="empty">Noch keine Unterkünfte für ${esc(active === NONE ? "diese Liste" : active)}. Leg die erste mit „+ Unterkunft“ an.</p>`;
    $("stays-matrix").hidden = true;
    return;
  }

  // Karten: stehen als oberste Zeile in der Tabelle, genau über ihrer Spalte
  $("stays-cards").hidden = true;
  const cards = list.map((r) => {
    const link = safeLink(r.link);
    const urgent = r.status === "offen" && r.cancelBy && daysBetween(today, r.cancelBy) <= 7;
    const status = r.status === "behalten" ? "Behalten" : r.status === "storniert" ? "Storniert"
      : r.cancelBy ? `Storno bis ${fmtShort(r.cancelBy)}` : "Reserviert";
    const dates = r.checkIn ? `${fmtShort(r.checkIn)} – ${fmtShort(addDays(r.checkIn, r.nights || 1))} · ${r.nights || 1} ${r.nights === 1 ? "Nacht" : "Nächte"}` : "Datum offen";
    return `<article class="stay is-${r.status || "offen"}${urgent ? " is-urgent" : ""}${sc[r.id].best ? " is-best" : ""}">
      ${sc[r.id].best ? '<span class="stay__best">Beste Bewertung</span>' : ""}
      <div class="stay__top">
        <span class="tl-res__who tl-res__who--${PEOPLE.indexOf(r.who)}" title="reserviert von ${esc(r.who)}">${esc((r.who || "?").slice(0, 1))}</span>
        <h3 class="stay__name">${esc(r.name)}</h3>
        <button class="stay__edit" data-edit="${r.id}" aria-label="Bearbeiten">✎</button>
      </div>
      <p class="stay__dates">${dates}</p>
      <p class="stay__price">${r.price > 0 ? `${euro(r.price)} <span>· ${euro(perNight(r))} / Nacht</span>` : '<span>Preis fehlt</span>'}</p>
      <p class="stay__status">${status}</p>
      ${r.note ? `<p class="stay__note">${esc(r.note)}</p>` : ""}
      <div class="stay__actions">
        ${link ? `<a class="btn btn--small btn--primary" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Zur Buchung ↗</a>`
               : `<button class="btn btn--small btn--ghost-dark" data-edit="${r.id}">+ Link</button>`}
        ${r.status !== "behalten" ? `<button class="btn btn--small btn--ghost-dark" data-status="behalten" data-id="${r.id}">Behalten</button>` : ""}
        ${r.status !== "storniert" ? `<button class="btn btn--small btn--ghost-dark" data-status="storniert" data-id="${r.id}">Storniert</button>`
                                   : `<button class="btn btn--small btn--ghost-dark" data-status="offen" data-id="${r.id}">Wieder aktiv</button>`}
      </div>
    </article>`;
  });

  // Bewertungsmatrix
  $("stays-matrix").hidden = false;
  // Gleich breite Spalten; auf schmalen Bildschirmen wird seitlich gescrollt
  $("stays-matrix-table").style.minWidth = `calc(${window.innerWidth < 560 ? "6.5rem" : "11rem"} + ${list.length * (window.innerWidth < 560 ? 265 : 260)}px)`;
  const head = cards.map((c) => `<th class="mx-card" scope="col">${c}</th>`).join("");
  const row = (label, hint, cell) => `<tr><th scope="row">${label}${hint ? `<span>${hint}</span>` : ""}</th>${list.map((r) =>
    `<td class="${r.status === "storniert" ? "is-cancelled" : ""}${sc[r.id].best ? " is-best" : ""}">${cell(r)}</td>`).join("")}</tr>`;
  $("stays-matrix-table").innerHTML = `
    <thead><tr><th class="mx-corner"><span>Bewertung</span><small>Sterne antippen · Preis direkt eintragen</small></th>${head}</tr></thead>
    <tbody>
      ${row("Kosten gesamt", "für beide, alle Nächte", (r) => `<input class="mx-price" type="number" min="0" step="1" inputmode="decimal" value="${r.price ?? ""}" placeholder="€" data-price="${r.id}" aria-label="Preis ${esc(r.name)}"><span class="mx-unit">€</span>`)}
      ${row("Pro Nacht", "", (r) => (perNight(r) != null ? euro(perNight(r)) : "–"))}
      ${row("Preis-Note", "günstigste = 5", (r) => fmtNote(sc[r.id].priceScore))}
      ${CRITERIA.map((c) => row(c.label, c.hint, (r) => stars(r, c.key))).join("")}
    </tbody>
    <tfoot>${row("Gesamt", "Durchschnitt, max. 5", (r) => `<strong>${fmtNote(sc[r.id].total)}</strong>`)}</tfoot>`;
}

// ---------- Bearbeiten ----------
function edit(res, isNew = false) {
  openForm({
    title: isNew ? "Unterkunft hinzufügen" : res.name,
    fields: [
      { name: "name", label: "Unterkunft", type: "text", required: true, placeholder: "z. B. Railay Bay Resort" },
      { name: "link", label: "Link zur Buchung", type: "text", placeholder: "https://www.booking.com/…" },
      { type: "row", fields: [
        { name: "station", label: "Station", type: "select", options: STATIONS },
        { name: "who", label: "Reserviert von", type: "select", options: PEOPLE },
      ] },
      { type: "row", fields: [
        { name: "checkIn", label: "Check-in", type: "date" },
        { name: "nights", label: "Nächte", type: "number", min: 1, max: 60, step: 1 },
      ] },
      { type: "row", fields: [
        { name: "price", label: "Preis gesamt in €", type: "number", min: 0, step: "0.01" },
        { name: "cancelBy", label: "Kostenlos stornierbar bis", type: "date" },
      ] },
      { name: "status", label: "Status", type: "select", options: [
        { value: "offen", label: "Reserviert (noch stornierbar)" },
        { value: "behalten", label: "Behalten wir" },
        { value: "storniert", label: "Storniert" },
      ] },
      { name: "note", label: "Notiz", type: "textarea", rows: 2, placeholder: "Zimmerart, Buchungsnummer, Frühstück …" },
    ],
    values: { who: PEOPLE[0], status: "offen", nights: 1, ...res, station: res.station || (guessStation(res) === NONE ? STATIONS[0] : guessStation(res)) },
    onSave: (v) => {
      v.nights = Math.max(1, Math.round(v.nights || 1));
      if (v.link && !/^https?:\/\//i.test(v.link)) v.link = "https://" + v.link;
      const before = reservations.find((r) => r.id === res.id);
      if (isNew) reservations.push({ id: newId(), rating: {}, ...v });
      else Object.assign(before, v);
      active = v.station;
      remember();
      const r = isNew ? reservations.at(-1) : before;
      save();
      if (v.status === "behalten" && res.status !== "behalten") applyToCalendar(r);
    },
    onDelete: isNew ? null : () => {
      reservations = reservations.filter((r) => r.id !== res.id);
      save();
    },
  });
}

// "Behalten" → auf Wunsch als gebuchte Unterkunft in den Kalender übernehmen
function applyToCalendar(r) {
  if (!r.checkIn) return;
  if (!confirm(`„${r.name}“ auch im Kalender als gebuchte Unterkunft eintragen (${r.nights} ${r.nights === 1 ? "Nacht" : "Nächte"} ab ${fmtShort(r.checkIn)})?`)) return;
  const nights = store.load("nights", {});
  for (let i = 0; i < (r.nights || 1); i++) {
    nights[addDays(r.checkIn, i)] = { stay: r.name, booked: true, note: [r.link, r.note].filter(Boolean).join("\n") };
  }
  store.save("nights", nights);
  toast("Im Kalender eingetragen.");
}

function remember() {
  try { localStorage.setItem("thai27:stays-station", active); } catch { /* egal */ }
}

export function init() {
  const view = $("view-unterkuenfte");

  view.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    const d = b.dataset;
    if (d.station) { active = d.station; remember(); render(); }
    else if (b.id === "stays-add") {
      const st = active === NONE ? STATIONS[0] : active;
      edit({ station: st, ...stationRange(st), name: "", link: "", note: "" }, true);
    }
    else if (d.edit) edit(reservations.find((r) => r.id === d.edit));
    else if (d.status) {
      const r = reservations.find((x) => x.id === d.id);
      const was = r.status;
      r.status = d.status;
      if (!r.station) r.station = guessStation(r) === NONE ? "" : guessStation(r);
      save();
      if (d.status === "behalten" && was !== "behalten") applyToCalendar(r);
    }
    else if (d.rate) {
      const r = reservations.find((x) => x.id === d.rate);
      r.rating ||= {};
      const val = Number(d.val);
      r.rating[d.key] = r.rating[d.key] === val ? 0 : val; // nochmal tippen = Stern zurücknehmen
      save();
    }
  });

  // Preis direkt in der Matrix eintragen
  view.addEventListener("change", (e) => {
    const id = e.target.dataset.price;
    if (!id) return;
    const r = reservations.find((x) => x.id === id);
    const v = parseFloat(e.target.value);
    r.price = Number.isFinite(v) && v >= 0 ? v : null;
    save();
  });
}
