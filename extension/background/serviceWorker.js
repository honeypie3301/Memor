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

async function getBridgeConfig() {
  const data = await chrome.storage.local.get({
    bridgePort: DEFAULT_PORT,
    bridgeSecret: '',
    lastSyncAt: null,
    lastSyncStatus: 'idle',
    lastError: null,
    selectorDiagnostics: null,
  });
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
  if (syncInFlight) return { ok: false, reason: 'in_flight' };
  syncInFlight = true;

  try {
    const config = await getBridgeConfig();
    const browser = detectBrowserName(navigator.userAgent);
    return await executeSyncCycle({
      config,
      browser,
      extensionId: chrome.runtime.id,
      getPendingBatch,
      getPendingCount,
      acknowledgeEvents,
      updateBadge,
      saveStorage: (values) => chrome.storage.local.set(values),
    });
  } finally {
    syncInFlight = false;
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
  runSyncCycle();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  runSyncCycle();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM_NAME) {
    runSyncCycle();
  }
});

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

  if (message.type === 'XAL_DIAGNOSTICS' && message.diagnostics) {
    (async () => {
      const pendingCount = await getPendingCount();
      await chrome.storage.local.set({ selectorDiagnostics: message.diagnostics, pendingCount });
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
            ...message.diagnostics,
          }),
        }).catch(() => {});
      }
      sendResponse({ ok: true });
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
