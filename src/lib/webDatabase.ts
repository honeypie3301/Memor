import { parseDiscordArchiveZipBytes } from './discordArchiveParser';
import { zipSync, strToU8 } from 'fflate';
import {
  applyXCaptionUpdatesInMemory,
  computeActivityStats,
  deduplicateActivities,
  deduplicateDatabaseRecords,
  extractMissingXCaptionSummary,
  filterAndPaginateActivities,
  serializeActivitiesToCsv,
  serializeActivitiesToJson,
} from './activityStore';
import { parseArchiveFileEntry, parseXArchiveZipBytes } from './archiveParser';
import {
  classifyFacebookArchiveFileName,
  parseFacebookArchiveFileEntry,
  parseFacebookArchiveZipBytes,
} from './facebookArchiveParser';
import { getRegisteredPlatforms } from './platforms/registry';
import {
  buildRebuildQueueFromEvents,
  computeRebuildCounts,
  computeRollingBudgetUsage,
  DEFAULT_EXEC_MS,
  emptyRebuildCounts,
  estimateRebuildEta,
} from './rebuildLogic';
import type {
  ActivityEvent,
  ActivityFilter,
  ActivityPage,
  ActivityStats,
  BridgeConfig,
  BrowserInfo,
  CaptionBackfillResult,
  DatabaseInfo,
  DeduplicateResult,
  DesktopPrefs,
  ExtensionDiagnostics,
  ImportRun,
  MissingXCaptionSummary,
  RebuildAccountState,
  RebuildActionType,
  RebuildItem,
  RebuildPacingPreset,
  RebuildPreview,
  RebuildRun,
  RebuildScope,
  RebuildState,
  XCaptionUpdate,
} from '../types/activity';

const IDB_NAME = 'xal_web_preview_db';
const IDB_VERSION = 1;
const STORE_ACTIVITIES = 'activities';
const STORE_IMPORTS = 'import_runs';
const STORE_META = 'meta';

