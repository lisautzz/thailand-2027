// =========================================================
// REISEROUTE als horizontale Kalender-Timeline
//
// Zeilen (von oben nach unten):
//   1. Tage (Spaltenköpfe)
//   2. Etappen          – z. B. "Bangkok", "Rundreise Süden"
//   3. Abschnitte       – Unterblöcke einer Etappe, z. B. "Krabi"
//   4. Aktivitäten      – pro Tag
//   5. Nächte           – Pfeil von Tag zu Tag mit der Unterkunft
// =========================================================
import { TRIP, DEFAULT_BLOCKS, COLORS, PEOPLE } from "./config.js";
import { store, newId } from "./store.js";
import { $, esc, addDays, daysBetween, fmtDay, fmtShort, fmtRange, fmtParts, todayIso } from "./utils.js";
import { openForm } from "./ui.js";

// ---- Daten ----
// blocks:     [{ id, name, from, to, color, parentId }]  parentId = null → Etappe
// activities: [{ id, date, title, time, note, booked }]
// nights:     { "2027-02-28": { stay, booked, note } }   = Nacht vom 28. auf den 1.
let blocks = [], activities = [], nights = {};
// Reservierungen: mehrere Unterkünfte pro Station, die man noch stornieren kann
// reservations: [{ id, name, who, checkIn, nights, cancelBy, status, link, note }]
//   status: "offen" (reserviert, noch stornierbar) | "behalten" | "storniert"
let reservations = [];

// Liest die Daten aus dem Speicher – beim Start und wenn Michel/Lisa
// auf einem anderen Gerät etwas geändert hat
export function load() {
  blocks = store.load("blocks", null) ?? DEFAULT_BLOCKS.map((b) => ({ ...b, id: newId(), parentId: null }));
  activities = store.load("activities", []);
  nights = store.load("nights", {});
  reservations = store.load("reservations", []);
  if (!store.has("blocks")) store.save("blocks", blocks); // Start-Etappen einmal festschreiben (feste IDs)
  migrateV1();
}

// Übernimmt Einträge aus der ersten Version der Seite (eine Karte pro Tag)
function migrateV1() {
  const old = store.load("days", null);
  if (!old || store.has("activities")) return;
  for (const [date, d] of Object.entries(old)) {
    if (d.stay) nights[date] = { stay: d.stay, booked: !!d.stayBooked, note: "" };
    if (d.plans) activities.push({ id: newId(), date, title: d.plans.split("\n")[0].slice(0, 60), time: "", note: d.plans, booked: false });
    if (d.bookings) activities.push({ id: newId(), date, title: "Buchung", time: "", note: d.bookings, booked: true });
  }
  store.save("activities", activities);
  store.save("nights", nights);
}

// Speichert nur die Liste, die sich geändert hat (wichtig, damit
// gleichzeitige Änderungen an anderen Listen nicht überschrieben werden)
const DATA = { blocks: () => blocks, activities: () => activities, nights: () => nights, reservations: () => reservations };
function saveAndRender(key) {
  store.save(key, DATA[key]());
  render();
}

// ---- Berechnungen ----
function getRange() {
  let start = TRIP.start, end = TRIP.end;
  for (const b of blocks) {
    if (b.from < start) start = b.from;
    if (b.to > end) end = b.to;
  }
  const days = Array.from({ length: daysBetween(start, end) + 1 }, (_, i) => addDays(start, i));
  return { start, end, days };
}

const topBlocks = () => blocks.filter((b) => !b.parentId);
const subBlocks = () => blocks.filter((b) => b.parentId && blocks.some((p) => p.id === b.parentId));

// Verteilt überlappende Blöcke auf mehrere Spuren (wie Termine im Kalender)
function assignLanes(items) {
  const laneEnds = [];
  const sorted = [...items].sort((a, b) => a.from.localeCompare(b.from) || b.to.localeCompare(a.to));
  for (const it of sorted) {
    let lane = laneEnds.findIndex((end) => end < it.from);
    if (lane === -1) lane = laneEnds.length;
    laneEnds[lane] = it.to;
    it._lane = lane;
  }
  return Math.max(1, laneEnds.length);
}

// Fasst aufeinanderfolgende Nächte in derselben Unterkunft zusammen.
// Gespeichert wird weiterhin eine Nacht pro Datum – so bleiben alte Daten gültig.
const sameStay = (a, b) =>
  a && b && a.stay === b.stay && !!a.booked === !!b.booked && (a.note || "") === (b.note || "");

