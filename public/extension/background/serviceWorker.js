import {
  acknowledgeEvents,
  enqueueEvent,
  getPendingBatch,
  getPendingCount,
} from '../storage/queue.js';
import { detectBrowserName } from '../content/observerLogic.js';
import { executeSyncCycle } from './syncLogic.js';

const SYNC_ALARM_NAME = 'xal_periodic_sync';
const DEFAULT_PORT = 47832;

let syncInFlight = false;
let resyncRequested = false;

async function readStagedDefaults() {
  try {
    const resp = await fetch(chrome.runtime.getURL('bridge-defaults.json'), { cache: 'no-store' });
    if (!resp.ok) return null;
    const json = await resp.json();
    const bridgePort = Number(json?.bridgePort) || DEFAULT_PORT;
    const bridgeSecret = typeof json?.bridgeSecret === 'string' ? json.bridgeSecret.trim() : '';
    if (!bridgeSecret) return null;
    return { bridgePort, bridgeSecret };
  } catch {
    return null;
  }
}

async function refreshConfigFromStagedDefaults() {
  const defaults = await readStagedDefaults();
  if (!defaults) return null;
  await chrome.storage.local.set({
    bridgePort: defaults.bridgePort,
    bridgeSecret: defaults.bridgeSecret,
  });
  return getBridgeConfig();
}

async function getBridgeConfig() {
  const data = await chrome.storage.local.get({
    bridgePort: DEFAULT_PORT,
    bridgeSecret: '',
    lastSyncAt: null,
    lastSyncStatus: 'idle',
    lastError: null,
    selectorDiagnostics: null,
  });
  if (!data.bridgeSecret) {
    const defaults = await readStagedDefaults();
    if (defaults) {
      await chrome.storage.local.set({
        bridgePort: defaults.bridgePort,
        bridgeSecret: defaults.bridgeSecret,
      });
      return {
        ...data,
        bridgePort: defaults.bridgePort,
        bridgeSecret: defaults.bridgeSecret,
      };
    }
  }
  return data;
}

async function updateBadge(count) {
  try {
    await chrome.action.setBadgeBackgroundColor({ color: '#000000' });
    await chrome.action.setBadgeTextColor({ color: '#FFFFFF' });
    await chrome.action.setBadgeText({ text: count > 0 ? String(count) : '' });
  } catch {
    // Ignore badge errors in browsers with restricted action APIs
  }
}

