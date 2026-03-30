/**
 * Privacy Guard — popup.js
 *
 * Controls the popup UI, including the new per-site exception toggle.
 */

const DEFAULT_SETTINGS = {
  enabled: true,
  showPagePanel: true,
  excludedSites: []
};

/* DOM refs */
const enabledToggle  = document.getElementById("enabledToggle");
const panelToggle    = document.getElementById("panelToggle");
const siteToggle     = document.getElementById("siteToggle");
const siteHostname   = document.getElementById("siteHostname");
const siteToggleRow  = document.getElementById("siteToggleRow");
const statusBadge    = document.getElementById("statusBadge");
const siteLine       = document.getElementById("siteLine");
const blockingLine   = document.getElementById("blockingLine");
const signalLine     = document.getElementById("signalLine");
const apiLine        = document.getElementById("apiLine");
const signalList     = document.getElementById("signalList");
const clearButton    = document.getElementById("clearButton");

let activeTabId  = null;
let activeTabUrl = null;

document.addEventListener("DOMContentLoaded", () => {
  initializePopup().catch((err) => console.error("Failed to initialize popup.", err));
});

/* ─── Init ─────────────────────────────────────────────────────────── */

async function initializePopup() {
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  activeTabId  = activeTab?.id ?? null;
  activeTabUrl = activeTab?.url ?? null;

  const hostname = getHostname(activeTabUrl);
  siteHostname.textContent = hostname || "(non-web page)";

  // Hide per-site toggle on chrome:// / non-web pages
  if (!hostname) siteToggleRow.style.display = "none";

  /* ── Toggle handlers ─────────────────────────────────────────────── */

  enabledToggle.addEventListener("change", async () => {
    await chrome.storage.local.set({ enabled: enabledToggle.checked });
    await render();
  });

  panelToggle.addEventListener("change", async () => {
    await chrome.storage.local.set({ showPagePanel: panelToggle.checked });
    await render();
  });

  siteToggle.addEventListener("change", async () => {
    const hn = getHostname(activeTabUrl);
    if (!hn || !Number.isInteger(activeTabId)) return;

    // siteToggle "on" = protect this site → remove from excluded list
    // siteToggle "off" = do NOT protect = add to excluded list
    const msgType = siteToggle.checked
      ? "privacy-guard:remove-excluded-site"
      : "privacy-guard:add-excluded-site";

    await sendRuntimeMessage({ type: msgType, hostname: hn });
    await render();
  });

  clearButton.addEventListener("click", async () => {
    if (!Number.isInteger(activeTabId)) return;
    await sendRuntimeMessage({ type: "privacy-guard:clear-tab", tabId: activeTabId });
    await sendTabMessage(activeTabId, { type: "privacy-guard:clear-tab" });
    await render();
  });

  await render();
}

/* ─── Render ─────────────────────────────────────────────────────── */

async function render() {
  const settings = await chrome.storage.local.get(DEFAULT_SETTINGS);
  const isEnabled = settings.enabled !== false;
  const excludedSites = Array.isArray(settings.excludedSites) ? settings.excludedSites : [];
  const hostname = getHostname(activeTabUrl);
  const isSiteExcluded = hostname ? excludedSites.includes(hostname) : false;
  const isSpoofing = isEnabled && !isSiteExcluded;

  /* Toggles */
  enabledToggle.checked = isEnabled;
  panelToggle.checked   = settings.showPagePanel !== false;
  panelToggle.disabled  = !isEnabled;
  siteToggle.checked    = !isSiteExcluded;  // checked = protected
  siteToggle.disabled   = !isEnabled;

  /* Status badge */
  if (!isEnabled) {
    statusBadge.textContent = "OFF";
    statusBadge.className   = "status-badge status-off";
  } else if (isSiteExcluded) {
    statusBadge.textContent = "EXCLUDED";
    statusBadge.className   = "status-badge status-excluded";
  } else {
    statusBadge.textContent = "SPOOFING";
    statusBadge.className   = "status-badge status-on";
  }

  if (!Number.isInteger(activeTabId)) {
    siteLine.textContent    = "No active tab found.";
    blockingLine.textContent = "";
    signalLine.textContent  = "";
    apiLine.textContent     = "";
    signalList.innerHTML    = "";
    clearButton.disabled    = true;
    return;
  }

  const [tab, extensionState, tabState] = await Promise.all([
    getTab(activeTabId),
    sendRuntimeMessage({ type: "privacy-guard:get-extension-state", tabId: activeTabId }),
    sendTabMessage(activeTabId, { type: "privacy-guard:get-state" })
  ]);

  const trackerRuleCount  = extensionState?.trackerRuleCount ?? 0;
  const runtimeTabState   = extensionState?.tabState || {};
  const currentTabState   = tabState || runtimeTabState;
  const hn = getHostname(tab?.url);

  siteLine.textContent = hn ? `Site: ${hn}` : "This tab does not expose a standard web URL.";

  blockingLine.textContent = isEnabled
    ? `Tracker blocking active for ${trackerRuleCount} hosts. Blocked this session: ${runtimeTabState.blockedRequests || 0}.`
    : "Protection is off. Tracker blocking disabled.";

  if (!isEnabled) {
    signalLine.textContent = "Monitoring paused — extension is turned off.";
  } else if (isSiteExcluded) {
    signalLine.textContent = `Spoofing DISABLED for ${hn}. Detected ${currentTabState.signalCount || 0} activity hooks.`;
  } else {
    signalLine.textContent = `Spoofing ACTIVE. Detected ${currentTabState.signalCount || 0} spoofed activity hooks.`;
  }

  const apiEntries = Object.entries(currentTabState.apiReads || {});
  apiLine.textContent = apiEntries.length > 0
    ? `Focus API checks: ${apiEntries.map(([n, c]) => `${n} x${c}`).join(" | ")}`
    : "No focus-state API reads detected yet.";

  signalList.innerHTML = "";
  const signals = currentTabState.signals || [];
  if (signals.length === 0) {
    const li = document.createElement("li");
    li.textContent = "No tracked listeners detected on this tab yet.";
    signalList.appendChild(li);
  } else {
    signals.forEach(({ name, count }) => {
      const li = document.createElement("li");
      li.textContent = `${name} ×${count}`;
      signalList.appendChild(li);
    });
  }

  clearButton.disabled = !isEnabled;
}

/* ─── Helpers ─────────────────────────────────────────────────────── */

function sendRuntimeMessage(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) { resolve(null); return; }
      resolve(response);
    });
  });
}

function getTab(tabId) {
  return new Promise((resolve) => {
    chrome.tabs.get(tabId, (tab) => {
      if (chrome.runtime.lastError) { resolve(null); return; }
      resolve(tab);
    });
  });
}

function sendTabMessage(tabId, message) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(tabId, message, (response) => {
      if (chrome.runtime.lastError) { resolve(null); return; }
      resolve(response);
    });
  });
}

function getHostname(url) {
  if (!url) return "";
  try { return new URL(url).hostname; } catch (_) { return ""; }
}