function groupStays(nightDates) {
  const groups = [];
  for (const d of nightDates) {
    const n = nights[d]?.stay ? nights[d] : null;
    const last = groups.at(-1);
    if (n && last?.stay && sameStay(last.stay, n) && addDays(last.from, last.count) === d) last.count++;
    else groups.push({ from: d, count: 1, stay: n });
  }
  return groups;
}

function stayAt(date) {
  const { days } = getRange();
  return groupStays(days.slice(0, -1)).find((g) => g.stay && g.from <= date && date < addDays(g.from, g.count));
}

// ---- Darstellung ----
let firstRender = true;

export function render() {
  const { start, end, days } = getRange();
  const tops = topBlocks();
  const subs = subBlocks();
  const L1 = assignLanes(tops);
  const L2 = assignLanes(subs);

  // Reservierungen wie Termine auf Spuren verteilen (Zeitraum = die Nächte)
  const resItems = reservations.map((r) => ({ r, from: r.checkIn, to: addDays(r.checkIn, Math.max(1, r.nights || 1) - 1) }));
  const L3 = assignLanes(resItems);

  const ROW_TOP = 2, ROW_SUB = ROW_TOP + L1, ROW_ACT = ROW_SUB + L2, ROW_NIGHT = ROW_ACT + 1, ROW_RES = ROW_NIGHT + 1;
  const ROWS = ROW_RES + L3 - 1;
  const col = (iso) => daysBetween(start, iso) + 2; // Spalte 1 = Beschriftung
  const today = todayIso();

  const grid = $("tl-grid");
  grid.style.gridTemplateColumns = `var(--label-w) repeat(${days.length}, var(--day-w))`;
  grid.style.gridTemplateRows = `auto repeat(${L1}, 44px) repeat(${L2}, 40px) minmax(150px, 1fr) 64px repeat(${L3}, 40px)`;

  const html = [];

  // Beschriftungen links (bleiben beim Scrollen stehen)
  html.push(`<div class="tl-corner" style="grid-row:1;grid-column:1"></div>`);
  // Auf dem Handy wird statt des Worts nur ein Symbol gezeigt
  const label = (row, span, text, icon) =>
    html.push(`<div class="tl-label" style="grid-row:${row} / span ${span};grid-column:1" title="${text}">
      <span class="tl-label__text">${text}</span><span class="tl-label__icon" aria-hidden="true">${icon}</span></div>`);
  label(ROW_TOP, L1, "Etappen", "◼");
  label(ROW_SUB, L2, "Abschnitte", "◻");
  label(ROW_ACT, 1, "Aktivitäten", "•");
  label(ROW_NIGHT, 1, "Unterkunft", "☾");
  label(ROW_RES, L3, "Reserviert", "R");

  // Tagesspalten (Hintergrund + Kopf)
  days.forEach((iso, i) => {
    const p = fmtParts(iso);
    const cls = `${p.weekend ? " is-weekend" : ""}${iso === today ? " is-today" : ""}`;
    html.push(`<div class="tl-col${cls}" style="grid-column:${i + 2};grid-row:1 / ${ROWS + 1}" data-col="${iso}"></div>`);
    html.push(`<div class="tl-day${cls}" style="grid-column:${i + 2};grid-row:1">
      <span class="tl-day__wd">${p.weekday}</span>
      <span class="tl-day__num">${p.day}</span>
      <span class="tl-day__mon">${p.month}</span>
      <span class="tl-day__no">Tag ${i + 1}</span>
    </div>`);
    // Klickflächen zum Anlegen neuer Blöcke
    html.push(`<button class="tl-slot" style="grid-column:${i + 2};grid-row:${ROW_TOP} / span ${L1}" data-add-block="top" data-date="${iso}" aria-label="Etappe am ${fmtDay(iso)} anlegen">+</button>`);
    html.push(`<button class="tl-slot" style="grid-column:${i + 2};grid-row:${ROW_SUB} / span ${L2}" data-add-block="sub" data-date="${iso}" aria-label="Abschnitt am ${fmtDay(iso)} anlegen">+</button>`);
    html.push(`<button class="tl-slot" style="grid-column:${i + 2};grid-row:${ROW_RES} / span ${L3}" data-add-res="${iso}" aria-label="Reservierung ab ${fmtDay(iso)} eintragen">+</button>`);
  });

  // Etappen und Abschnitte
  const blockHtml = (b, row, isSub) => {
    const from = b.from < start ? start : b.from;
    const to = b.to > end ? end : b.to;
    const span = daysBetween(from, to) + 1;
    const parent = isSub ? blocks.find((p) => p.id === b.parentId) : null;
    const color = b.color || parent?.color || COLORS[0].value;
    return `<button class="tl-block${isSub ? " tl-block--sub" : ""}" data-block="${b.id}"
      style="grid-column:${col(from)} / span ${span};grid-row:${row + b._lane};--c:${color}">
      <strong>${esc(b.name)}</strong><span>${fmtRange(b.from, b.to)} · ${daysBetween(b.from, b.to) + 1} ${b.from === b.to ? "Tag" : "Tage"}</span>
    </button>`;
  };
  html.push(`<div class="tl-rowline" style="grid-column:2 / -1;grid-row:${ROW_SUB}"></div>`);
  tops.forEach((b) => html.push(blockHtml(b, ROW_TOP, false)));
  subs.forEach((b) => html.push(blockHtml(b, ROW_SUB, true)));

  // Aktivitäten pro Tag
  days.forEach((iso, i) => {
    const acts = activities
      .filter((a) => a.date === iso)
      .sort((a, b) => (a.time || "99").localeCompare(b.time || "99"));
    html.push(`<div class="tl-acts" style="grid-column:${i + 2};grid-row:${ROW_ACT}">
      ${acts.map((a) => `<button class="tl-act${a.booked ? " is-booked" : ""}" data-act="${a.id}">
        ${a.time ? `<span class="tl-act__time">${esc(a.time)}</span>` : ""}
        <span class="tl-act__title">${esc(a.title)}</span>
        ${a.booked ? '<span class="tl-act__booked" title="gebucht">✓</span>' : ""}
      </button>`).join("")}
      <button class="tl-add" data-add-act="${iso}">+ Aktivität</button>
    </div>`);
  });

  // Unterkünfte: ein Pfeil von der Mitte des Check-in-Tags zur Mitte des
  // Check-out-Tags. Mehrere Nächte in derselben Unterkunft = ein langer Pfeil.
  html.push(`<div class="tl-rowline" style="grid-column:2 / -1;grid-row:${ROW_NIGHT}"></div>`);
  for (const g of groupStays(days.slice(0, -1))) {
    const i = daysBetween(start, g.from);
    if (!g.stay) {
      html.push(`<div class="tl-night" style="grid-column:${i + 2} / span 2;grid-row:${ROW_NIGHT}">
        <button class="tl-night__btn is-empty" data-night="${g.from}" title="Nacht ${fmtDay(g.from)} → ${fmtDay(addDays(g.from, 1))}">
          <span class="tl-night__label"><span class="tl-night__name">+ Unterkunft</span></span>
          <span class="tl-night__arrow"></span>
        </button>
      </div>`);
      continue;
    }
    const n = g.stay;
    const state = n.booked ? "is-booked" : "is-open";
    html.push(`<div class="tl-night" style="grid-column:${i + 2} / span ${g.count + 1};grid-row:${ROW_NIGHT}">
      <button class="tl-night__btn ${state}" data-night="${g.from}" title="${esc(n.stay)}: ${fmtDay(g.from)} → ${fmtDay(addDays(g.from, g.count))}">
        <span class="tl-night__label">
          <span class="tl-night__name">${esc(n.stay)}</span>
          <span class="tl-night__meta">${g.count} ${g.count === 1 ? "Nacht" : "Nächte"} · ${n.booked ? "gebucht" : "offen"}</span>
        </span>
        <span class="tl-night__arrow"></span>
      </button>
    </div>`);
  }

  // Reservierungen unter dem Unterkunfts-Pfeil
  html.push(`<div class="tl-rowline" style="grid-column:2 / -1;grid-row:${ROW_RES}"></div>`);
  for (const it of resItems) {
    const r = it.r;
    if (r.checkIn > end || addDays(r.checkIn, r.nights || 1) < start) continue;
    const from = r.checkIn < start ? start : r.checkIn;
    const span = Math.min(daysBetween(from, addDays(r.checkIn, r.nights || 1)), daysBetween(from, end)) + 1;
    const urgent = r.status === "offen" && r.cancelBy && daysBetween(today, r.cancelBy) <= 7;
    const statusTxt = r.status === "behalten" ? "behalten" : r.status === "storniert" ? "storniert"
      : r.cancelBy ? `storno bis ${fmtShort(r.cancelBy)}` : "reserviert";
    html.push(`<div class="tl-res-wrap" style="grid-column:${col(from)} / span ${span};grid-row:${ROW_RES + it._lane}">
      <button class="tl-res is-${r.status || "offen"}${urgent ? " is-urgent" : ""}" data-res="${r.id}"
        title="${esc(r.name)} · reserviert von ${esc(r.who)} · ${statusTxt}">
        <span class="tl-res__who tl-res__who--${PEOPLE.indexOf(r.who)}">${esc((r.who || "?").slice(0, 1))}</span>
        <span class="tl-res__name">${esc(r.name)}</span>
        <span class="tl-res__status">${statusTxt}</span>
      </button>
    </div>`);
  }

  grid.innerHTML = html.join("");
  fitDays();

  // Zusammenfassung über der Timeline
  const booked = days.slice(0, -1).filter((d) => nights[d]?.stay && nights[d]?.booked).length;
  const toCancel = reservations.filter((r) => r.status === "offen").length;
  $("route-summary").textContent =
    `${fmtRange(start, end)} · ${days.length} Tage · ${booked} von ${days.length - 1} Nächten gebucht · ${activities.length} Aktivitäten` +
    (toCancel ? ` · ${toCancel} ${toCancel === 1 ? "Reservierung" : "Reservierungen"} noch offen` : "");

  if (firstRender) {
    firstRender = false;
    requestAnimationFrame(() => scrollToDate(today >= start && today <= end ? today : start, false));
  }
}

