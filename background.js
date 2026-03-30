/**
 * Privacy Guard — background.js (service worker)
 *
 * Handles:
 *  - Tracker-request blocking via declarativeNetRequest
 *  - Persisting settings (enabled, showPagePanel, excludedSites)
 *  - Broadcasting settings changes to all content scripts
 *  - Maintaining per-tab signal stats for the popup badge
 */

const DEFAULT_SETTINGS = {
  enabled: true,
  showPagePanel: true,
  excludedSites: []          // array of hostname strings, e.g. ["example.com"]
};

const TRACKER_DOMAINS = [
  "google-analytics.com",
  "www.google-analytics.com",
  "googletagmanager.com",
  "www.googletagmanager.com",
  "googleads.g.doubleclick.net",
  "stats.g.doubleclick.net",
  "connect.facebook.net",
  "www.facebook.com",
  "bat.bing.com",
  "snap.licdn.com",
  "px.ads.linkedin.com",
  "analytics.tiktok.com",
  "www.clarity.ms",
  "c.clarity.ms",
  "static.hotjar.com",
  "script.hotjar.com",
  "vars.hotjar.com",
  "api.segment.io",
  "cdn.segment.com",
  "api.mixpanel.com",
  "cdn.mxpnl.com",
  "plausible.io",
  "browser-intake-datadoghq.com",
  "api.amplitude.com",
  "cdn.amplitude.com",
  "edge.fullstory.com",
  "rs.fullstory.com"
];

const BLOCKED_RESOURCE_TYPES = [
  "script", "image", "stylesheet", "xmlhttprequest",
  "ping", "font", "media", "object", "other", "sub_frame", "websocket"
];

const tabStats = new Map();

/* ─── Helpers ─────────────────────────────────────────────────────────── */

async function getOpenTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs.filter((tab) => Number.isInteger(tab.id));
}

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return {
    enabled: stored.enabled !== false,
    showPagePanel: stored.showPagePanel !== false,
    excludedSites: Array.isArray(stored.excludedSites) ? stored.excludedSites : []
  };
}

function getTabStat(tabId) {
  return tabStats.get(tabId) || {
    signalCount: 0,
    signals: [],
    apiReads: {},
    recent: [],
    blockedRequests: 0,
    lastUpdated: 0
  };
}

/* ─── Tracker blocking rules ─────────────────────────────────────────── */

function createTrackerRules() {
  return TRACKER_DOMAINS.map((domain, index) => ({
    id: index + 1,
    priority: 1,
    action: { type: "block" },
    condition: {
      urlFilter: `||${domain}^`,
      resourceTypes: BLOCKED_RESOURCE_TYPES
    }
  }));
}

async function syncDynamicRules(enabled) {
  const existingRules = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existingRules.map((rule) => rule.id);
  const addRules = enabled ? createTrackerRules() : [];
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

/* ─── Badge ───────────────────────────────────────────────────────────── */

async function refreshBadge(tabId) {
  const settings = await getSettings();

  if (!settings.enabled) {
    await chrome.action.setBadgeBackgroundColor({ color: "#6b7280" });
    await chrome.action.setBadgeText({ text: "OFF" });
    return;
  }

  const tabState = getTabStat(tabId);
  const badgeText = tabState.signalCount > 0 ? String(Math.min(tabState.signalCount, 99)) : "";

  await chrome.action.setBadgeBackgroundColor({ tabId, color: "#0f766e" });
  await chrome.action.setBadgeText({ tabId, text: badgeText });
}

async function clearTabSpecificBadges() {
  const tabs = await getOpenTabs();
  await Promise.all(tabs.map((tab) =>
    chrome.action.setBadgeText({ tabId: tab.id, text: "" })
  ));
}

/* ─── Settings broadcast ─────────────────────────────────────────────── */

async function broadcastSettings() {
  const settings = await getSettings();
  const tabs = await getOpenTabs();
  await Promise.all(tabs.map((tab) =>
    chrome.tabs
      .sendMessage(tab.id, { type: "privacy-guard:settings-updated", settings })
      .catch(() => undefined)
  ));
}

/* ─── Enable / disable ───────────────────────────────────────────────── */

async function applyEnabledState(enabled) {
  await syncDynamicRules(enabled);

  if (!enabled) {
    tabStats.clear();
    await clearTabSpecificBadges();
    await chrome.action.setBadgeBackgroundColor({ color: "#6b7280" });
    await chrome.action.setBadgeText({ text: "OFF" });
  } else {
    await chrome.action.setBadgeText({ text: "" });
    const tabs = await getOpenTabs();
    await Promise.all(tabs.map((tab) => refreshBadge(tab.id)));
  }

  await broadcastSettings();
}

/* ─── Initialization ─────────────────────────────────────────────────── */

async function initializeExtension() {
  const settings = await getSettings();
  await syncDynamicRules(settings.enabled);

  if (!settings.enabled) {
    await clearTabSpecificBadges();
    await chrome.action.setBadgeBackgroundColor({ color: "#6b7280" });
    await chrome.action.setBadgeText({ text: "OFF" });
    return;
  }

  await chrome.action.setBadgeText({ text: "" });
}

/* ─── Lifecycle hooks ────────────────────────────────────────────────── */

chrome.runtime.onInstalled.addListener(() => {
  initializeExtension().catch((err) =>
    console.error("Privacy Guard initialization failed during install.", err)
  );
});

chrome.runtime.onStartup.addListener(() => {
  initializeExtension().catch((err) =>
    console.error("Privacy Guard initialization failed at startup.", err)
  );
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabStats.delete(tabId);
});

/* ─── Storage change listener ────────────────────────────────────────── */

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;

  if (Object.prototype.hasOwnProperty.call(changes, "enabled")) {
    applyEnabledState(Boolean(changes.enabled.newValue)).catch((err) =>
      console.error("Failed to apply enabled state.", err)
    );
    return;
  }

  // Any other setting change (showPagePanel, excludedSites) → re-broadcast
  broadcastSettings().catch((err) =>
    console.error("Failed to broadcast updated settings.", err)
  );
});

