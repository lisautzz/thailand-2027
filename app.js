// =========================================================
// EINSTIEGSPUNKT der Seite
// Lädt alle Module und schaltet zwischen den Seiten um.
// Die eigentliche Logik steckt im Ordner js/:
//   config.js          – Reisedaten, Personen, Farben (HIER ANPASSEN)
//   supabase-config.js – Zugangsdaten für die Datenbank
//   store.js           – Speichern (Supabase oder lokal) + Login
//   start.js           – Countdown + Karten-Animation
//   route.js           – Reiseroute (Timeline)
//   places.js          – Karte für die Südreise
//   todos.js           – To-do-Liste
//   expenses.js        – Ausgaben
//   budget.js          – Budget-Planung
//   routemap.js        – Reiseroute auf der Karte
//   stays.js           – Unterkünfte vergleichen (Reservierungen + Bewertung)
// =========================================================
import { $ } from "./js/utils.js";
import { store } from "./js/store.js";
import { toast, openForm } from "./js/ui.js";
import * as start from "./js/start.js";
import * as route from "./js/route.js";
import * as places from "./js/places.js";
import * as todos from "./js/todos.js";
import * as expenses from "./js/expenses.js";
import * as notify from "./js/notify.js";
import * as budget from "./js/budget.js";
import * as routemap from "./js/routemap.js";
import * as stays from "./js/stays.js";

const VIEWS = {
  start: { onShow: start.startAnimation, onHide: start.stopAnimation, public: true },
  route: { onShow: showRoute },
  karte: { onShow: places.show },
  todo: { onShow: todos.render },
  ausgaben: { onShow: expenses.render },
  budget: { onShow: budget.render },
  unterkuenfte: { onShow: stays.render },
};

// Welche gespeicherte Liste gehört zu welcher Seite?
const MODULE_FOR_KEY = {
  blocks: { mod: route, view: "route" },
  activities: { mod: route, view: "route" },
  nights: { mod: route, view: "route" },
  reservations: { mod: stays, view: "unterkuenfte" },
  todos: { mod: todos, view: "todo" },
  expenses: { mod: expenses, view: "ausgaben" },
  budget: { mod: budget, view: "budget" },
  budgets: { mod: budget, view: "budget" },
  routemap: { mod: routemap, view: "route" },
  places: { mod: places, view: "karte" },
};

let current = null;

// ---------- Seite "Route": Reiter Kalender / Reiseroute ----------
let routeTab = (() => {
  try { return localStorage.getItem("thai27:route-tab") || "kalender"; } catch { return "kalender"; }
})();

function showRoute() {
  document.querySelectorAll("[data-route-tab]").forEach((b) => b.classList.toggle("is-active", b.dataset.routeTab === routeTab));
  document.querySelectorAll("#view-route [data-for-tab]").forEach((el) => (el.hidden = el.dataset.forTab !== routeTab));
  if (routeTab === "karte") routemap.show();
  else {
    route.load(); // Unterkünfte/Reservierungen können sich auf anderen Seiten geändert haben
    route.render();
  }
}

document.addEventListener("click", (e) => {
  const tab = e.target.closest("[data-route-tab]")?.dataset.routeTab;
  if (!tab) return;
  routeTab = tab;
  try { localStorage.setItem("thai27:route-tab", tab); } catch { /* egal */ }
  showRoute();
});

function showView() {
  const wanted = location.hash.slice(1);
  let view = wanted in VIEWS ? wanted : "start";

  // Ohne Login nur die Startseite zeigen
  const locked = store.mode === "login" && !VIEWS[view].public;

  if (current && current !== view) VIEWS[current].onHide?.();
  for (const v of Object.keys(VIEWS)) $("view-" + v).hidden = locked || v !== view;
  $("view-login").hidden = !locked;
  $("topnav").hidden = view === "start";
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("is-active", a.dataset.nav === view));

  current = view;
  if (!locked) {
    VIEWS[view].onShow?.();
    notify.markSeen(view); // Seite angeschaut → Hinweis für diese Seite verschwindet
  }
  notify.render();
  window.scrollTo(0, 0);
}

// ---------- Login-Ansicht ----------
function initLogin() {
  if (store.loginError) $("login-msg").textContent = store.loginError;

  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("login-form").querySelector("button");
    btn.disabled = true;
    $("login-msg").textContent = "Einen Moment …";
    const error = await store.signIn($("login-email").value.trim(), $("login-password").value);
    btn.disabled = false;
    if (!error) {
      location.reload(); // neu starten, jetzt mit Daten aus Supabase
      return;
    }
    $("login-msg").textContent = /invalid login credentials/i.test(error.message)
      ? "E-Mail oder Passwort stimmt nicht."
      : "Anmelden hat nicht geklappt: " + error.message;
  });
}

// ---------- Status in der Navigation ----------
function initStatus() {
  const status = $("sync-status");
  if (store.mode === "cloud") {
    status.textContent = "● Synchron";
    status.title = "Eingeloggt als " + store.userEmail + " – Änderungen werden für euch beide gespeichert.";
    status.className = "sync sync--cloud";
    $("logout").hidden = false;
    $("logout").addEventListener("click", () => store.signOut());
    $("change-password").hidden = false;
    $("change-password").addEventListener("click", () =>
      openForm({
        title: "Passwort ändern",
        fields: [{ name: "password", label: "Neues Passwort (mind. 8 Zeichen)", type: "password", required: true }],
        onSave: async ({ password }) => {
          if (password.length < 8) return toast("Das Passwort braucht mindestens 8 Zeichen.");
          const error = await store.changePassword(password);
          toast(error ? "Ändern hat nicht geklappt: " + error.message : "Passwort geändert.");
        },
      }));
  } else if (store.mode === "local") {
    status.textContent = "● Nur lokal";
    status.title = "Supabase ist noch nicht eingerichtet – Daten liegen nur in diesem Browser.";
    status.className = "sync sync--local";
  } else {
    status.textContent = "";
  }
}

// ---------- Start ----------
async function boot() {
  // Startseite sofort anzeigen (braucht keine Daten)
  start.initCountdown();
  start.buildMap();
  if (!location.hash || location.hash === "#start") start.startAnimation();

  await store.init();

  for (const mod of [route, places, todos, expenses, budget, routemap, stays]) {
    mod.load();
    mod.init();
  }
  initLogin();
  initStatus();
  notify.init();

  // Änderungen vom anderen Gerät: Daten neu laden, offene Seite neu zeichnen
  store.onRemoteChange((key) => {
    if (key === notify.seenKey) notify.reloadSeen(); // auf anderem Gerät angeschaut
    const target = MODULE_FOR_KEY[key];
    if (target) {
      target.mod.load();
      if (current === target.view) {
        VIEWS[current].onShow?.();
        notify.markSeen(current); // man sieht die Änderung ja gerade live
      }
    }
    notify.render();
  });
  store.onError(toast);

  window.addEventListener("hashchange", showView);
  document.addEventListener("visibilitychange", () => {
    if (current !== "start") return;
    if (document.hidden) start.stopAnimation();
    else start.startAnimation();
  });

  showView();
}

boot();