const SEED_ACTIVITIES: ActivityEvent[] = [
  {
    id: 'evt_seed_01',
    platform: 'x',
    eventType: 'like',
    sourceOrigin: 'live_extension',
    accountUsername: 'local_archive',
    accountDisplayName: 'Local Archive',
    postId: '1874192011402190848',
    postUrl: 'https://x.com/sqlite/status/1874192011402190848',
    postText: 'Write-ahead logging with proper covering indexes keeps multi-hundred-thousand row local queries sub-millisecond.',
    postAuthorHandle: 'sqlite',
    postAuthorName: 'SQLite',
    targetUsername: null,
    targetDisplayName: null,
    targetUrl: null,
    activityAt: '2026-12-29T18:42:10.000Z',
    capturedAt: '2026-12-29T18:42:11.000Z',
    sourceBrowser: 'opera_gx',
    dedupeKey: 'live:like:1874192011402190848:seed1',
    rawMeta: JSON.stringify({ platform: 'x', hasMedia: true }),
  },
  {
    id: 'evt_seed_02',
    platform: 'x',
    eventType: 'bookmark',
    sourceOrigin: 'live_extension',
    accountUsername: 'local_archive',
    accountDisplayName: 'Local Archive',
    postId: '1874001122334455667',
    postUrl: 'https://x.com/tauriapps/status/1874001122334455667',
    postText: 'Tauri v2 ships single-binary Windows executables using WebView2 with native Rust IPC and zero external runtime.',
    postAuthorHandle: 'tauriapps',
    postAuthorName: 'Tauri',
    targetUsername: null,
    targetDisplayName: null,
    targetUrl: null,
    activityAt: '2026-12-29T15:18:04.000Z',
    capturedAt: '2026-12-29T15:18:05.000Z',
    sourceBrowser: 'opera_gx',
    dedupeKey: 'live:bookmark:1874001122334455667:seed2',
  },
  {
    id: 'evt_seed_03',
    platform: 'x',
    eventType: 'follow',
    sourceOrigin: 'live_extension',
    accountUsername: 'local_archive',
    accountDisplayName: 'Local Archive',
    postId: null,
    postUrl: null,
    postText: null,
    postAuthorHandle: null,
    postAuthorName: null,
    targetUsername: 'rustlang',
    targetDisplayName: 'Rust Language',
    targetUrl: 'https://x.com/rustlang',
    activityAt: '2026-12-28T21:05:44.000Z',
    capturedAt: '2026-12-28T21:05:45.000Z',
    sourceBrowser: 'chrome',
    dedupeKey: 'live:follow:rustlang:seed3',
  },
  {
    id: 'evt_seed_04',
    platform: 'x',
    eventType: 'unlike',
    sourceOrigin: 'live_extension',
    accountUsername: 'local_archive',
    accountDisplayName: 'Local Archive',
    postId: '1873800001112223334',
    postUrl: 'https://x.com/webplatform/status/1873800001112223334',
    postText: 'IndexedDB transactions persist across MV3 service worker termination and browser restarts.',
    postAuthorHandle: 'webplatform',
    postAuthorName: 'Web Platform',
    targetUsername: null,
    targetDisplayName: null,
    targetUrl: null,
    activityAt: '2026-12-28T11:30:00.000Z',
    capturedAt: '2026-12-28T11:30:01.000Z',
    sourceBrowser: 'opera_gx',
    dedupeKey: 'live:unlike:1873800001112223334:seed4',
  },
  {
    id: 'arch_like_1800000000000000001',
    platform: 'x',
    eventType: 'like',
    sourceOrigin: 'archive_import',
    accountUsername: 'local_archive',
    accountDisplayName: 'Local Archive',
    postId: '1800000000000000001',
    postUrl: 'https://x.com/archive_org/status/1800000000000000001',
    postText: 'Historical like imported from X archive (data/like.js). Archive exports omit the date you liked the post.',
    postAuthorHandle: 'archive_org',
    postAuthorName: null,
    targetUsername: null,
    targetDisplayName: null,
    targetUrl: null,
    activityAt: null,
    capturedAt: '2026-12-27T09:12:00.000Z',
    sourceBrowser: 'x_archive',
    dedupeKey: 'archive:like:post:1800000000000000001',
  },
  {
    id: 'arch_follow_1800000000000000002',
    platform: 'x',
    eventType: 'follow',
    sourceOrigin: 'archive_import',
    accountUsername: 'local_archive',
    accountDisplayName: 'Local Archive',
    postId: null,
    postUrl: null,
    postText: null,
    postAuthorHandle: null,
    postAuthorName: null,
    targetUsername: 'eff',
    targetDisplayName: null,
    targetUrl: 'https://x.com/eff',
    activityAt: null,
    capturedAt: '2026-12-27T09:12:00.000Z',
    sourceBrowser: 'x_archive',
    dedupeKey: 'archive:follow:user:eff',
  },
  {
    id: 'evt_seed_07',
    platform: 'bsky',
    eventType: 'like',
    sourceOrigin: 'live_extension',
    accountUsername: 'local.bsky.social',
    accountDisplayName: 'Local Archive',
    postId: '3lbk9q2z1w',
    postUrl: 'https://bsky.app/profile/atproto.com/post/3lbk9q2z1w',
    postText: 'AT Protocol repositories remain portable across PDS hosts cleanly.',
    postAuthorHandle: 'atproto.com',
    postAuthorName: 'AT Protocol',
    targetUsername: null,
    targetDisplayName: null,
    targetUrl: null,
    activityAt: '2026-12-29T14:10:00.000Z',
    capturedAt: '2026-12-29T14:10:01.000Z',
    sourceBrowser: 'opera_gx',
    dedupeKey: 'live:bsky:like:3lbk9q2z1w:seed7',
    rawMeta: JSON.stringify({
      platform: 'bsky',
      hasMedia: false,
      quotedPostUrl: 'https://bsky.app/profile/pfrazee.com/post/3l7x9q2a',
    }),
  },
  {
    id: 'evt_seed_08',
    platform: 'youtube',
    eventType: 'bookmark',
    sourceOrigin: 'live_extension',
    accountUsername: null,
    accountDisplayName: null,
    postId: 'dQw4w9WgXcQ',
    postUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    postText: 'SQLite FTS5 Virtual Tables & Prefix Token Indexing Deep Dive',
    postAuthorHandle: 'systemseng',
    postAuthorName: 'Systems Engineering',
    targetUsername: null,
    targetDisplayName: null,
    targetUrl: null,
    activityAt: '2026-12-28T20:15:00.000Z',
    capturedAt: '2026-12-28T20:15:01.000Z',
    sourceBrowser: 'chrome',
    dedupeKey: 'live:youtube:bookmark:dQw4w9WgXcQ:seed8',
    rawMeta: JSON.stringify({ platform: 'youtube', hasMedia: true }),
  },
  {
    id: 'evt_seed_09',
    platform: 'facebook',
    eventType: 'like',
    sourceOrigin: 'live_extension',
    accountUsername: null,
    accountDisplayName: null,
    postId: 'pfbid02MemorFbSeedExample1',
    postUrl: 'https://www.facebook.com/engineering/posts/pfbid02MemorFbSeedExample1',
    postText: 'Local-first social archives keep your reactions and saved posts searchable forever.',
    postAuthorHandle: 'engineering',
    postAuthorName: 'Meta Engineering',
    targetUsername: null,
    targetDisplayName: null,
    targetUrl: null,
    activityAt: '2026-12-30T08:40:00.000Z',
    capturedAt: '2026-12-30T08:40:01.000Z',
    sourceBrowser: 'opera_gx',
    dedupeKey: 'live:facebook:like:pfbid02MemorFbSeedExample1:seed9',
    rawMeta: JSON.stringify({
      platform: 'facebook',
      reactionType: 'love',
      targetKind: 'post',
      hasMedia: false,
    }),
  },
];

const SEED_IMPORT_RUNS: ImportRun[] = [
  {
    id: 'run_seed_01',
    archiveName: 'twitter-sample-archive.zip',
    startedAt: '2026-12-27T09:11:58.000Z',
    finishedAt: '2026-12-27T09:12:00.000Z',
    importedCount: 2,
    skippedCount: 0,
    duplicateCount: 0,
    errorCount: 0,
    status: 'completed',
    notes: 'Sample preview archive (data/like.js, data/following.js)',
  },
];

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_ACTIVITIES)) {
        db.createObjectStore(STORE_ACTIVITIES, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_IMPORTS)) {
        db.createObjectStore(STORE_IMPORTS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  });
  return dbPromise;
}