/* ─── declarativeNetRequest debug listener ───────────────────────────── */

if (chrome.declarativeNetRequest.onRuleMatchedDebug) {
  chrome.declarativeNetRequest.onRuleMatchedDebug.addListener((info) => {
    const tabId = info.request?.tabId;
    if (!Number.isInteger(tabId) || tabId < 0) return;

    const current = getTabStat(tabId);
    tabStats.set(tabId, {
      ...current,
      blockedRequests: current.blockedRequests + 1,
      lastUpdated: Date.now()
    });
  });
}

/* ─── Message router ─────────────────────────────────────────────────── */

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return undefined;

  /* Tab state update from content script */
  if (message.type === "privacy-guard:tab-state") {
    const tabId = sender.tab?.id;
    if (!Number.isInteger(tabId)) { sendResponse({ ok: false }); return false; }

    const previous = getTabStat(tabId);
    tabStats.set(tabId, {
      ...previous,
      ...message.payload,
      blockedRequests: previous.blockedRequests,
      lastUpdated: Date.now()
    });

    refreshBadge(tabId).catch((err) =>
      console.error("Failed to refresh badge.", err)
    );
    sendResponse({ ok: true });
    return false;
  }

  /* Popup requests settings */
  if (message.type === "privacy-guard:get-settings") {
    getSettings()
      .then((s) => sendResponse(s))
      .catch((err) => {
        console.error("Failed to read settings.", err);
        sendResponse(DEFAULT_SETTINGS);
      });
    return true;
  }

  /* Full extension state (popup) */
  if (message.type === "privacy-guard:get-extension-state") {
    const tabId = Number.isInteger(message.tabId) ? message.tabId : sender.tab?.id;
    getSettings()
      .then((settings) =>
        sendResponse({
          settings,
          trackerRuleCount: TRACKER_DOMAINS.length,
          tabState: Number.isInteger(tabId) ? getTabStat(tabId) : getTabStat(-1)
        })
      )
      .catch((err) => {
        console.error("Failed to build extension state.", err);
        sendResponse({
          settings: DEFAULT_SETTINGS,
          trackerRuleCount: TRACKER_DOMAINS.length,
          tabState: getTabStat(-1)
        });
      });
    return true;
  }

  /* Clear a tab's stats */
  if (message.type === "privacy-guard:clear-tab") {
    const tabId = Number.isInteger(message.tabId) ? message.tabId : sender.tab?.id;
    if (Number.isInteger(tabId)) {
      tabStats.set(tabId, {
        signalCount: 0, signals: [], apiReads: {}, recent: [],
        blockedRequests: 0, lastUpdated: Date.now()
      });
      refreshBadge(tabId).catch((err) =>
        console.error("Failed to clear badge for tab.", err)
      );
    }
    sendResponse({ ok: true });
    return false;
  }

  /* ── Site-specific exception management ─────────────────────────────── */

  /** Add a site to excludedSites */
  if (message.type === "privacy-guard:add-excluded-site") {
    const { hostname } = message;
    if (typeof hostname !== "string" || !hostname) {
      sendResponse({ ok: false });
      return false;
    }
    getSettings().then(async (settings) => {
      const sites = new Set(settings.excludedSites);
      sites.add(hostname);
      await chrome.storage.local.set({ excludedSites: [...sites] });
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }

  /** Remove a site from excludedSites */
  if (message.type === "privacy-guard:remove-excluded-site") {
    const { hostname } = message;
    if (typeof hostname !== "string" || !hostname) {
      sendResponse({ ok: false });
      return false;
    }
    getSettings().then(async (settings) => {
      const sites = new Set(settings.excludedSites);
      sites.delete(hostname);
      await chrome.storage.local.set({ excludedSites: [...sites] });
      sendResponse({ ok: true });
    }).catch(() => sendResponse({ ok: false }));
    return true;
  }

  return undefined;
});
