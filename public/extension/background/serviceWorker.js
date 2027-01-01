import { communityPlatform, scanCommunityHistory } from './communityHistory.js';
import { automatedHistoryPlatform, createAutomatedHistory } from './automatedHistory.js';
import { createDiscordHistoryCoordinator } from './discordHistoryCoordinator.js';
import { createDiscordManagement } from './discordManagement.js';
import { makeDiscordEvent } from './discordEvents.js';
import {
  acknowledgeEvents,
  enqueueEvent,
  enqueueEventsBatch,
  enqueueHistoryBatch,
  countHistoryRecords,
  clearHistoryRecords,
  getPendingBatch,
  getPendingCount,
} from '../storage/queue.js';
import {
  detectBrowserName,
  isMissingOrPlaceholderXCaption,
  isSupportedPlatformUrl,
  normalizeXPostUrl,
  stripTranslationChrome,
} from '../content/observerLogic.js';
import { executeSyncCycle } from './syncLogic.js';
import { createRebuildCoordinator } from './rebuildCoordinator.js';

const SYNC_ALARM_NAME = 'xal_periodic_sync';
const DEFAULT_PORT = 47832;
const BACKFILL_CHUNK_SIZE = 15;
const SUPPORTED_TAB_URLS = [
  'https://x.com/*',
  'https://twitter.com/*',
  'https://bsky.app/*',
  'https://www.youtube.com/*',
  'https://www.facebook.com/*',
  'https://web.facebook.com/*',
];
const X_TAB_URLS = ['https://x.com/*', 'https://twitter.com/*'];

let syncInFlight = false;
let resyncRequested = false;
let backfillInFlight = false;
let captionScanController;
let captionScanStatus;
const liveInstagramReads = new Map();
const communityScans = new Set();

function getExtensionVersion() {
  return chrome.runtime.getManifest().version;
}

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
    lastBackfillStatus: null,
    communityScan: null,
    automaticHistoryScan: null,
    rebuildCheckpoint: null,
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
  discordManagement.run().catch(() => {});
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
        extensionVersion: getExtensionVersion(),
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
    if (lastResult?.ok && lastResult?.accountCheckRequested) {
      triggerAccountCheckInBackground();
    }
    if (lastResult?.ok && lastResult?.backfillRequested && !backfillInFlight && !rebuildCoordinator.isRunning()) {
      triggerBackfillInBackground();
    } else if (lastResult?.ok && lastResult?.rebuildRequested && !backfillInFlight && !rebuildCoordinator.isRunning()) {
      triggerRebuildInBackground();
    }
  }
}

function triggerBackfillInBackground() {
  runMissingXCaptionBackfill().catch(async (err) => {
    const config = await getBridgeConfig().catch(() => null);
    const errorMsg = err instanceof Error ? err.message : 'Unable to start X caption update.';
    if (config?.bridgeSecret) {
      await reportBackfillStatus(config, {
        state: 'error',
        message: 'Caption update failed to start.',
        error: errorMsg,
      });
    }
  });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function bridgeFetch(config, path, init = {}) {
  const send = (cfg) =>
    fetch(`http://127.0.0.1:${cfg.bridgePort}${path}`, {
      ...init,
      headers: {
        ...(init.headers || {}),
        'X-XAL-Secret': cfg.bridgeSecret,
      },
    });
  let resp = await send(config);
  if (resp.status === 401) {
    const refreshed = await refreshConfigFromStagedDefaults().catch(() => null);
    if (refreshed?.bridgeSecret && refreshed.bridgeSecret !== config.bridgeSecret) {
      resp = await send(refreshed);
    }
  }
  return resp;
}

async function repairPlatformCaptions() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const platform = globalThis.memorPersonalPlatforms.captionPlatform(tab?.url);
  if (!platform || typeof tab.id !== 'number') return { error: 'Open a supported caption platform.' };
  if (platform === 'x') return runMissingXCaptionBackfill({ resetSession: true, fromDesktopTrigger: false });
  if (backfillInFlight) return { error: 'A caption repair is already running.' };
  backfillInFlight = true;
  captionScanController = new AbortController();
  const { signal } = captionScanController;
  captionScanStatus = 'Checking missing captions...';
  try {
    const config = await getBridgeConfig();
    if (!config.bridgeSecret) throw new Error('Pair Memor Sight with the desktop app before repairing captions.');
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ['content/personalPlatforms.js', 'content/captionReader.js'],
    });
    const path = `/api/v1/captions/platform?platform=${platform}`;
    const cache = new Map();
    let after = '';
    let updatedRows = 0;
    let checked = 0;
    let blocked;
    while (!signal.aborted && !blocked) {
      const response = await bridgeFetch(config, `${path}&after=${encodeURIComponent(after)}`);
      if (!response.ok) throw new Error(`Memor could not list caption targets (HTTP ${response.status}).`);
      const { targets } = await response.json();
      if (!targets?.length) break;
      const updates = [];
      for (const [id, url] of targets) {
        if (signal.aborted) break;
        after = id;
        if (!cache.has(url)) {
          const result = await chrome.tabs.sendMessage(tab.id, { type: 'XAL_READ_PLATFORM_CAPTION', url }).catch(() => null);
          if (!result) throw new Error('The caption reader lost its browser tab.');
          if (result.blocked) { blocked = result.blocked; break; }
          cache.set(url, result.caption || null);
          await wait(100);
        }
        checked += 1;
        if (cache.get(url)) updates.push([id, cache.get(url)]);
      }
      if (updates.length) {
        const saved = await bridgeFetch(config, path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(updates),
        });
        if (!saved.ok) throw new Error(`Memor could not save captions (HTTP ${saved.status}).`);
        updatedRows += (await saved.json()).updatedRows || 0;
      }
      if (!signal.aborted) captionScanStatus = `Updated ${updatedRows} records · ${checked} checked.`;
    }
    captionScanStatus = `${signal.aborted ? 'Caption scan stopped. ' : ''}Updated ${updatedRows} records · ${checked} checked.` +
      (blocked ? ` The site stopped the scan (HTTP ${blocked}).` : '');
    return { ok: true, checked, updatedRows, blocked, cancelled: signal.aborted };
  } catch (error) {
    captionScanStatus = error.message;
    throw error;
  } finally {
    backfillInFlight = false;
    captionScanController = undefined;
  }
}