async function getMeta<T>(key: string): Promise<T | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readonly');
    const req = tx.objectStore(STORE_META).get(key);
    req.onsuccess = () => resolve(req.result ? (req.result.value as T) : null);
    req.onerror = () => reject(req.error);
  });
}

async function setMeta<T>(key: string, value: T): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_META, 'readwrite');
    tx.objectStore(STORE_META).put({ key, value });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function getAllFromStore<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

export async function ensureWebSeeded(): Promise<void> {
  const initializedV2 = await getMeta<boolean>('seeded_v2');
  if (initializedV2) return;
  const initializedV1 = await getMeta<boolean>('seeded_v1');

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_ACTIVITIES, STORE_IMPORTS, STORE_META], 'readwrite');
    const actStore = tx.objectStore(STORE_ACTIVITIES);
    const metaStore = tx.objectStore(STORE_META);

    if (initializedV1) {
      for (const ev of SEED_ACTIVITIES) {
        if (ev.id === 'evt_seed_01' || ev.id === 'evt_seed_07' || ev.id === 'evt_seed_08') {
          actStore.put(ev);
        }
      }
      metaStore.put({ key: 'seeded_v2', value: true });
    } else {
      for (const ev of SEED_ACTIVITIES) {
        actStore.put(ev);
      }
      const impStore = tx.objectStore(STORE_IMPORTS);
      for (const run of SEED_IMPORT_RUNS) {
        impStore.put(run);
      }
      metaStore.put({ key: 'seeded_v1', value: true });
      metaStore.put({ key: 'seeded_v2', value: true });
      metaStore.put({ key: 'last_sync_at', value: '2026-12-29T18:42:11.000Z' });
      metaStore.put({ key: 'last_browser', value: 'opera_gx' });
      metaStore.put({
        key: 'bridge_config',
        value: {
          port: 47832,
          secret: 'web-preview-generate-on-desktop',
          allowedExtensionIds: [],
          autoStartBridge: true,
          extensionDirPath: '%LOCALAPPDATA%\\Memor\\extension',
        } satisfies BridgeConfig,
      });
      metaStore.put({
        key: 'desktop_prefs',
        value: {
          minimizeToTray: true,
          launchOnStartup: false,
        } satisfies DesktopPrefs,
      });
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function webGetStats(): Promise<ActivityStats> {
  await ensureWebSeeded();
  const [events, lastSyncAt, lastBrowser] = await Promise.all([
    getAllFromStore<ActivityEvent>(STORE_ACTIVITIES),
    getMeta<string>('last_sync_at'),
    getMeta<string>('last_browser'),
  ]);
  return computeActivityStats(events, 0, lastSyncAt, lastBrowser);
}

export async function webQueryActivities(filter: ActivityFilter): Promise<ActivityPage> {
  await ensureWebSeeded();
  const events = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  return filterAndPaginateActivities(events, filter);
}

export async function webDeleteActivities(ids: string[]): Promise<ActivityEvent[]> {
  await ensureWebSeeded();
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ACTIVITIES, 'readwrite');
    const store = tx.objectStore(STORE_ACTIVITIES);
    const removed: ActivityEvent[] = [];
    for (const id of new Set(ids)) {
      const request = store.get(id);
      request.onsuccess = () => {
        if (!request.result) return;
        removed.push(request.result);
        store.delete(id);
      };
    }
    tx.oncomplete = () => resolve(removed);
    tx.onabort = () => reject(tx.error || new Error('Could not delete the selected records.'));
  });
}

export async function webUndoActivityDeletion(events: ActivityEvent[]): Promise<number> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_ACTIVITIES, 'readwrite');
    const store = tx.objectStore(STORE_ACTIVITIES);
    const request = store.getAll();
    let restored = 0;
    request.onsuccess = () => {
      const { inserted } = deduplicateActivities(request.result, events);
      for (const event of inserted) store.add(event);
      restored = inserted.length;
    };
    tx.oncomplete = () => resolve(restored);
    tx.onabort = () => reject(tx.error || new Error('Could not undo the deletion.'));
  });
}

