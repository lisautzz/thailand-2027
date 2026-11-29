// =========================================================
// BUDGET: Kostenplanung nach Kategorien in Tabellenform
// Mehrere Budgets (z. B. "Backpacking", "Luxus") zum Vergleichen.
// Alle Beträge gelten für beide zusammen; pro Person = Betrag / 2.
//
// budgets: {
//   plans: [{ id, name }],
//   items: [{ id, planId, category, title, amount, nights? }]  (nights nur bei Unterkünften)
// }
// (Die erste Version speicherte nur eine Liste unter "budget" –
//  die wird beim ersten Laden als Budget "Standard" übernommen.)
// =========================================================
import { store, newId } from "./store.js";
import { $, esc, euro } from "./utils.js";
import { openForm } from "./ui.js";

export const BUDGET_CATEGORIES = ["Flüge", "Unterkünfte", "Transport", "Aktivitäten", "Essen", "Sonstiges"];
const STAY = "Unterkünfte";

let data = { plans: [], items: [] };
let activeId = null; // welches Budget gerade angezeigt wird (nur auf diesem Gerät)

export function load() {
  data = store.load("budgets", null);
  if (!data) {
    // Übernahme aus Version 1 bzw. erstes leeres Budget
    const first = { id: newId(), name: "Standard" };
    const old = store.load("budget", []);
    data = { plans: [first], items: old.map((e) => ({ ...e, planId: first.id })) };
    store.save("budgets", data);
  }
  if (!data.plans.length) data.plans.push({ id: newId(), name: "Standard" });
  if (!data.plans.some((p) => p.id === activeId)) {
    const remembered = localStorage.getItem("thai27:budget-active");
    activeId = data.plans.some((p) => p.id === remembered) ? remembered : data.plans[0].id;
  }
}

function save() {
  store.save("budgets", data);
  render();
}

function setActive(id) {
  activeId = id;
  try { localStorage.setItem("thai27:budget-active", id); } catch { /* egal */ }
  render();
}

const sum = (list) => list.reduce((s, e) => s + (e.amount || 0), 0);
const known = (c) => (BUDGET_CATEGORIES.includes(c) ? c : "Sonstiges");
const itemsOf = (planId) => data.items.filter((e) => e.planId === planId);
const plan = () => data.plans.find((p) => p.id === activeId);

export function render() {
  if (!plan()) load();

  // ----- Reiter: ein Knopf pro Budget -----
  $("budget-plans").innerHTML =
    data.plans.map((p) => `<button class="seg${p.id === activeId ? " is-active" : ""}" data-plan="${p.id}">${esc(p.name)}</button>`).join("") +
    `<button class="seg seg--add" data-new-plan>+ Budget</button>`;

  // ----- Tabellen des aktiven Budgets -----
  const items = itemsOf(activeId);
  $("budget-tables").innerHTML = BUDGET_CATEGORIES.map((cat) => {
    const list = items.filter((e) => known(e.category) === cat);
    const total = sum(list);
    // Unterkünfte bekommen zusätzlich Nächte und Preis pro Nacht
    const stay = cat === STAY;
    const perNight = (e) => (e.nights > 0 ? euro((e.amount || 0) / e.nights) : "–");
    const nightsTxt = (n) => `${n} ${n === 1 ? "Nacht" : "Nächte"}`;

    const rows = list.length
      ? list.map((e) => `
        <tr>
          <td><button class="bt__edit" data-edit="${e.id}">${esc(e.title)}</button>
            ${stay && e.nights > 0 ? `<span class="bt__sub">${nightsTxt(e.nights)}<span class="bt__sub-pn"> · ${perNight(e)} / Nacht</span></span>` : ""}</td>
          ${stay ? `<td class="bt__num bt__pn">${perNight(e)}</td>` : ""}
          <td class="bt__num">${euro(e.amount)}</td>
          <td class="bt__num bt__pp">${euro((e.amount || 0) / 2)}</td>
        </tr>`).join("")
      : `<tr><td colspan="${stay ? 4 : 3}" class="bt__empty">Noch keine Einträge</td></tr>`;

    // Durchschnitt pro Nacht: nur Einträge mit Nächte-Angabe zählen
    let avgRow = "";
    if (stay) {
      const withNights = list.filter((e) => e.nights > 0);
      const n = withNights.reduce((s, e) => s + e.nights, 0);
      const avg = n ? sum(withNights) / n : 0;
      avgRow = `<tr class="bt__avg"><td>Ø pro Nacht${n ? ` <span class="bt__sub-inline">(${nightsTxt(n)})</span>` : ""}</td>
        <td class="bt__num bt__pn"></td>
        <td class="bt__num">${n ? euro(avg) : "–"}</td><td class="bt__num bt__pp">${n ? euro(avg / 2) : "–"}</td></tr>`;
    }

    return `<section class="bt">
      <div class="bt__head">
        <h3 class="bt__title">${esc(cat)}</h3>
        <button class="btn btn--small btn--ghost-dark" data-add="${esc(cat)}">+ Eintrag</button>
      </div>
      <table class="bt__table${stay ? " bt__table--stay" : ""}">
        <thead><tr><th>Beschreibung</th>${stay ? '<th class="bt__num bt__pn">Pro Nacht</th>' : ""}<th class="bt__num">Betrag gesamt</th><th class="bt__num">Pro Person</th></tr></thead>
        <tbody>${rows}</tbody>
        <tfoot><tr><td>Summe ${esc(cat)}</td>${stay ? '<td class="bt__pn"></td>' : ""}<td class="bt__num">${euro(total)}</td><td class="bt__num bt__pp">${euro(total / 2)}</td></tr>${avgRow}</tfoot>
      </table>
    </section>`;
  }).join("");

  const total = sum(items);
  $("budget-total").innerHTML = `
    <div><span class="budget-total__label">Gesamte Reise · ${esc(plan().name)}</span><span class="budget-total__all">${euro(total)} für beide</span></div>
    <div class="budget-total__pp"><span class="budget-total__label">Pro Person</span><strong>${euro(total / 2)}</strong></div>`;

  // ----- Vergleich aller Budgets (pro Person) -----
  const wrap = $("budget-compare");
  wrap.hidden = data.plans.length < 2;
  if (data.plans.length < 2) return;
  const totals = data.plans.map((p) => sum(itemsOf(p.id)));
  const min = Math.min(...totals), max = Math.max(...totals);
  const head = data.plans.map((p) =>
    `<th class="bt__num${p.id === activeId ? " is-active" : ""}"><button class="bt__edit" data-plan="${p.id}">${esc(p.name)}</button></th>`).join("");
  const rows = BUDGET_CATEGORIES.map((cat) => `<tr><td>${esc(cat)}</td>${data.plans.map((p) =>
    `<td class="bt__num${p.id === activeId ? " is-active" : ""}">${euro(sum(itemsOf(p.id).filter((e) => known(e.category) === cat)) / 2)}</td>`).join("")}</tr>`).join("");
  const foot = data.plans.map((p, i) => {
    const diff = totals[i] - min;
    const tag = data.plans.length > 1 && max > min && totals[i] === min ? '<span class="cmp__tag">günstigstes</span>'
      : diff > 0 ? `<span class="cmp__diff">+${euro(diff / 2)}</span>` : "";
    return `<td class="bt__num${p.id === activeId ? " is-active" : ""}">${euro(totals[i] / 2)}${tag}</td>`;
  }).join("");

  $("budget-compare-table").innerHTML = `
    <thead><tr><th>Pro Person</th>${head}</tr></thead>
    <tbody>${rows}</tbody>
    <tfoot><tr><td>Gesamt</td>${foot}</tr></tfoot>`;
}