async function enrichLiveInstagramEvent(event, sender) {
  if (event.platform !== 'instagram' || event.postText || typeof sender.tab?.id !== 'number' ||
      sender.frameId !== 0 || globalThis.memorPersonalPlatforms.platformOf(sender.url) !== 'instagram' ||
      typeof event.postId !== 'string' || !/^[\w-]{3,32}$/.test(event.postId)) return event;
  const key = `${sender.tab.id}:${event.postId}`;
  if (!liveInstagramReads.has(key)) {
    const lookup = chrome.tabs.sendMessage(sender.tab.id, {
      type: 'XAL_READ_PLATFORM_CAPTION', url: event.postUrl, instagramCode: event.postId,
    }, { frameId: 0 }).catch(() => null).finally(() => liveInstagramReads.delete(key));
    liveInstagramReads.set(key, lookup);
  }
  const result = await liveInstagramReads.get(key);
  return result?.caption ? { ...event, postText: result.caption } : event;
}

async function ensureObserverInjected(tabId) {
  if (!chrome.scripting?.executeScript) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab?.url?.startsWith('https://discord.com/')) return;
  await chrome.scripting
    .executeScript({
      target: { tabId },
      files: ['content/controlHints.js', 'content/historyViewport.js', 'content/xObserver.js'],
    })
    .catch(() => {});
}

const automatedHistory = createAutomatedHistory({
  tabs: chrome.tabs,
  waitForTab: waitForTabComplete,
  repairReader: async (tabId) => {
    const tab = await chrome.tabs.get(tabId);
    const platform = automatedHistoryPlatform(tab?.url);
    if (platform === 'x' || platform === 'reddit') {
      await chrome.scripting.executeScript({ target: { tabId }, files: platform === 'x'
        ? ['content/controlHints.js', 'content/historyViewport.js', 'content/xObserver.js']
        : ['content/controlHints.js', 'content/historyViewport.js', 'content/socialCapture.js', 'content/redditObserver.js'] });
    } else if (platform) await injectPersonalHistory(tab);
  },
  wait,
  enqueue: enqueueHistoryBatch,
  count: countHistoryRecords,
  clear: clearHistoryRecords,
  sync: runSyncCycle,
  report: (summary) => chrome.storage.local.set({
    automaticHistoryScan: summary,
    [`historyStatus:${summary.community}`]: { ...summary, extensionVersion: getExtensionVersion() },
  }),
  load: async (key) => {
    const checkpointKey = key || (await chrome.storage.local.get('activeHistoryCheckpoint')).activeHistoryCheckpoint;
    return checkpointKey ? (await chrome.storage.local.get(checkpointKey))[checkpointKey] : null;
  },
  persist: (job) => chrome.storage.local.set({ [job.key]: job, activeHistoryCheckpoint: job.key }),
});

const discordHistory = createDiscordHistoryCoordinator({
  tabs: chrome.tabs,
  storage: chrome.storage.local,
  enqueue: enqueueEventsBatch,
  sync: runSyncCycle,
  browser: () => detectBrowserName(navigator.userAgent),
  wait,
});

const discordManagement = createDiscordManagement({
  bridge: async (path, init) => {
    const config = await getBridgeConfig();
    if (!config?.bridgeSecret) return null;
    return bridgeFetch(config, path, init);
  },
  waitForTab: waitForTabComplete,
  wait,
});