export async function webDeduplicateAllActivities(): Promise<DeduplicateResult> {
  await ensureWebSeeded();
  const events = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  const { enriched, deletedIds, result } = deduplicateDatabaseRecords(events);
  if (deletedIds.length > 0 || enriched.length > 0) {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ACTIVITIES, 'readwrite');
      const store = tx.objectStore(STORE_ACTIVITIES);
      for (const ev of enriched) {
        store.put(ev);
      }
      for (const id of deletedIds) {
        store.delete(id);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  return result;
}

export async function webGetMissingXCaptionSummary(): Promise<MissingXCaptionSummary> {
  await ensureWebSeeded();
  const [events, requested] = await Promise.all([
    getAllFromStore<ActivityEvent>(STORE_ACTIVITIES),
    getMeta<boolean>('x_caption_backfill_requested'),
  ]);
  const summary = extractMissingXCaptionSummary(events, 50, Boolean(requested));
  return {
    ...summary,
    backfillStatus: {
      state: summary.backfillRequested ? 'queued' : 'idle',
      message: summary.backfillRequested
        ? `Waiting for Memor Sight to process ${summary.uniquePostsCount} unique post(s) (${summary.missingRows} row(s))...`
        : '',
      checkedPosts: 0,
      totalPosts: summary.uniquePostsCount,
      resolvedPosts: 0,
      updatedRows: 0,
      skippedPosts: 0,
      extensionVersion: null,
      lastExtensionPollAt: null,
      updatedAt: null,
      error: null,
    },
  };
}

export async function webRequestXCaptionBackfill(): Promise<MissingXCaptionSummary> {
  await ensureWebSeeded();
  const events = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  const summary = extractMissingXCaptionSummary(events, 50, false);
  const nextRequested = summary.uniquePostsCount > 0;
  await setMeta('x_caption_backfill_requested', nextRequested);
  return {
    ...summary,
    backfillRequested: nextRequested,
    backfillStatus: {
      state: nextRequested ? 'queued' : 'idle',
      message: nextRequested
        ? `Waiting for Memor Sight to process ${summary.uniquePostsCount} unique post(s) (${summary.missingRows} row(s))...`
        : '',
      checkedPosts: 0,
      totalPosts: summary.uniquePostsCount,
      resolvedPosts: 0,
      updatedRows: 0,
      skippedPosts: 0,
      extensionVersion: null,
      lastExtensionPollAt: null,
      updatedAt: new Date().toISOString(),
      error: null,
    },
  };
}

export async function webClearXCaptionBackfillRequest(): Promise<void> {
  await setMeta('x_caption_backfill_requested', false);
}

export async function webApplyXCaptionUpdates(
  updates: XCaptionUpdate[]
): Promise<CaptionBackfillResult> {
  await ensureWebSeeded();
  const events = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  const applied = applyXCaptionUpdatesInMemory(events, updates);
  if (applied.updatedEvents.length > 0) {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_ACTIVITIES, 'readwrite');
      const store = tx.objectStore(STORE_ACTIVITIES);
      for (const ev of applied.updatedEvents) {
        store.put(ev);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  const latest = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  const remaining = extractMissingXCaptionSummary(latest, 0, false);
  if (remaining.uniquePostsCount === 0) {
    await setMeta('x_caption_backfill_requested', false);
  }
  return {
    updatedRows: applied.updatedRows,
    matchedPosts: applied.matchedPosts,
    skippedPosts: applied.skippedPosts,
    missingRows: remaining.missingRows,
    uniquePostsCount: remaining.uniquePostsCount,
  };
}

export async function webImportFiles(
  files: Array<{ name: string; bytes: Uint8Array }>
): Promise<ImportRun> {
  await ensureWebSeeded();
  const startedAt = new Date().toISOString();
  const existing = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  let collected: ActivityEvent[] = [];
  let skippedCount = 0;
  let errorCount = 0;
  const notes: string[] = [];

  for (const file of files) {
    if (file.name.toLowerCase().endsWith('.zip')) {
      try {
        const discord = parseDiscordArchiveZipBytes(file.bytes, startedAt);
        if (discord.detectedFiles.length || discord.errors.length) {
          collected = collected.concat(discord.events);
          skippedCount += discord.skippedCount;
          errorCount += discord.errorCount;
          notes.push(...discord.detectedFiles.map((name) => `Parsed ${name} (Discord)`), ...discord.errors);
          continue;
        }
        const xRes = parseXArchiveZipBytes(file.bytes, startedAt);
        const fbRes = parseFacebookArchiveZipBytes(file.bytes, startedAt);
        collected = collected.concat(xRes.events, fbRes.events);
        skippedCount += xRes.skippedCount + fbRes.skippedCount;
        errorCount += xRes.errorCount + fbRes.errorCount;
        const allDetected = [...xRes.detectedFiles, ...fbRes.detectedFiles];
        if (allDetected.length > 0) {
          notes.push(`Files: ${allDetected.join(', ')}`);
        } else {
          notes.push('No supported X, Facebook, or Discord archive files found in ZIP');
        }
        const allErrors = [...xRes.errors, ...fbRes.errors];
        if (allErrors.length > 0) {
          notes.push(...allErrors);
        }
      } catch (err) {
        errorCount++;
        notes.push(`${file.name}: ${err instanceof Error ? err.message : 'ZIP error'}`);
      }
    } else {
      try {
        const text = new TextDecoder().decode(file.bytes);
        const fbKind = classifyFacebookArchiveFileName(file.name);
        const fbRes = fbKind || file.name.toLowerCase().endsWith('.json')
          ? parseFacebookArchiveFileEntry(file.name, text, startedAt)
          : { events: [], skipped: 0 };

        if (fbRes.events.length > 0 || fbRes.skipped > 0 || fbKind) {
          collected = collected.concat(fbRes.events);
          skippedCount += fbRes.skipped;
          notes.push(`Parsed ${file.name} (Facebook)`);
        } else {
          const matchedAdapter = getRegisteredPlatforms().find(
            (p) =>
              p.id !== 'facebook' &&
              p.archiveParser?.canHandleEntry(file.name) &&
              p.archiveParser?.parseFileEntry
          );
          const res = matchedAdapter?.archiveParser?.parseFileEntry
            ? matchedAdapter.archiveParser.parseFileEntry(file.name, text, startedAt)
            : parseArchiveFileEntry(file.name, text, startedAt);
          collected = collected.concat(res.events);
          skippedCount += res.skipped;
          notes.push(`Parsed ${file.name}`);
        }
      } catch (err) {
        errorCount++;
        notes.push(`${file.name}: ${err instanceof Error ? err.message : 'Parse error'}`);
      }
    }
  }

  const { inserted, enriched, duplicateCount } = deduplicateActivities(existing, collected);

  const db = await openDb();
  const run: ImportRun = {
    id: `run_${Date.now()}`,
    archiveName: files.map((f) => f.name).join(', '),
    startedAt,
    finishedAt: new Date().toISOString(),
    importedCount: inserted.length,
    skippedCount,
    duplicateCount,
    errorCount,
    status: errorCount > 0 && inserted.length === 0 ? 'failed' : 'completed',
    notes: notes.join(' | ') || null,
  };

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_ACTIVITIES, STORE_IMPORTS], 'readwrite');
    const actStore = tx.objectStore(STORE_ACTIVITIES);
    for (const ev of inserted) {
      actStore.put(ev);
    }
    for (const ev of enriched) {
      actStore.put(ev);
    }
    tx.objectStore(STORE_IMPORTS).put(run);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return run;
}