async function reportQueueCountBestEffort(config, browser, pendingCount) {
  if (!config.bridgeSecret) return;
  try {
    await fetch(`http://127.0.0.1:${config.bridgePort}/api/v1/queue-status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-XAL-Secret': config.bridgeSecret,
      },
      body: JSON.stringify({
        browser,
        extensionId: chrome.runtime.id,
        pendingCount,
      }),
    });
  } catch {
    // Desktop offline; queue remains safely persisted in IndexedDB
  }
}

export async function runSyncCycle() {
  if (syncInFlight) {
    resyncRequested = true;
    return { ok: false, reason: 'in_flight' };
  }
  syncInFlight = true;
  let lastResult = { ok: true, synced: 0, pendingCount: 0 };

  try {
    do {
      resyncRequested = false;
      const config = await getBridgeConfig();
      const browser = detectBrowserName(navigator.userAgent);
      lastResult = await executeSyncCycle({
        config,
        browser,
        extensionId: chrome.runtime.id,
        getPendingBatch,
        getPendingCount,
        acknowledgeEvents,
        updateBadge,
        saveStorage: (values) => chrome.storage.local.set(values),
        refreshConfigFn: refreshConfigFromStagedDefaults,
      });
    } while (resyncRequested);
    return lastResult;
  } finally {
    syncInFlight = false;
  }
}

async function injectIntoOpenXTabs() {
  if (!chrome.tabs?.query || !chrome.scripting?.executeScript) return;
  try {
    const tabs = await chrome.tabs.query({
      url: ['https://x.com/*', 'https://twitter.com/*'],
    });
    for (const tab of tabs) {
      if (typeof tab.id === 'number') {
        await chrome.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['content/xObserver.js'],
          })
          .catch(() => {});
      }
    }
  } catch {
    // Ignore tab query errors during browser startup
  }
}

async function ensureAlarm() {
  const existing = await chrome.alarms.get(SYNC_ALARM_NAME);
  if (!existing) {
    chrome.alarms.create(SYNC_ALARM_NAME, { periodInMinutes: 1 });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  injectIntoOpenXTabs();
  runSyncCycle();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  injectIntoOpenXTabs();
  runSyncCycle();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM_NAME) {
    runSyncCycle();
  }
});

if (chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (
      changeInfo.status === 'complete' &&
      typeof tab?.url === 'string' &&
      (tab.url.startsWith('https://x.com/') || tab.url.startsWith('https://twitter.com/'))
    ) {
      if (chrome.scripting?.executeScript) {
        chrome.scripting
          .executeScript({
            target: { tabId },
            files: ['content/xObserver.js'],
          })
          .catch(() => {});
      }
      runSyncCycle();
    }
  });
}

async function handleDiagnosticsReport(diagnostics) {
  const pendingCount = await getPendingCount();
  await chrome.storage.local.set({ selectorDiagnostics: diagnostics, pendingCount });
  const config = await getBridgeConfig();
  if (config.bridgeSecret) {
    await fetch(`http://127.0.0.1:${config.bridgePort}/api/v1/diagnostics`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-XAL-Secret': config.bridgeSecret,
      },
      body: JSON.stringify({
        extensionId: chrome.runtime.id,
        pendingCount,
        ...diagnostics,
      }),
    }).catch(() => {});
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (message.type === 'XAL_RECORD_EVENT' && message.event) {
    (async () => {
      await enqueueEvent(message.event);
      const count = await getPendingCount();
      await updateBadge(count);
      const config = await getBridgeConfig();
      const browser = detectBrowserName(navigator.userAgent);
      await reportQueueCountBestEffort(config, browser, count);
      const syncResult = await runSyncCycle();
      const finalCount = await getPendingCount();
      sendResponse({ queued: true, pendingCount: syncResult.pendingCount ?? finalCount });
    })().catch((err) => {
      sendResponse({ queued: false, error: err instanceof Error ? err.message : 'Queue error' });
    });
    return true;
  }

  if (message.type === 'XAL_RECORD_BATCH' && Array.isArray(message.events)) {
    (async () => {
      for (const ev of message.events) {
        if (ev && typeof ev === 'object') {
          await enqueueEvent(ev);
        }
      }
      const count = await getPendingCount();
      await updateBadge(count);
      const config = await getBridgeConfig();
      const browser = detectBrowserName(navigator.userAgent);
      await reportQueueCountBestEffort(config, browser, count);
      const syncResult = await runSyncCycle();
      const finalCount = await getPendingCount();
      sendResponse({ queued: message.events.length, pendingCount: syncResult.pendingCount ?? finalCount });
    })().catch((err) => {
      sendResponse({ queued: 0, error: err instanceof Error ? err.message : 'Batch queue error' });
    });
    return true;
  }

  if (message.type === 'XAL_HELLO') {
    (async () => {
      ensureAlarm();
      if (message.diagnostics) {
        await handleDiagnosticsReport(message.diagnostics);
      }
      const syncResult = await runSyncCycle();
      sendResponse({ ok: true, syncResult });
    })();
    return true;
  }

  if (message.type === 'XAL_DIAGNOSTICS' && message.diagnostics) {
    handleDiagnosticsReport(message.diagnostics).then(() => sendResponse({ ok: true }));
    return true;
  }

  if (message.type === 'XAL_SCAN_ACTIVE_TAB') {
    (async () => {
      if (!chrome.tabs?.query) {
        sendResponse({ ok: false, error: 'Tabs permission unavailable' });
        return;
      }
      const tabs = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      const tab = tabs?.[0];
      if (
        !tab?.id ||
        typeof tab.url !== 'string' ||
        (!tab.url.startsWith('https://x.com/') && !tab.url.startsWith('https://twitter.com/'))
      ) {
        sendResponse({ ok: false, error: 'Open an x.com tab first to scan visible liked posts.' });
        return;
      }
      if (chrome.scripting?.executeScript) {
        await chrome.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['content/xObserver.js'],
          })
          .catch(() => {});
      }
      const scanRes = await chrome.tabs.sendMessage(tab.id, { type: 'XAL_SCAN_LIKES' }).catch(() => null);
      const syncResult = await runSyncCycle();
      sendResponse({
        ok: true,
        found: scanRes?.found ?? 0,
        syncResult,
      });
    })();
    return true;
  }

  if (message.type === 'XAL_SYNC_NOW') {
    runSyncCycle().then(sendResponse);
    return true;
  }

  if (message.type === 'XAL_GET_STATUS') {
    (async () => {
      const config = await getBridgeConfig();
      const pendingCount = await getPendingCount();
      sendResponse({
        extensionId: chrome.runtime.id,
        browser: detectBrowserName(navigator.userAgent),
        pendingCount,
        bridgePort: config.bridgePort,
        hasSecret: Boolean(config.bridgeSecret),
        lastSyncAt: config.lastSyncAt,
        lastSyncStatus: config.lastSyncStatus,
        lastError: config.lastError,
        selectorDiagnostics: config.selectorDiagnostics,
      });
    })();
    return true;
  }

  if (message.type === 'XAL_UPDATE_CONFIG') {
    (async () => {
      const current = await getBridgeConfig();
      const port = Number(message.bridgePort) || DEFAULT_PORT;
      const incomingSecret = typeof message.bridgeSecret === 'string' ? message.bridgeSecret.trim() : '';
      const secret = incomingSecret || current.bridgeSecret;
      await chrome.storage.local.set({ bridgePort: port, bridgeSecret: secret });
      const syncResult = await runSyncCycle();
      sendResponse({ saved: true, syncResult });
    })();
    return true;
  }

  return false;
});
