/**
 * Privacy Guard — content.js
 *
 * Runs at document_start in EVERY frame (main + iframes).
 *
 * Responsibilities:
 *  1. Inject page-hook.js into the main frame's page-world.
 *  2. Determine whether spoofing should be active for this hostname:
 *       active = (extension enabled) AND (this hostname NOT in excludedSites)
 *  3. Reflect the active state as:
 *       document.documentElement.dataset.privacyGuardActive = "true" | "false"
 *     page-hook.js reads this flag live, so toggling it takes effect immediately.
 *  4. Listen for messages from the page-hook and relay state to background.
 *  5. Render an optional on-page info panel.
 */

const MESSAGE_SOURCE = "__privacy_guard__";

const DEFAULT_SETTINGS = {
  enabled: true,
  showPagePanel: true,
  excludedSites: []
};

const MAX_RECENT_ITEMS = 8;

/* ─── Extension state ───────────────────────────────────────────────── */

const state = {
  enabled: true,
  showPagePanel: true,
  excludedSites: [],
  panelDismissed: false,
  signals: new Map(),
  apiReads: {},
  recent: [],
  reportTimer: null
};

let panelRoot = null;
let panelElements = null;

/* ─── Hostname of the current page ──────────────────────────────────── */
const currentHostname = (() => {
  try { return new URL(location.href).hostname; } catch (_) { return ""; }
})();

/* ─── Bootstrap ─────────────────────────────────────────────────────── */

// Only inject the hook script into the main (top-level) frame.
if (window.top === window) {
  injectPageHook();
}

// Start with spoofing ON by default (settings load asynchronously below).
applySpoofingFlag(true);

window.addEventListener("message", handlePageMessage, false);
loadSettings();

/* ─── Message listener (from background / popup) ────────────────────── */

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return undefined;

  if (message.type === "privacy-guard:get-state") {
    sendResponse(serializeState());
    return false;
  }

  if (message.type === "privacy-guard:clear-tab") {
    clearState();
    renderPanel();
    reportState();
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "privacy-guard:settings-updated") {
    applySettings(message.settings || DEFAULT_SETTINGS);
    sendResponse({ ok: true });
    return false;
  }

  return undefined;
});

/* ─── Core functions ─────────────────────────────────────────────────── */

function injectPageHook() {
  if (document.documentElement?.dataset.privacyGuardInjected === "true") return;
  document.documentElement.dataset.privacyGuardInjected = "true";

  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("page-hook.js");
  script.async = false;
  script.onload = () => script.remove();
  (document.documentElement || document.head).appendChild(script);
}

/**
 * Set the live flag that page-hook.js reads to decide whether to spoof.
 * isSpoofActive = extension is ON AND current hostname is not excluded.
 */
function applySpoofingFlag(active) {
  try {
    document.documentElement.dataset.privacyGuardActive = active ? "true" : "false";
  } catch (_) {}
}

function computeSpoofingActive(settings) {
  if (!settings.enabled) return false;
  const excluded = Array.isArray(settings.excludedSites) ? settings.excludedSites : [];
  return !excluded.includes(currentHostname);
}

function loadSettings() {
  chrome.storage.local.get(DEFAULT_SETTINGS, (settings) => {
    if (chrome.runtime.lastError) {
      applySettings(DEFAULT_SETTINGS);
      return;
    }
    applySettings(settings);
  });
}

function applySettings(nextSettings) {
  const merged = {
    enabled: nextSettings.enabled !== false,
    showPagePanel: nextSettings.showPagePanel !== false,
    excludedSites: Array.isArray(nextSettings.excludedSites) ? nextSettings.excludedSites : []
  };

  const previousEnabled = state.enabled;
  const previousShowPagePanel = state.showPagePanel;

  state.enabled = merged.enabled;
  state.showPagePanel = merged.showPagePanel;
  state.excludedSites = merged.excludedSites;

  // Update the live spoofing flag for page-hook.js
  applySpoofingFlag(computeSpoofingActive(merged));

  if (!state.enabled) {
    state.panelDismissed = false;
    clearState();
    renderPanel();
    reportState();
    return;
  }

  if (!previousEnabled && state.enabled) {
    state.panelDismissed = false;
    clearState();
  }

  if (!previousShowPagePanel && state.showPagePanel) {
    state.panelDismissed = false;
  }

  if (!state.showPagePanel) {
    hidePanel();
    return;
  }

  ensurePanel();
  renderPanel();
}

/* ─── Page-message handling (from page-hook.js) ──────────────────────── */

function handlePageMessage(event) {
  if (event.source !== window) return;

  const payload = event.data;
  if (!payload || payload.source !== MESSAGE_SOURCE || !state.enabled) return;

  if (payload.type === "listener-added" || payload.type === "handler-set") {
    const key = payload.eventName;
    state.signals.set(key, (state.signals.get(key) || 0) + 1);
    pushRecent(`${key} on ${payload.target}`);
    renderPanel();
    scheduleReport();
    return;
  }

  if (payload.type === "api-read") {
    const key = payload.apiName;
    state.apiReads[key] = (state.apiReads[key] || 0) + 1;
    pushRecent(`${key} checked`);
    renderPanel();
    scheduleReport();
  }
}

/* ─── State helpers ──────────────────────────────────────────────────── */

function pushRecent(message) {
  state.recent.unshift({ message, timestamp: Date.now() });
  if (state.recent.length > MAX_RECENT_ITEMS) state.recent.length = MAX_RECENT_ITEMS;
}