const rebuildCoordinator = createRebuildCoordinator({
  getStorage: (defaults) => chrome.storage.local.get(defaults),
  setStorage: (values) => chrome.storage.local.set(values),
  fetchNext: async () => {
    const cfg = await getBridgeConfig();
    if (!cfg?.bridgeSecret) return null;
    const v = encodeURIComponent(getExtensionVersion());
    const resp = await bridgeFetch(cfg, `/api/v1/rebuild/next?v=${v}`, { method: 'GET' });
    if (!resp.ok) throw new Error(`Desktop bridge returned HTTP ${resp.status}`);
    return resp.json();
  },
  postCheckpoint: async (payload) => {
    const cfg = await getBridgeConfig();
    if (!cfg?.bridgeSecret) return null;
    const resp = await bridgeFetch(cfg, '/api/v1/rebuild/checkpoint', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) throw new Error(`Desktop bridge returned HTTP ${resp.status}`);
    return resp.json().catch(() => null);
  },
  postAccount: async (payload) => {
    const cfg = await getBridgeConfig();
    if (!cfg?.bridgeSecret) return null;
    const resp = await bridgeFetch(cfg, '/api/v1/rebuild/account', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) throw new Error(`Desktop bridge returned HTTP ${resp.status}`);
    return resp.json().catch(() => null);
  },
  tabsApi: chrome.tabs,
  waitFn: wait,
  getExtensionVersion,
  waitForTabComplete,
  sendTabMessage: (tabId, msg) =>
    chrome.tabs?.sendMessage ? chrome.tabs.sendMessage(tabId, msg).catch(() => null) : Promise.resolve(null),
  ensureObserverInjected,
});

function triggerAccountCheckInBackground() {
  rebuildCoordinator.checkAccountAndReport().catch(() => {});
}

function triggerRebuildInBackground() {
  rebuildCoordinator.runRebuildCycle().catch(() => {});
}

async function waitForTabComplete(tabId, timeoutMs = 15000, signal) {
  if (!chrome.tabs?.get || !chrome.tabs?.onUpdated) {
    await wait(2500);
    return;
  }
  try {
    const existing = await chrome.tabs.get(tabId);
    if (existing?.status === 'complete' || signal?.aborted) return;
  } catch {
    return;
  }
  await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const onUpdated = (updatedId, changeInfo) => {
      if (updatedId === tabId && changeInfo.status === 'complete') {
        finish();
      }
    };
    const timer = setTimeout(finish, timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

async function extractCaptionFromTempTab(target, signal) {
  if (!chrome.tabs?.create || !chrome.tabs?.remove || !chrome.tabs?.sendMessage) {
    return null;
  }
  const url = normalizeXPostUrl(target.postId, target.postUrl);
  if (!url) return null;

  let createdTab = null;
  try {
    createdTab = await chrome.tabs.create({ url, active: false });
    const tabId = createdTab?.id;
    if (typeof tabId !== 'number') return null;

    await waitForTabComplete(tabId, 10000, signal);
    if (signal.aborted) return null;
    await wait(600);

    const deadline = Date.now() + 5500;
    while (!signal.aborted && Date.now() < deadline) {
      if (chrome.scripting?.executeScript) {
        await chrome.scripting
          .executeScript({
            target: { tabId },
            files: ['content/controlHints.js', 'content/historyViewport.js', 'content/xObserver.js'],
          })
          .catch(() => {});
      }
      const resp = await chrome.tabs
        .sendMessage(tabId, {
          type: 'XAL_EXTRACT_CAPTION_FOR_POST',
          postId: target.postId || null,
        })
        .catch(() => null);
      const found = resp?.found;
      const cleaned = stripTranslationChrome(found?.postText || '');
      if (cleaned && !isMissingOrPlaceholderXCaption(cleaned)) {
        return {
          postId: target.postId || found?.postId || null,
          postUrl: target.postUrl || found?.postUrl || url,
          postText: cleaned,
        };
      }
      await wait(500);
    }
    return null;
  } catch {
    return null;
  } finally {
    if (typeof createdTab?.id === 'number') {
      await chrome.tabs.remove(createdTab.id).catch(() => {});
    }
  }
}

async function reportBackfillStatus(config, payload) {
  if (!captionScanController?.signal.aborted || payload.state !== 'running') captionScanStatus = payload.message;
  const statusRecord = {
    ...payload,
    extensionVersion: getExtensionVersion(),
    updatedAt: new Date().toISOString(),
  };
  await chrome.storage.local.set({ lastBackfillStatus: statusRecord }).catch(() => {});
  if (!config?.bridgeSecret) return;
  try {
    await bridgeFetch(config, '/api/v1/captions/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(statusRecord),
    });
  } catch {
    // Desktop may be offline; status remains stored locally
  }
}

async function postCaptionUpdates(config, updates, clearRequest = false) {
  const resp = await bridgeFetch(config, '/api/v1/captions/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      updates,
      clearRequest,
      extensionVersion: getExtensionVersion(),
    }),
  });
  if (!resp.ok) {
    throw new Error(`Desktop bridge returned HTTP ${resp.status}`);
  }
  return resp.json();
}

async function loadBackfillSession() {
  const data = await chrome.storage.local.get({ backfillSession: null }).catch(() => ({ backfillSession: null }));
  return data?.backfillSession && data.backfillSession.active ? data.backfillSession : null;
}