// ----- Einträge -----
function editItem(item, isNew = false) {
  openForm({
    title: isNew ? `Neuer Eintrag: ${item.category}` : "Eintrag bearbeiten",
    fields: [
      { name: "title", label: "Beschreibung", type: "text", required: true, placeholder: "z. B. Hotel Bangkok, 3 Nächte" },
      { type: "row", fields: [
        { name: "amount", label: "Betrag gesamt in € (für beide)", type: "number", required: true, min: 0, step: "0.01" },
        { name: "category", label: "Kategorie", type: "select", options: BUDGET_CATEGORIES },
      ] },
      { name: "nights", label: "Anzahl Nächte (der Betrag gilt für alle Nächte zusammen)", type: "number", min: 1, step: 1 },
      { name: "planId", label: "Budget", type: "select", options: data.plans.map((p) => ({ value: p.id, label: p.name })) },
    ],
    values: item,
    onSave: (v) => {
      v.nights = v.category === STAY && v.nights > 0 ? Math.round(v.nights) : null;
      if (isNew) data.items.push({ id: newId(), ...v });
      else Object.assign(data.items.find((e) => e.id === item.id) || {}, v);
      save();
    },
    onDelete: isNew ? null : () => {
      data.items = data.items.filter((e) => e.id !== item.id);
      save();
    },
  });
  // Feld "Nächte" nur bei Unterkünften zeigen
  const form = document.querySelector("dialog.dialog form");
  const field = form?.elements.nights?.closest(".field");
  const toggle = () => { if (field) field.hidden = form.elements.category.value !== STAY; };
  form?.elements.category.addEventListener("change", toggle);
  toggle();
}

// ----- Budgets -----
function newPlan() {
  openForm({
    title: "Neues Budget",
    fields: [
      { name: "name", label: "Name", type: "text", required: true, placeholder: "z. B. Backpacking, Luxus, Mittelweg" },
      { name: "copyFrom", label: "Einträge übernehmen von", type: "select",
        options: [{ value: "", label: "– leer beginnen –" }, ...data.plans.map((p) => ({ value: p.id, label: p.name }))],
        hint: "Praktisch zum Vergleichen: kopieren und dann nur einzelne Beträge ändern." },
    ],
    values: { copyFrom: "" },
    onSave: (v) => {
      const p = { id: newId(), name: v.name };
      data.plans.push(p);
      if (v.copyFrom) data.items.push(...itemsOf(v.copyFrom).map((e) => ({ ...e, id: newId(), planId: p.id })));
      activeId = p.id;
      save();
      setActive(p.id);
    },
  });
}

function editPlan() {
  const p = plan();
  openForm({
    title: "Budget bearbeiten",
    fields: [{ name: "name", label: "Name", type: "text", required: true }],
    values: p,
    onSave: (v) => {
      p.name = v.name;
      save();
    },
    onDelete: data.plans.length > 1 ? () => {
      data.plans = data.plans.filter((x) => x.id !== p.id);
      data.items = data.items.filter((e) => e.planId !== p.id);
      activeId = data.plans[0].id;
      save();
    } : null,
  });
}

export function init() {
  $("view-budget").addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const d = btn.dataset;
    if (d.plan) setActive(d.plan);
    else if ("newPlan" in d) newPlan();
    else if ("editPlan" in d) editPlan();
    else if (d.add) editItem({ title: "", amount: null, category: d.add, planId: activeId }, true);
    else if (d.edit) editItem(data.items.find((x) => x.id === d.edit));
  });
}