function totalSignalCount() {
  return Array.from(state.signals.values()).reduce((a, b) => a + b, 0);
}

function totalApiReadCount() {
  return Object.values(state.apiReads).reduce((a, b) => a + b, 0);
}

function serializeState() {
  return {
    signalCount: totalSignalCount(),
    signals: Array.from(state.signals.entries())
      .sort((l, r) => r[1] - l[1] || l[0].localeCompare(r[0]))
      .map(([name, count]) => ({ name, count })),
    apiReads: { ...state.apiReads },
    recent: state.recent.map((e) => ({ message: e.message, timestamp: e.timestamp }))
  };
}

function scheduleReport() {
  if (state.reportTimer) clearTimeout(state.reportTimer);
  state.reportTimer = window.setTimeout(() => {
    state.reportTimer = null;
    reportState();
  }, 150);
}

function reportState() {
  chrome.runtime.sendMessage(
    { type: "privacy-guard:tab-state", payload: serializeState() },
    () => { void chrome.runtime.lastError; }
  );
}

function clearState() {
  if (state.reportTimer) { clearTimeout(state.reportTimer); state.reportTimer = null; }
  state.signals.clear();
  state.apiReads = {};
  state.recent = [];
}

/* ─── On-page panel ──────────────────────────────────────────────────── */

function ensurePanel() {
  if (panelRoot || !state.showPagePanel || window.top !== window) return;

  panelRoot = document.createElement("div");
  panelRoot.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;display:none";

  const shadowRoot = panelRoot.attachShadow({ mode: "open" });
  shadowRoot.innerHTML = `
    <style>
      :host { all: initial; }
      .panel {
        width: 320px; border-radius: 14px;
        background: rgba(10,18,24,0.96); color: #f8fafc;
        border: 1px solid rgba(148,163,184,0.28);
        box-shadow: 0 12px 30px rgba(15,23,42,0.35);
        font-family: "Segoe UI", Tahoma, sans-serif;
        padding: 14px; line-height: 1.35;
      }
      .header { display:flex; align-items:center; justify-content:space-between; margin-bottom:10px; }
      .title  { font-size:14px; font-weight:700; margin:0; }
      .badge  { font-size:10px; background:#0f766e; color:#ccfbf1; border-radius:4px; padding:2px 6px; margin-left:6px; }
      .dismiss { border:0; background:transparent; color:#cbd5e1; cursor:pointer; font-size:18px; line-height:1; }
      .summary, .meta { margin:0 0 10px; font-size:12px; color:#dbeafe; }
      .chips  { display:flex; flex-wrap:wrap; gap:8px; margin:0 0 10px; padding:0; list-style:none; }
      .chip   { background:rgba(15,118,110,0.28); color:#ccfbf1; border:1px solid rgba(45,212,191,0.35); border-radius:999px; padding:4px 8px; font-size:11px; }
      .recent { margin:0; padding-left:16px; color:#cbd5e1; font-size:11px; }
      .recent li+li { margin-top:4px; }
    </style>
    <section class="panel">
      <div class="header">
        <h1 class="title">Privacy Guard <span class="badge">ACTIVE</span></h1>
        <button class="dismiss" type="button" aria-label="Close panel">&times;</button>
      </div>
      <p class="summary"></p>
      <ul class="chips"></ul>
      <p class="meta"></p>
      <ol class="recent"></ol>
    </section>
  `;

  panelElements = {
    summary: shadowRoot.querySelector(".summary"),
    chips: shadowRoot.querySelector(".chips"),
    meta: shadowRoot.querySelector(".meta"),
    recent: shadowRoot.querySelector(".recent"),
    badge: shadowRoot.querySelector(".badge"),
    dismiss: shadowRoot.querySelector(".dismiss")
  };

  panelElements.dismiss.addEventListener("click", () => {
    state.panelDismissed = true;
    hidePanel();
  });

  (document.documentElement || document.body).appendChild(panelRoot);
}

function hidePanel() {
  if (panelRoot) panelRoot.style.display = "none";
}

function renderPanel() {
  if (!state.enabled || !state.showPagePanel || state.panelDismissed) { hidePanel(); return; }
  if (totalSignalCount() === 0 && totalApiReadCount() === 0) { hidePanel(); return; }

  ensurePanel();
  if (!panelRoot || !panelElements) return;

  const isSpoofing = computeSpoofingActive(state);

  const signals = Array.from(state.signals.entries())
    .sort((l, r) => r[1] - l[1] || l[0].localeCompare(r[0]));
  const apiReadText = Object.entries(state.apiReads)
    .map(([name, count]) => `${name}: ${count}`).join(" | ");

  panelElements.badge.textContent = isSpoofing ? "SPOOFING" : "MONITORING";
  panelElements.badge.style.background = isSpoofing ? "#0f766e" : "#b45309";
  panelElements.summary.textContent = `This page registered ${totalSignalCount()} activity listeners.`;
  panelElements.meta.textContent = apiReadText
    ? `Activity checks: ${apiReadText}`
    : "No focus-state API calls detected yet.";
  panelElements.chips.innerHTML = signals
    .map(([name, count]) => `<li class="chip">${name} x${count}</li>`).join("");
  panelElements.recent.innerHTML = state.recent
    .map((e) => `<li>${escapeHtml(e.message)}</li>`).join("");
  panelRoot.style.display = "block";
}

function escapeHtml(v) {
  return v.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