// ---- Scrollen ----
const scroller = () => $("tl-scroll");
const dayWidth = () => scroller().querySelector(".tl-day")?.offsetWidth || 160;

function scrollToDate(iso, smooth = true) {
  const colEl = scroller().querySelector(`[data-col="${iso}"]`);
  if (!colEl) return;
  const labelW = scroller().querySelector(".tl-corner")?.offsetWidth || 0;
  scroller().scrollTo({ left: colEl.offsetLeft - labelW, behavior: smooth ? "smooth" : "auto" });
}

// ---- Bearbeiten ----
const colorOptions = COLORS.map((c) => ({ value: c.value, label: c.name }));

function editBlock(block, isNew = false) {
  const hasChildren = blocks.some((b) => b.parentId === block.id);
  const parentOptions = [
    { value: "", label: "– keine (eigene Etappe) –" },
    ...(hasChildren ? [] : topBlocks().filter((b) => b.id !== block.id).map((b) => ({ value: b.id, label: b.name }))),
  ];
  const isSub = !!block.parentId;

  openForm({
    title: isNew ? (isSub ? "Neuer Abschnitt" : "Neue Etappe") : isSub ? "Abschnitt bearbeiten" : "Etappe bearbeiten",
    fields: [
      { name: "name", label: "Name", type: "text", required: true, placeholder: isSub ? "z. B. Krabi, Koh Lanta" : "z. B. Bangkok" },
      { type: "row", fields: [
        { name: "from", label: "Von", type: "date", required: true },
        { name: "to", label: "Bis (einschließlich)", type: "date", required: true },
      ] },
      { name: "color", label: "Farbe", type: "select", options: colorOptions },
      { name: "parentId", label: "Gehört zu Etappe", type: "select", options: parentOptions,
        hint: hasChildren ? "Diese Etappe hat Abschnitte und bleibt deshalb eine Etappe." : "Mit einer Etappe ausgewählt wird der Block zum Abschnitt." },
    ],
    values: { ...block, parentId: block.parentId || "" },
    onSave: (v) => {
      if (v.to < v.from) [v.from, v.to] = [v.to, v.from];
      const data = { name: v.name, from: v.from, to: v.to, color: v.color, parentId: v.parentId || null };
      if (isNew) blocks.push({ id: newId(), ...data });
      else Object.assign(blocks.find((b) => b.id === block.id), data);
      saveAndRender("blocks");
    },
    onDelete: isNew ? null : () => {
      // Abschnitte einer gelöschten Etappe werden mit gelöscht
      blocks = blocks.filter((b) => b.id !== block.id && b.parentId !== block.id);
      saveAndRender("blocks");
    },
  });
}