async function saveBackfillSession(session) {
  await chrome.storage.local.set({ backfillSession: session }).catch(() => {});
}

export async function runMissingXCaptionBackfill(options = {}) {
  const resetSession = Boolean(options?.resetSession);
  const fromDesktopTrigger = options?.fromDesktopTrigger !== false;
  if (backfillInFlight) {
    return { ok: false, error: 'Caption update is already running.' };
  }
  backfillInFlight = true;
  captionScanController = new AbortController();
  const { signal } = captionScanController;
  captionScanStatus = 'Checking missing X captions...';
  let config = null;
  let totalPosts = 0;
  let checkedPosts = 0;
  let resolvedPosts = 0;
  let updatedRows = 0;
  let skippedPosts = 0;
  let lastMissingRows = 0;
  let attemptedSet = new Set();

  const targetKey = (t) => (t.postId ? `id:${t.postId}` : `url:${String(t.postUrl || '').toLowerCase()}`);

  const persistProgress = async () => {
    await saveBackfillSession({
      active: true,
      attemptedKeys: Array.from(attemptedSet),
      totalPosts,
      checkedPosts,
      resolvedPosts,
      updatedRows,
      skippedPosts,
    });
  };

  try {
    config = await getBridgeConfig();
    if (!config.bridgeSecret) {
      const error = 'Bridge pairing secret is not configured.';
      await reportBackfillStatus(config, { state: 'error', message: error, error });
      return { ok: false, error };
    }

    const existingSession = resetSession ? null : await loadBackfillSession();
    if (existingSession) {
      attemptedSet = new Set(Array.isArray(existingSession.attemptedKeys) ? existingSession.attemptedKeys : []);
      totalPosts = Number(existingSession.totalPosts || 0);
      checkedPosts = Number(existingSession.checkedPosts || 0);
      resolvedPosts = Number(existingSession.resolvedPosts || 0);
      updatedRows = Number(existingSession.updatedRows || 0);
      skippedPosts = Number(existingSession.skippedPosts || 0);
    }

    await reportBackfillStatus(config, {
      state: 'running',
      message: existingSession
        ? `Resuming X caption update (${checkedPosts}/${totalPosts || '?'} checked)...`
        : 'Fetching missing X caption targets from Memor...',
      checkedPosts,
      totalPosts,
      resolvedPosts,
      updatedRows,
      skippedPosts,
      error: null,
    });

    const versionParam = encodeURIComponent(getExtensionVersion());
    let phase1Done = Boolean(existingSession);
    let finalRemainingPosts = 0;

    while (!signal.aborted) {
      const listResp = await bridgeFetch(config, `/api/v1/captions/missing?limit=200&v=${versionParam}`, {
        method: 'GET',
      });
      if (!listResp.ok) {
        const error = `Desktop bridge returned HTTP ${listResp.status}`;
        await reportBackfillStatus(config, {
          state: 'error',
          message: error,
          checkedPosts,
          totalPosts,
          resolvedPosts,
          updatedRows,
          skippedPosts,
          error,
        });
        return { ok: false, error };
      }

      const summary = await listResp.json();
      if (signal.aborted) break;
      if (fromDesktopTrigger && summary?.backfillRequested === false) {
        await saveBackfillSession(null);
        await reportBackfillStatus(config, {
          state: 'idle',
          message: 'Caption update cancelled.',
          checkedPosts,
          totalPosts,
          resolvedPosts,
          updatedRows,
          skippedPosts,
          error: null,
        });
        return {
          ok: true,
          cancelled: true,
          missingRows: Number(summary?.missingRows || 0),
          resolvedPosts,
          updatedRows,
          remainingPosts: Number(summary?.uniquePostsCount || 0),
          skippedPosts,
        };
      }

      const targets = Array.isArray(summary?.uniquePosts) ? summary.uniquePosts : [];
      lastMissingRows = Number(summary?.missingRows || 0);
      finalRemainingPosts = Number(summary?.uniquePostsCount ?? targets.length);

      const unattempted = targets.filter((t) => !attemptedSet.has(targetKey(t)));
      totalPosts = Math.max(totalPosts, attemptedSet.size + unattempted.length);

      if (unattempted.length === 0) {
        await saveBackfillSession(null);
        const finalRes = await postCaptionUpdates(config, [], true).catch(() => null);
        const remainingPosts = Number(finalRes?.uniquePostsCount ?? finalRemainingPosts);
        const completionMsg =
          remainingPosts === 0
            ? resolvedPosts === 0 && checkedPosts === 0
              ? 'No missing X captions found.'
              : `Updated ${updatedRows} row(s) across ${resolvedPosts} post(s). All missing X captions resolved.`
            : `Checked ${checkedPosts} post(s) — updated ${updatedRows} row(s) across ${resolvedPosts} post(s) (${skippedPosts} skipped). ${remainingPosts} post(s) could not be resolved (deleted, protected, or no caption text).`;

        await reportBackfillStatus(config, {
          state: 'completed',
          message: completionMsg,
          checkedPosts,
          totalPosts,
          resolvedPosts,
          updatedRows,
          skippedPosts,
          error: null,
        });

        return {
          ok: true,
          missingRows: lastMissingRows,
          resolvedPosts,
          updatedRows,
          remainingPosts,
          skippedPosts,
        };
      }

      // Phase 1: check already-open X tabs first once per session (zero extra tab loads)
      if (!phase1Done) {
        phase1Done = true;
        const idsToCheck = unattempted.map((t) => t.postId).filter(Boolean);
        await reportBackfillStatus(config, {
          state: 'running',
          message: 'Checking open X tabs...',
          checkedPosts,
          totalPosts,
          resolvedPosts,
          updatedRows,
          skippedPosts,
          error: null,
        });

        if (idsToCheck.length > 0 && chrome.tabs?.query && chrome.tabs?.sendMessage) {
          const openTabs = await chrome.tabs.query({ url: X_TAB_URLS }).catch(() => []);
          const openUpdates = [];
          const seenOpenKeys = new Set();
          for (const tab of openTabs) {
            if (signal.aborted) break;
            if (typeof tab.id !== 'number') continue;
            if (chrome.scripting?.executeScript) {
              await chrome.scripting
                .executeScript({
                  target: { tabId: tab.id },
                  files: ['content/controlHints.js', 'content/historyViewport.js', 'content/xObserver.js'],
                })
                .catch(() => {});
            }
            const scan = await chrome.tabs
              .sendMessage(tab.id, { type: 'XAL_EXTRACT_CAPTIONS_FOR_IDS', postIds: idsToCheck })
              .catch(() => null);
            for (const item of Array.isArray(scan?.found) ? scan.found : []) {
              const key = targetKey(item);
              const cleaned = stripTranslationChrome(item?.postText || '');
              if (!cleaned || isMissingOrPlaceholderXCaption(cleaned) || seenOpenKeys.has(key) || attemptedSet.has(key)) {
                continue;
              }
              seenOpenKeys.add(key);
              attemptedSet.add(key);
              openUpdates.push({
                postId: item.postId || null,
                postUrl: item.postUrl || null,
                postText: cleaned,
              });
            }
          }
          if (openUpdates.length > 0) {
            const res = await postCaptionUpdates(config, openUpdates, false);
            updatedRows += Number(res?.updatedRows || 0);
            resolvedPosts += openUpdates.length;
            skippedPosts += Number(res?.skippedPosts || 0);
            checkedPosts += openUpdates.length;
            await persistProgress();
          }
        }

        await reportBackfillStatus(config, {
          state: 'running',
          message:
            resolvedPosts > 0
              ? `Found ${resolvedPosts} caption(s) in open X tabs. Opening background tabs for remaining posts...`
              : 'No matching captions in open X tabs. Opening background tabs...',
          checkedPosts,
          totalPosts,
          resolvedPosts,
          updatedRows,
          skippedPosts,
          error: null,
        });
      }

      // Phase 2: process remaining unattempted posts sequentially in chunks, continuing automatically until done
      const chunk = unattempted.filter((t) => !attemptedSet.has(targetKey(t))).slice(0, BACKFILL_CHUNK_SIZE);
      if (chunk.length === 0) {
        continue;
      }

      for (const target of chunk) {
        if (signal.aborted) break;
        const key = targetKey(target);
        const found = await extractCaptionFromTempTab(target, signal);
        if (signal.aborted) break;
        attemptedSet.add(key);
        checkedPosts += 1;
        if (found) {
          const res = await postCaptionUpdates(config, [found], false);
          updatedRows += Number(res?.updatedRows || 0);
          resolvedPosts += 1;
          skippedPosts += Number(res?.skippedPosts || 0);
        } else {
          skippedPosts += 1;
        }
        await persistProgress();
        await reportBackfillStatus(config, {
          state: 'running',
          message: `Checked ${checkedPosts}/${totalPosts} post(s) — updated ${updatedRows} row(s), skipped ${skippedPosts}.`,
          checkedPosts,
          totalPosts,
          resolvedPosts,
          updatedRows,
          skippedPosts,
          error: null,
        });
        await wait(250);
      }
    }
    await saveBackfillSession(null);
    await postCaptionUpdates(config, [], true);
    await reportBackfillStatus(config, {
      state: 'idle', message: `Caption scan stopped. Updated ${updatedRows} rows.`,
      checkedPosts, totalPosts, resolvedPosts, updatedRows, skippedPosts, error: null,
    });
    return { ok: true, cancelled: true, updatedRows, resolvedPosts, remainingPosts: finalRemainingPosts };
  } catch (err) {
    const error = err instanceof Error ? err.message : 'Unable to update missing X captions.';
    await persistProgress();
    await reportBackfillStatus(config, {
      state: 'error',
      message: `Caption update paused: ${error}`,
      checkedPosts,
      totalPosts,
      resolvedPosts,
      updatedRows,
      skippedPosts,
      error,
    });
    return {
      ok: false,
      error,
    };
  } finally {
    backfillInFlight = false;
    captionScanController = undefined;
  }
}