export async function webImportSampleArchive(): Promise<ImportRun> {
  const sampleZip = zipSync({
    'data/account.js': strToU8(
      'window.YTD.account.part0 = [{"account":{"username":"local_archive","accountDisplayName":"Local Archive"}}]'
    ),
    'data/like.js': strToU8(
      `window.YTD.like.part0 = [
        {"like":{"tweetId":"1871112223334445556","fullText":"Design systems built on zero-radius monochrome clarity age gracefully.","expandedUrl":"https://x.com/design_notes/status/1871112223334445556"}},
        {"like":{"tweetId":"1872223334445556667","fullText":"Keep your own archive of every post you valued.","expandedUrl":"https://x.com/localfirstweb/status/1872223334445556667"}}
      ]`
    ),
    'data/following.js': strToU8(
      `window.YTD.following.part0 = [
        {"following":{"accountId":"10203040","screenName":"sqlite","userLink":"https://x.com/sqlite"}},
        {"following":{"accountId":"50607080","screenName":"tauriapps","userLink":"https://x.com/tauriapps"}}
      ]`
    ),
    'data/bookmarks.json': strToU8(
      `[
        {"tweetId":"1873334445556667778","authorHandle":"mozilla","text":"Manifest V3 service worker persistence patterns with IndexedDB."}
      ]`
    ),
  });
  return webImportFiles([{ name: 'x-archive-sample-2026.zip', bytes: sampleZip }]);
}

export async function webGetImportRuns(): Promise<ImportRun[]> {
  await ensureWebSeeded();
  const runs = await getAllFromStore<ImportRun>(STORE_IMPORTS);
  return runs.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

export async function webExportActivities(
  format: 'json' | 'csv',
  filter?: ActivityFilter
): Promise<string> {
  await ensureWebSeeded();
  const all = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  const subset = filter
    ? filterAndPaginateActivities(all, { ...filter, page: 1, pageSize: all.length || 1 }).items
    : all;
  return format === 'csv' ? serializeActivitiesToCsv(subset) : serializeActivitiesToJson(subset);
}

export async function webRestoreFromJsonBackup(rawJson: string): Promise<{ restored: number; duplicates: number }> {
  await ensureWebSeeded();
  const parsed = JSON.parse(rawJson) as { activities?: ActivityEvent[] } | ActivityEvent[];
  const incoming = Array.isArray(parsed) ? parsed : Array.isArray(parsed.activities) ? parsed.activities : [];
  const existing = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  const { inserted, duplicateCount } = deduplicateActivities(existing, incoming);

  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_ACTIVITIES, 'readwrite');
    const store = tx.objectStore(STORE_ACTIVITIES);
    for (const ev of inserted) {
      if (ev.id && ev.eventType && ev.dedupeKey) {
        store.put(ev);
      }
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });

  return { restored: inserted.length, duplicates: duplicateCount };
}

export async function webGetDatabaseInfo(): Promise<DatabaseInfo> {
  await ensureWebSeeded();
  const events = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  const lastBackupAt = await getMeta<string>('last_backup_at');
  const approxSize = new Blob([JSON.stringify(events)]).size;
  return {
    dbPath: 'Browser IndexedDB (Web Preview — Desktop uses SQLite at %LOCALAPPDATA%\\Memor\\activity.db)',
    sizeBytes: approxSize,
    totalRows: events.length,
    integrityOk: true,
    integrityMessage: 'IndexedDB object stores verified (Web Preview)',
    journalMode: 'IndexedDB',
    lastBackupAt,
  };
}

export async function webMarkBackupNow(): Promise<void> {
  await setMeta('last_backup_at', new Date().toISOString());
}

export async function webResetPreviewData(clearOnly = false): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction([STORE_ACTIVITIES, STORE_IMPORTS, STORE_META], 'readwrite');
    tx.objectStore(STORE_ACTIVITIES).clear();
    tx.objectStore(STORE_IMPORTS).clear();
    tx.objectStore(STORE_META).put({ key: 'seeded_v1', value: clearOnly });
    tx.objectStore(STORE_META).put({ key: 'seeded_v2', value: clearOnly });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  if (!clearOnly) {
    await ensureWebSeeded();
  }
}