function newBlock(level, date) {
  if (level === "sub") {
    const parent = topBlocks().find((b) => b.from <= date && date <= b.to);
    editBlock({ name: "", from: date, to: date, color: parent?.color || COLORS[0].value, parentId: parent?.id || "" }, true);
  } else {
    editBlock({ name: "", from: date, to: date, color: COLORS[0].value, parentId: null }, true);
  }
}

function editActivity(act, isNew = false) {
  const { start, end } = getRange();
  openForm({
    title: isNew ? `Aktivität am ${fmtDay(act.date)}` : "Aktivität bearbeiten",
    fields: [
      { name: "title", label: "Was?", type: "text", required: true, placeholder: "z. B. Kochkurs, Bootstour, Tempel" },
      { type: "row", fields: [
        { name: "date", label: "Tag", type: "date", required: true, min: start, max: end },
        { name: "time", label: "Uhrzeit (optional)", type: "time" },
      ] },
      { name: "note", label: "Notizen", type: "textarea", placeholder: "Treffpunkt, Preis, Link, …" },
      { name: "booked", label: "Schon gebucht / reserviert", type: "checkbox" },
    ],
    values: act,
    onSave: (v) => {
      if (isNew) activities.push({ id: newId(), ...v });
      else Object.assign(activities.find((a) => a.id === act.id), v);
      saveAndRender("activities");
    },
    onDelete: isNew ? null : () => {
      activities = activities.filter((a) => a.id !== act.id);
      saveAndRender("activities");
    },
  });
}