async function injectIntoSupportedTabs() {
  if (!chrome.tabs?.query || !chrome.scripting?.executeScript) return;
  try {
    const tabs = await chrome.tabs.query({ url: SUPPORTED_TAB_URLS });
    for (const tab of tabs) {
      if (typeof tab.id === 'number') {
        await chrome.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['content/controlHints.js', 'content/historyViewport.js', 'content/xObserver.js'],
          })
          .catch(() => {});
      }
    }
    const redditTabs = await chrome.tabs.query({ url: [
      'https://www.reddit.com/*', 'https://old.reddit.com/*', 'https://reddit.com/*',
    ] });
    for (const tab of redditTabs) {
      if (typeof tab.id !== 'number') continue;
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['content/controlHints.js', 'content/historyViewport.js', 'content/socialCapture.js', 'content/redditObserver.js'],
      }).catch(() => {});
    }
    const historyTabs = await chrome.tabs.query({ url: [
      'https://instagram.com/*', 'https://www.instagram.com/*', 'https://*.pinterest.com/*', 'https://imdb.com/*', 'https://www.imdb.com/*', 'https://open.spotify.com/*',
    ] });
    await Promise.all(historyTabs.filter((tab) => typeof tab.id === 'number').map(injectPersonalHistory));
  } catch {
    // Ignore tab query errors during browser startup
  }
}