export async function webGetBridgeConfig(): Promise<BridgeConfig> {
  await ensureWebSeeded();
  const cfg = await getMeta<BridgeConfig>('bridge_config');
  return (
    cfg ?? {
      port: 47832,
      secret: 'web-preview-generate-on-desktop',
      allowedExtensionIds: [],
      autoStartBridge: true,
      extensionDirPath: '%LOCALAPPDATA%\\Memor\\extension',
    }
  );
}

export async function webUpdateBridgeConfig(partial: Partial<BridgeConfig>): Promise<BridgeConfig> {
  if (partial.port !== undefined) {
    if (!Number.isInteger(partial.port) || partial.port < 1024 || partial.port > 65535) {
      throw new Error('Bridge port must be between 1024 and 65535.');
    }
  }
  const current = await webGetBridgeConfig();
  const next = { ...current, ...partial };
  await setMeta('bridge_config', next);
  return next;
}

export async function webGetDesktopPrefs(): Promise<DesktopPrefs> {
  await ensureWebSeeded();
  const prefs = await getMeta<DesktopPrefs>('desktop_prefs');
  return (
    prefs ?? {
      minimizeToTray: true,
      launchOnStartup: false,
    }
  );
}

export async function webUpdateDesktopPrefs(partial: Partial<DesktopPrefs>): Promise<DesktopPrefs> {
  const current = await webGetDesktopPrefs();
  const next = { ...current, ...partial };
  await setMeta('desktop_prefs', next);
  return next;
}

export function webGetBrowsers(): BrowserInfo[] {
  return [
    {
      id: 'opera_gx',
      name: 'Opera GX',
      priority: 1,
      supportTier: 'primary',
      installed: false,
      running: false,
      extensionInstalled: false,
      executablePath: null,
      extensionsUrl: 'opera://extensions',
      notes: 'Primary target. Native Windows browser detection runs inside Memor.exe.',
    },
    {
      id: 'opera',
      name: 'Opera',
      priority: 2,
      supportTier: 'supported',
      installed: false,
      running: false,
      extensionInstalled: false,
      executablePath: null,
      extensionsUrl: 'opera://extensions',
      notes: 'Supported Chromium MV3 target.',
    },
    {
      id: 'chrome',
      name: 'Google Chrome',
      priority: 3,
      supportTier: 'supported',
      installed: false,
      running: false,
      extensionInstalled: false,
      executablePath: null,
      extensionsUrl: 'chrome://extensions',
      notes: 'Supported Chromium MV3 target.',
    },
    {
      id: 'edge',
      name: 'Microsoft Edge',
      priority: 4,
      supportTier: 'supported',
      installed: false,
      running: false,
      extensionInstalled: false,
      executablePath: null,
      extensionsUrl: 'edge://extensions',
      notes: 'Supported Chromium MV3 target.',
    },
    {
      id: 'firefox',
      name: 'Mozilla Firefox',
      priority: 5,
      supportTier: 'experimental',
      installed: false,
      running: false,
      extensionInstalled: false,
      executablePath: null,
      extensionsUrl: 'about:debugging#/runtime/this-firefox',
      notes: 'Extensible detection slot. Claim compatibility only after desktop Firefox verification.',
    },
  ];
}

export async function webGetExtensionDiagnostics(): Promise<ExtensionDiagnostics> {
  const cfg = await webGetBridgeConfig();
  const lastSyncAt = await getMeta<string>('last_sync_at');
  const lastBrowser = await getMeta<string>('last_browser');
  return {
    bridgePort: cfg.port,
    bridgeListening: false,
    lastSyncAt,
    lastBrowser,
    lastExtensionId: null,
    pendingQueueCount: 0,
    extensionDirPath: cfg.extensionDirPath,
    selectorHealth: 'unknown',
    signals: [
      { signal: 'Like / Unlike (data-testid & aria-label)', matchedCount: 0, lastSeenAt: null, healthy: true },
      { signal: 'Bookmark / Remove (data-testid & aria-label)', matchedCount: 0, lastSeenAt: null, healthy: true },
      { signal: 'Follow / Subscribe (state flip observer)', matchedCount: 0, lastSeenAt: null, healthy: true },
      { signal: 'YouTube Dislikes & Comments (video/comment observer)', matchedCount: 0, lastSeenAt: null, healthy: true },
      { signal: 'Facebook Reactions, Saved, Follows & Comments', matchedCount: 0, lastSeenAt: null, healthy: true },
    ],
    warnings: [
      'Running in Web Preview mode. Start Memor.exe on Windows to run the authenticated localhost bridge (127.0.0.1).',
    ],
  };
}

function buildVerifiedTimestampsMap(items: RebuildItem[]): Record<RebuildActionType, number[]> {
  const map: Record<RebuildActionType, number[]> = { follow: [], bookmark: [], like: [] };
  for (const item of items) {
    if (item.status === 'completed' && item.verifiedAt) {
      const ts = Date.parse(item.verifiedAt);
      if (!Number.isNaN(ts)) {
        map[item.actionType].push(ts);
      }
    }
  }
  return map;
}