function editStay(date) {
  const group = stayAt(date);
  const { end } = getRange();
  // Neue Unterkunft: Vorschlag aus der Nacht davor (z. B. wenn man verlängert)
  const prev = !group && nights[addDays(date, -1)]?.stay ? nights[addDays(date, -1)] : null;
  const values = group
    ? { ...group.stay, checkIn: group.from, count: group.count }
    : { stay: prev?.stay || "", note: prev?.note || "", booked: !!prev?.booked, checkIn: date, count: 1 };

  openForm({
    title: group ? "Unterkunft bearbeiten" : "Unterkunft eintragen",
    fields: [
      { name: "stay", label: "Unterkunft", type: "text", required: true, placeholder: "Hotel, Hostel, Airbnb, Nachtzug …",
        hint: prev ? "Vorschlag aus der Nacht davor" : "" },
      { type: "row", fields: [
        { name: "checkIn", label: "Check-in", type: "date", required: true, max: addDays(end, -1) },
        { name: "count", label: "Anzahl Nächte", type: "number", required: true, min: 1, max: 60, step: 1 },
      ] },
      { name: "note", label: "Notizen", type: "textarea", placeholder: "Adresse, Link, Check-in-Zeit, Preis …" },
      { name: "booked", label: "Gebucht", type: "checkbox" },
    ],
    values,
    onSave: (v) => {
      const count = Math.max(1, Math.round(v.count || 1));
      // Alten Zeitraum freigeben, dann alle Nächte des neuen Zeitraums setzen
      if (group) for (let i = 0; i < group.count; i++) delete nights[addDays(group.from, i)];
      for (let i = 0; i < count; i++) {
        nights[addDays(v.checkIn, i)] = { stay: v.stay, note: v.note, booked: v.booked };
      }
      saveAndRender("nights");
    },
    onDelete: group ? () => {
      for (let i = 0; i < group.count; i++) delete nights[addDays(group.from, i)];
      saveAndRender("nights");
    } : null,
  });
}

// Tagesbreite an den Bildschirm anpassen: so viele Tage wie möglich
// (mind. ~150 px pro Tag), und die verfügbare Breite wird ganz ausgenutzt.
function fitDays() {
  const el = scroller();
  const grid = $("tl-grid");
  if (!el.clientWidth) return;
  const labelW = el.querySelector(".tl-corner")?.offsetWidth || 0;
  const avail = el.clientWidth - labelW;
  const total = getRange().days.length;
  const min = window.innerWidth < 640 ? 132 : 150;
  const visible = Math.max(1, Math.min(total, Math.floor(avail / min)));
  grid.style.setProperty("--day-w", Math.floor(avail / visible) + "px");
}