function injectPersonalHistory(tab) {
  return chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: globalThis.memorPersonalPlatforms.platformOf(tab.url) === 'spotify'
      ? ['content/controlHints.js', 'content/historyViewport.js', 'content/spotifyHistory.js']
      : globalThis.memorPersonalPlatforms.platformOf(tab.url) === 'instagram'
        ? ['content/controlHints.js', 'content/personalPlatforms.js', 'content/captionReader.js', 'content/historyViewport.js', 'content/personalHistory.js']
        : ['content/controlHints.js', 'content/personalPlatforms.js', 'content/historyViewport.js', 'content/personalHistory.js'],
  }).catch(() => {});
}

async function ensureAlarm() {
  const existing = await chrome.alarms.get(SYNC_ALARM_NAME);
  if (!existing) {
    try {
      await chrome.alarms.create(SYNC_ALARM_NAME, { periodInMinutes: 0.5 });
    } catch {
      chrome.alarms.create(SYNC_ALARM_NAME, { periodInMinutes: 1 });
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm();
  injectIntoSupportedTabs();
  runSyncCycle();
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm();
  injectIntoSupportedTabs();
  void automatedHistory.resumeOnStartup();
  runSyncCycle();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === SYNC_ALARM_NAME) {
    void automatedHistory.recoverWorker();
    runSyncCycle();
  }
});

if (chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo.status === 'complete' && globalThis.memorPersonalPlatforms.platformOf(tab?.url)) {
      void injectPersonalHistory(tab);
    }
    if (changeInfo.status === 'complete' && isSupportedPlatformUrl(tab?.url)) {
      if (chrome.scripting?.executeScript) {
        chrome.scripting
          .executeScript({
            target: { tabId },
            files: ['content/controlHints.js', 'content/historyViewport.js', 'content/xObserver.js'],
          })
          .catch(() => {});
      }
      runSyncCycle();
    }
  });
}

chrome.tabs?.onActivated?.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then((tab) => {
    if (globalThis.memorPersonalPlatforms.platformOf(tab.url) && tab.status === 'complete') return injectPersonalHistory(tab);
  }).catch(() => {});
});

if (chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener((tabId) => {
    rebuildCoordinator.handleDedicatedTabRemoved(tabId).catch(() => {});
  });
}