function assembleWebRebuildState(
  run: RebuildRun | null,
  items: RebuildItem[],
  account: RebuildAccountState
): RebuildState {
  const nowMs = Date.now();
  const preset: RebuildPacingPreset = run?.pacingPreset || 'standard';
  const ignoreGuardrails = run ? run.ignoreRateLimitGuardrails : false;
  const counts = computeRebuildCounts(items);
  const timestamps = buildVerifiedTimestampsMap(items);
  const budget = computeRollingBudgetUsage(timestamps, nowMs, preset);
  const remainingActionTypes = items
    .filter((i) => i.status === 'pending' || i.status === 'attempting')
    .map((i) => i.actionType);
  const eta = estimateRebuildEta({
    remainingActionTypes,
    verifiedTimestampsByType: timestamps,
    preset,
    ignoreRateLimitGuardrails: ignoreGuardrails,
    nowMs,
    avgFollowMs: run?.avgFollowMs ?? DEFAULT_EXEC_MS.follow,
    avgPostMs: run?.avgPostMs ?? DEFAULT_EXEC_MS.post,
  });
  const rebuildRequested = Boolean(run && (run.status === 'running' || run.status === 'cooling_down'));
  return {
    run,
    counts,
    items,
    eta,
    budget,
    account,
    rebuildRequested,
    accountCheckRequested: false,
  };
}

export async function webBuildRebuildPreview(
  scope: RebuildScope,
  pacingPreset: RebuildPacingPreset = 'standard',
  ignoreRateLimitGuardrails = false
): Promise<RebuildPreview> {
  await ensureWebSeeded();
  const events = await getAllFromStore<ActivityEvent>(STORE_ACTIVITIES);
  return buildRebuildQueueFromEvents(events, scope, pacingPreset, ignoreRateLimitGuardrails, Date.now());
}

export async function webGetRebuildState(runId?: string): Promise<RebuildState> {
  await ensureWebSeeded();
  const [run, items, account] = await Promise.all([
    getMeta<RebuildRun>('rebuild_run'),
    getMeta<RebuildItem[]>('rebuild_items'),
    getMeta<RebuildAccountState>('rebuild_account'),
  ]);
  const safeAccount: RebuildAccountState = account ?? {
    handle: null,
    checkedAt: null,
    extensionVersion: null,
    error: 'Web Preview cannot connect to Memor Sight. Run Memor.exe on Windows to check your signed-in X account.',
  };
  if (!run || (runId && run.id !== runId)) {
    return assembleWebRebuildState(null, [], safeAccount);
  }
  return assembleWebRebuildState(run, Array.isArray(items) ? items : [], safeAccount);
}

export async function webStartRebuild(
  scope: RebuildScope,
  destinationHandle: string,
  pacingPreset: RebuildPacingPreset,
  ignoreRateLimitGuardrails: boolean
): Promise<RebuildState> {
  await ensureWebSeeded();
  const cleanHandle = destinationHandle.trim().replace(/^@+/, '').toLowerCase();
  if (!cleanHandle) {
    throw new Error('Destination X handle is required.');
  }
  const preview = await webBuildRebuildPreview(scope, pacingPreset, ignoreRateLimitGuardrails);
  if (preview.items.length === 0) {
    throw new Error('No X actions match the current scope.');
  }
  const nowIso = new Date().toISOString();
  const runId = `rebuild_${Date.now()}`;
  const run: RebuildRun = {
    id: runId,
    status: 'running',
    destinationHandle: cleanHandle,
    pacingPreset,
    ignoreRateLimitGuardrails,
    scope,
    pauseReason: null,
    pauseDetail: null,
    nextAllowedAt: null,
    avgFollowMs: DEFAULT_EXEC_MS.follow,
    avgPostMs: DEFAULT_EXEC_MS.post,
    createdAt: nowIso,
    updatedAt: nowIso,
    completedAt: null,
  };
  const items: RebuildItem[] = preview.items.map((item, idx) => ({
    ...item,
    id: `${runId}_item_${idx + 1}`,
    runId,
  }));
  await Promise.all([setMeta('rebuild_run', run), setMeta('rebuild_items', items)]);
  return webGetRebuildState(runId);
}

export async function webPauseRebuild(runId: string): Promise<RebuildState> {
  const current = await webGetRebuildState(runId);
  if (!current.run) return current;
  const updated: RebuildRun = {
    ...current.run,
    status: 'paused',
    pauseReason: 'user_paused',
    pauseDetail: 'Paused by user.',
    nextAllowedAt: null,
    updatedAt: new Date().toISOString(),
  };
  await setMeta('rebuild_run', updated);
  return assembleWebRebuildState(updated, current.items, current.account);
}

export async function webResumeRebuild(runId: string): Promise<RebuildState> {
  const current = await webGetRebuildState(runId);
  if (!current.run) return current;
  const updated: RebuildRun = {
    ...current.run,
    status: 'running',
    pauseReason: null,
    pauseDetail: null,
    nextAllowedAt: null,
    updatedAt: new Date().toISOString(),
  };
  await setMeta('rebuild_run', updated);
  return assembleWebRebuildState(updated, current.items, current.account);
}