function editReservation(res, isNew = false) {
  const { end } = getRange();
  openForm({
    title: isNew ? "Reservierung eintragen" : "Reservierung",
    fields: [
      { name: "name", label: "Unterkunft", type: "text", required: true, placeholder: "z. B. Railay Bay Resort (Booking.com)" },
      { type: "row", fields: [
        { name: "who", label: "Reserviert von", type: "select", options: PEOPLE },
        { name: "status", label: "Status", type: "select", options: [
          { value: "offen", label: "Reserviert (noch stornierbar)" },
          { value: "behalten", label: "Behalten wir" },
          { value: "storniert", label: "Storniert" },
        ] },
      ] },
      { type: "row", fields: [
        { name: "checkIn", label: "Check-in", type: "date", required: true, max: addDays(end, -1) },
        { name: "nights", label: "Anzahl Nächte", type: "number", required: true, min: 1, max: 60, step: 1 },
      ] },
      { name: "cancelBy", label: "Kostenlos stornierbar bis", type: "date", hint: "Ab 7 Tagen vorher wird die Reservierung rot markiert." },
      { name: "link", label: "Link zur Buchung (optional)", type: "text", placeholder: "https://…" },
      { name: "note", label: "Notiz", type: "textarea", rows: 2, placeholder: "Preis, Buchungsnummer, Zimmerart …" },
      { name: "apply", label: "Als Unterkunft in die Zeile darüber übernehmen", type: "checkbox",
        hint: "Nur beim Status „Behalten wir“: trägt die Unterkunft für diese Nächte als gebucht ein." },
    ],
    values: { who: PEOPLE[0], status: "offen", nights: 1, ...res, apply: false },
    onSave: (v) => {
      const { apply, ...data } = v;
      data.nights = Math.max(1, Math.round(data.nights || 1));
      if (data.link && !/^https?:\/\//i.test(data.link)) data.link = "https://" + data.link;
      if (isNew) reservations.push({ id: newId(), ...data });
      else Object.assign(reservations.find((r) => r.id === res.id), data);
      if (apply && data.status === "behalten") {
        for (let i = 0; i < data.nights; i++) {
          nights[addDays(data.checkIn, i)] = { stay: data.name, booked: true, note: [data.link, data.note].filter(Boolean).join("\n") };
        }
        store.save("nights", nights);
      }
      saveAndRender("reservations");
    },
    onDelete: isNew ? null : () => {
      reservations = reservations.filter((r) => r.id !== res.id);
      saveAndRender("reservations");
    },
  });
  // Link-Knopf im Dialog, wenn ein Link hinterlegt ist
  if (!isNew && /^https?:\/\//i.test(res.link || "")) {
    const f = document.querySelector("dialog.dialog input[name=link]")?.closest(".field");
    f?.insertAdjacentHTML("beforeend", `<a class="field__hint" href="${esc(res.link)}" target="_blank" rel="noopener noreferrer">Buchung öffnen ↗</a>`);
  }
}

export function init() {
  const grid = $("tl-grid");
  new ResizeObserver(fitDays).observe(scroller());

  grid.addEventListener("click", (e) => {
    const t = e.target.closest("button");
    if (!t) return;
    if (t.dataset.block) editBlock(blocks.find((b) => b.id === t.dataset.block));
    else if (t.dataset.addBlock) newBlock(t.dataset.addBlock, t.dataset.date);
    else if (t.dataset.act) editActivity(activities.find((a) => a.id === t.dataset.act));
    else if (t.dataset.addAct) editActivity({ date: t.dataset.addAct, title: "", time: "", note: "", booked: false }, true);
    else if (t.dataset.night) editStay(t.dataset.night);
    else if (t.dataset.res) editReservation(reservations.find((r) => r.id === t.dataset.res));
    else if (t.dataset.addRes) {
      // Vorschlag: Nächte bis zum Ende der Unterkunft, die an diesem Tag beginnt
      const g = stayAt(t.dataset.addRes);
      editReservation({ checkIn: g ? g.from : t.dataset.addRes, nights: g ? g.count : 1 }, true);
    }
  });

  // Mausrad scrollt die Timeline seitwärts (Trackpads scrollen ohnehin seitwärts)
  scroller().addEventListener("wheel", (e) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || e.shiftKey) return;
    const el = scroller();
    const max = el.scrollWidth - el.clientWidth;
    if ((e.deltaY < 0 && el.scrollLeft > 0) || (e.deltaY > 0 && el.scrollLeft < max - 1)) {
      el.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }, { passive: false });

  $("tl-prev").addEventListener("click", () => scroller().scrollBy({ left: -dayWidth() * 3, behavior: "smooth" }));
  $("tl-next").addEventListener("click", () => scroller().scrollBy({ left: dayWidth() * 3, behavior: "smooth" }));
  $("tl-today").addEventListener("click", () => {
    const { start, end } = getRange();
    const t = todayIso();
    scrollToDate(t >= start && t <= end ? t : start);
  });
  $("tl-add-top").addEventListener("click", () => newBlock("top", getRange().start));
  $("tl-add-sub").addEventListener("click", () => {
    const south = topBlocks().find((b) => /süd/i.test(b.name)) || topBlocks()[0];
    newBlock("sub", south ? south.from : getRange().start);
  });
}