async function handleDiagnosticsReport(diagnostics) {
  const pendingCount = await getPendingCount();
  await chrome.storage.local.set({ selectorDiagnostics: diagnostics, pendingCount });
  const config = await getBridgeConfig();
  if (config.bridgeSecret) {
    const resp = await bridgeFetch(config, '/api/v1/diagnostics', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        extensionId: chrome.runtime.id,
        extensionVersion: getExtensionVersion(),
        pendingCount,
        ...diagnostics,
      }),
    }).catch(() => null);
    if (resp?.ok) {
      const json = await resp.json().catch(() => null);
      if (json?.accountCheckRequested) {
        triggerAccountCheckInBackground();
      }
      if (json?.backfillRequested && !backfillInFlight && !rebuildCoordinator.isRunning()) {
        triggerBackfillInBackground();
      } else if (json?.rebuildRequested && !backfillInFlight && !rebuildCoordinator.isRunning()) {
        triggerRebuildInBackground();
      }
    }
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== 'object') return false;

  if (['XAL_DISCORD_HISTORY_START', 'XAL_DISCORD_HISTORY_STATUS', 'XAL_DISCORD_HISTORY_STOP'].includes(message.type)) {
    if (sender.url !== chrome.runtime.getURL('popup/popup.html')) return false;
    (async () => {
      if (message.type === 'XAL_DISCORD_HISTORY_STATUS') return { job: await discordHistory.status() };
      if (message.type === 'XAL_DISCORD_HISTORY_STOP') return { job: await discordHistory.stop() };
      if (!['channel', 'server'].includes(message.scope)) return { error: 'Choose Channel / DM or Server for message history.' };
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return discordHistory.start(tab, message.scope, Boolean(message.resume));
    })().then(sendResponse).catch(() => sendResponse({ error: 'Could not update the Discord history scan.' }));
    return true;
  }

  if (message.type === 'XAL_RECORD_EVENT' && message.event) {
    (async () => {
      await enqueueEvent(await enrichLiveInstagramEvent(message.event, sender));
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

  if (message.type === 'XAL_DISCORD_MANAGE_POLL') {
    if (sender.frameId === 0 && sender.url?.startsWith('https://discord.com/channels/')) {
      discordManagement.run().catch(() => {});
    }
    return false;
  }

  if (message.type === 'XAL_DISCORD_MANAGE_BROWSER_SAVE') {
    if (sender.frameId !== 0 || !sender.url?.startsWith('https://discord.com/')) return false;
    discordManagement.saveWithBrowserInput(message.jobId, message.index, sender.tab?.id, message.retrySubmit === true)
      .then(sendResponse).catch(() => sendResponse({ error: 'The browser did not submit the Discord edit.' }));
    return true;
  }

  if (message.type === 'XAL_DISCORD_MANAGE_AUTHORIZE') {
    if (sender.frameId !== 0 || !sender.url?.startsWith('https://discord.com/')) return false;
    discordManagement.authorize(message.jobId, message.index, sender.tab?.id)
      .then((ok) => sendResponse({ ok })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === 'XAL_DISCORD_CAPTURE') {
    if (sender.frameId !== 0 || !sender.url?.startsWith('https://discord.com/')) return false;
    const event = makeDiscordEvent(message.data || {}, detectBrowserName(navigator.userAgent));
    if (!event) return false;
    enqueueEvent(event).then(() => runSyncCycle()).catch(() => {});
    return false;
  }

  if (message.type === 'XAL_RECORD_BATCH' && Array.isArray(message.events)) {
    (async () => {
      const queuedCount = await enqueueEventsBatch(message.events);
      const count = await getPendingCount();
      await updateBadge(count);
      const config = await getBridgeConfig();
      const browser = detectBrowserName(navigator.userAgent);
      await reportQueueCountBestEffort(config, browser, count);
      const syncResult = await runSyncCycle();
      const finalCount = await getPendingCount();
      sendResponse({ queued: queuedCount, pendingCount: syncResult.pendingCount ?? finalCount });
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

  if (message.type === 'XAL_CANCEL_CATCH_UP') {
    sendResponse({ ok: automatedHistory.stop() });
    return false;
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
      const historyPlatform = automatedHistoryPlatform(tab?.url);
      if (historyPlatform) {
        if (['instagram', 'pinterest', 'imdb', 'spotify'].includes(historyPlatform) && typeof tab.id === 'number') {
          await injectPersonalHistory(tab);
        }
        sendResponse(await automatedHistory.start(tab, message.historyScope || 'all'));
        return;
      }
      if (tab?.id && communityPlatform(tab.url)) {
        if (communityScans.has(tab.id)) {
          sendResponse({ ok: false, error: 'A history scan is already running in this tab.' });
          return;
        }
        communityScans.add(tab.id);
        try {
          const result = await scanCommunityHistory(tab, {
            send: async (id, payload) => {
              let response;
              for (let attempt = 0; attempt < 10; attempt++) {
                response = await chrome.tabs.sendMessage(id, payload).catch(() => null);
                if (response && !response.loading) break;
                await wait(250);
              }
              return response;
            },
            navigate: async (id, url) => {
              await chrome.tabs.update(id, { url });
              await waitForTabComplete(id);
            },
            save: enqueueEventsBatch,
            report: (summary) => chrome.storage.local.set({ communityScan: summary }).catch(() => {}),
            wait,
          });
          const syncResult = result.found > 0 ? await runSyncCycle() : null;
          sendResponse({ ...result, syncResult });
        } finally {
          communityScans.delete(tab.id);
        }
        return;
      }
      if (tab?.id && tab.url?.startsWith('https://discord.com/')) {
        const result = await chrome.tabs.sendMessage(tab.id, { type: 'XAL_SCAN_DISCORD', scope: message.discordScope }).catch(() => null);
        if (!Array.isArray(result?.records)) {
          sendResponse({ ok: false, error: result?.error || 'The Discord scanner did not respond. Refresh Discord and try again.' });
          return;
        }
        const browser = detectBrowserName(navigator.userAgent);
        const events = result.records.map((item) => makeDiscordEvent(item, browser)).filter(Boolean);
        await enqueueEventsBatch(events);
        const syncResult = await runSyncCycle();
        sendResponse({ ok: true, discord: true, found: events.length, syncResult });
        return;
      }
      if (!tab?.id || !isSupportedPlatformUrl(tab.url)) {
        sendResponse({
          ok: false,
          error: 'Open a supported social site in this tab to run Catch-Up.',
        });
        return;
      }
      if (chrome.scripting?.executeScript) {
        await chrome.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['content/controlHints.js', 'content/historyViewport.js', 'content/xObserver.js'],
          })
          .catch(() => {});
      }
      const scanRes = await chrome.tabs.sendMessage(tab.id, { type: 'XAL_SCAN_CATCHUP' }).catch(() => null);
      if (typeof scanRes?.found !== 'number') {
        sendResponse({
          ok: false,
          error: 'The page scanner did not respond. Refresh the page and try again.',
        });
        return;
      }
      const syncResult = await runSyncCycle();
      sendResponse({
        ok: true,
        found: scanRes?.found ?? 0,
        likes: scanRes?.likes ?? 0,
        bookmarks: scanRes?.bookmarks ?? 0,
        follows: scanRes?.follows ?? 0,
        pageKind: scanRes?.pageKind ?? null,
        syncResult,
      });
    })();
    return true;
  }

  if (message.type === 'XAL_SYNC_NOW') {
    runSyncCycle().then(sendResponse);
    return true;
  }

  if (message.type === 'XAL_REPAIR_PLATFORM_CAPTIONS') {
    if (sender.url !== chrome.runtime.getURL('popup/popup.html')) return false;
    repairPlatformCaptions().then(sendResponse).catch((error) => sendResponse({ error: error.message }));
    return true;
  }

  if (message.type === 'XAL_CANCEL_CAPTION_SCAN') {
    if (sender.url !== chrome.runtime.getURL('popup/popup.html')) return false;
    if (captionScanController) {
      captionScanStatus = 'Stopping the caption scan...';
      captionScanController.abort();
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'XAL_UPDATE_MISSING_X_CAPTIONS') {
    runMissingXCaptionBackfill({ resetSession: true, fromDesktopTrigger: false }).then(sendResponse);
    return true;
  }

  if (message.type === 'XAL_REBUILD_GET_STATUS') {
    (async () => {
      const data = await chrome.storage.local.get({ rebuildCheckpoint: null }).catch(() => ({ rebuildCheckpoint: null }));
      sendResponse({
        running: rebuildCoordinator.isRunning(),
        rebuildCheckpoint: data?.rebuildCheckpoint || null,
        extensionVersion: getExtensionVersion(),
      });
    })();
    return true;
  }

  if (message.type === 'XAL_GET_STATUS') {
    (async () => {
      const config = await getBridgeConfig();
      const pendingCount = await getPendingCount();
      const platform = ['instagram', 'pinterest', 'imdb', 'spotify'].includes(message.historyPlatform) ? message.historyPlatform : null;
      const scanKey = platform && `historyStatus:${platform}`;
      const siteScan = scanKey ? (await chrome.storage.local.get(scanKey).catch(() => ({})))[scanKey] : null;
      const automaticScan = config.automaticHistoryScan?.running ? config.automaticHistoryScan :
        (platform ? siteScan : config.automaticHistoryScan);
      sendResponse({
        extensionId: chrome.runtime.id,
        extensionVersion: getExtensionVersion(),
        browser: detectBrowserName(navigator.userAgent),
        pendingCount,
        bridgePort: config.bridgePort,
        hasSecret: Boolean(config.bridgeSecret),
        lastSyncAt: config.lastSyncAt,
        lastSyncStatus: config.lastSyncStatus,
        lastError: config.lastError,
        selectorDiagnostics: config.selectorDiagnostics,
        lastBackfillStatus: config.lastBackfillStatus,
        captionScan: { running: backfillInFlight, stopping: Boolean(captionScanController?.signal.aborted), detail: captionScanStatus },
        communityScan: config.communityScan?.running && communityScans.size === 0
          ? { ...config.communityScan, running: false, detail: 'The scan was interrupted. Records already queued are kept.' }
          : config.communityScan,
        automaticHistoryScan: automaticScan?.running && !automatedHistory.isRunning()
          ? { ...automaticScan, running: false, resumable: true, detail: 'Catch-Up saved its place. Start Catch-Up again to resume.' }
          : automaticScan,
        rebuildCheckpoint: config.rebuildCheckpoint,
      });
    })();
    return true;
  }

  if (message.type === 'XAL_PERSONAL_HISTORY_TAB_STATUS') {
    if (sender.url !== chrome.runtime.getURL('popup/popup.html')) return false;
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!globalThis.memorPersonalPlatforms.platformOf(tab?.url)) return null;
      const getStatus = () => chrome.tabs.sendMessage(tab.id, { type: 'XAL_PERSONAL_HISTORY_DIAGNOSTICS' }).catch(() => null);
      const status = await getStatus();
      if (status) return status;
      await injectPersonalHistory(tab);
      return getStatus();
    })().then(sendResponse).catch(() => sendResponse(null));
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