export async function webCancelRebuild(runId: string): Promise<RebuildState> {
  const current = await webGetRebuildState(runId);
  if (!current.run) return current;
  const updated: RebuildRun = {
    ...current.run,
    status: 'cancelled',
    pauseReason: 'user_cancelled',
    pauseDetail: 'Cancelled by user.',
    nextAllowedAt: null,
    updatedAt: new Date().toISOString(),
  };
  await setMeta('rebuild_run', updated);
  return assembleWebRebuildState(updated, current.items, current.account);
}

export async function webUpdateRebuildOptions(
  runId: string,
  patch: { ignoreRateLimitGuardrails?: boolean; pacingPreset?: RebuildPacingPreset }
): Promise<RebuildState> {
  const current = await webGetRebuildState(runId);
  if (!current.run) return current;
  const nextIgnore =
    patch.ignoreRateLimitGuardrails !== undefined
      ? patch.ignoreRateLimitGuardrails
      : current.run.ignoreRateLimitGuardrails;
  const nextPreset = patch.pacingPreset ?? current.run.pacingPreset;
  const nextStatus =
    nextIgnore && current.run.status === 'cooling_down' ? 'running' : current.run.status;
  const updated: RebuildRun = {
    ...current.run,
    ignoreRateLimitGuardrails: nextIgnore,
    pacingPreset: nextPreset,
    status: nextStatus,
    nextAllowedAt: nextIgnore ? null : current.run.nextAllowedAt,
    updatedAt: new Date().toISOString(),
  };
  await setMeta('rebuild_run', updated);
  return assembleWebRebuildState(updated, current.items, current.account);
}

export async function webRetryRebuildItem(runId: string, itemId: string): Promise<RebuildState> {
  const current = await webGetRebuildState(runId);
  if (!current.run) return current;
  const nowIso = new Date().toISOString();
  let found = false;
  const nextItems = current.items.map((item) => {
    if (item.id !== itemId) return item;
    found = true;
    return {
      ...item,
      status: 'pending' as const,
      attemptCount: 0,
      lastError: null,
      verifiedAt: null,
      updatedAt: nowIso,
    };
  });
  if (!found) {
    throw new Error('Rebuild item not found.');
  }
  const reopen = current.run.status === 'completed';
  const nextRun: RebuildRun = {
    ...current.run,
    status: reopen ? 'paused' : current.run.status,
    pauseReason: reopen ? 'user_paused' : current.run.pauseReason,
    pauseDetail: reopen ? 'Item queued for retry; click Resume.' : current.run.pauseDetail,
    updatedAt: nowIso,
  };
  await Promise.all([setMeta('rebuild_run', nextRun), setMeta('rebuild_items', nextItems)]);
  return assembleWebRebuildState(nextRun, nextItems, current.account);
}

export async function webSkipRebuildItem(runId: string, itemId: string): Promise<RebuildState> {
  const current = await webGetRebuildState(runId);
  if (!current.run) return current;
  const nowIso = new Date().toISOString();
  let found = false;
  const nextItems = current.items.map((item) => {
    if (item.id !== itemId) return item;
    found = true;
    return {
      ...item,
      status: 'skipped' as const,
      lastError: 'Skipped manually by user.',
      updatedAt: nowIso,
    };
  });
  if (!found) {
    throw new Error('Rebuild item not found.');
  }
  const nextRun: RebuildRun = { ...current.run, updatedAt: nowIso };
  await Promise.all([setMeta('rebuild_run', nextRun), setMeta('rebuild_items', nextItems)]);
  return assembleWebRebuildState(nextRun, nextItems, current.account);
}

export async function webRetryFailedRebuildItems(runId: string): Promise<RebuildState> {
  const current = await webGetRebuildState(runId);
  if (!current.run) return current;
  const nowIso = new Date().toISOString();
  let changed = 0;
  const nextItems = current.items.map((item) => {
    if (item.status !== 'failed') return item;
    changed += 1;
    return {
      ...item,
      status: 'pending' as const,
      attemptCount: 0,
      lastError: null,
      verifiedAt: null,
      updatedAt: nowIso,
    };
  });
  if (changed === 0) return current;
  const reopen = current.run.status === 'completed';
  const replaceMaxRetry = current.run.status === 'paused' && current.run.pauseReason === 'max_retries';
  const nextRun: RebuildRun = {
    ...current.run,
    status: reopen ? 'paused' : current.run.status,
    pauseReason: reopen || replaceMaxRetry ? 'user_paused' : current.run.pauseReason,
    pauseDetail:
      reopen || replaceMaxRetry
        ? `Queued ${changed} failed item(s) for retry; click Resume.`
        : current.run.pauseDetail,
    updatedAt: nowIso,
  };
  await Promise.all([setMeta('rebuild_run', nextRun), setMeta('rebuild_items', nextItems)]);
  return assembleWebRebuildState(nextRun, nextItems, current.account);
}

export async function webRequestXAccountCheck(): Promise<RebuildState> {
  const account: RebuildAccountState = {
    handle: null,
    checkedAt: new Date().toISOString(),
    extensionVersion: null,
    error: 'Web Preview cannot connect to Memor Sight. Run Memor.exe on Windows to check your signed-in X account.',
  };
  await setMeta('rebuild_account', account);
  const current = await webGetRebuildState();
  return {
    ...current,
    account,
    accountCheckRequested: false,
    counts: current.counts || emptyRebuildCounts(),
  };
}
