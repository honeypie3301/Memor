/**
 * Pure synchronization cycle coordinator used by serviceWorker.js and unit tests.
 * Ensures unacknowledged events are never deleted and exact pending counts are reported.
 */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchWithRetry(fetchFn, url, init, attempts = 2) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetchFn(url, init);
    } catch (err) {
      lastErr = err;
      if (i + 1 < attempts) {
        await sleep(180);
      }
    }
  }
  throw lastErr;
}

export async function executeSyncCycle({
  config,
  browser,
  extensionId,
  getPendingBatch,
  getPendingCount,
  acknowledgeEvents,
  updateBadge,
  saveStorage,
  fetchFn = fetch,
  refreshConfigFn = null,
  extensionVersion = null,
}) {
  const initialPending = await getPendingCount();
  await updateBadge(initialPending);

  let activeConfig = config;
  if (!activeConfig.bridgeSecret && typeof refreshConfigFn === 'function') {
    const refreshed = await refreshConfigFn().catch(() => null);
    if (refreshed?.bridgeSecret) {
      activeConfig = refreshed;
    }
  }

  if (!activeConfig.bridgeSecret) {
    await saveStorage({
      lastSyncStatus: 'unpaired',
      lastError: 'Bridge pairing secret is not configured in extension popup.',
      pendingCount: initialPending,
    });
    return { ok: false, reason: 'missing_secret', pendingCount: initialPending };
  }

  let baseUrl = `http://127.0.0.1:${activeConfig.bridgePort}`;

  const reportPendingToDesktop = async (remainingCount) => {
    try {
      await fetchFn(`${baseUrl}/api/v1/queue-status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-XAL-Secret': activeConfig.bridgeSecret,
        },
        body: JSON.stringify({
          browser,
          extensionId,
          pendingCount: remainingCount,
        }),
      });
    } catch {
      // Desktop may be offline; queue retains events safely
    }
  };

  const fetchWithAuthRefresh = async (path, init) => {
    let resp = await fetchWithRetry(fetchFn, `${baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.headers || {}),
        'X-XAL-Secret': activeConfig.bridgeSecret,
      },
    });
    if (resp.status === 401 && typeof refreshConfigFn === 'function') {
      const refreshed = await refreshConfigFn().catch(() => null);
      if (refreshed?.bridgeSecret && refreshed.bridgeSecret !== activeConfig.bridgeSecret) {
        activeConfig = refreshed;
        baseUrl = `http://127.0.0.1:${activeConfig.bridgePort}`;
        resp = await fetchWithRetry(fetchFn, `${baseUrl}${path}`, {
          ...init,
          headers: {
            ...(init.headers || {}),
            'X-XAL-Secret': activeConfig.bridgeSecret,
          },
        });
      }
    }
    return resp;
  };

  try {
    if (initialPending === 0) {
      const versionParam = extensionVersion ? `&v=${encodeURIComponent(extensionVersion)}` : '';
      const healthResp = await fetchWithAuthRefresh(`/api/v1/health?pendingCount=0${versionParam}`, {
        method: 'GET',
      });
      if (!healthResp.ok) {
        throw new Error(`Bridge health check HTTP ${healthResp.status}`);
      }
      const healthJson = await healthResp.json().catch(() => null);
      const backfillRequested = Boolean(healthJson?.backfillRequested);
      const rebuildRequested = Boolean(healthJson?.rebuildRequested);
      const accountCheckRequested = Boolean(healthJson?.accountCheckRequested);
      const now = new Date().toISOString();
      await saveStorage({
        lastSyncStatus: 'connected',
        lastError: null,
        lastHealthAt: now,
        pendingCount: 0,
      });
      return { ok: true, synced: 0, pendingCount: 0, backfillRequested, rebuildRequested, accountCheckRequested };
    }

    let totalAcked = 0;
    let interrupted = false;
    let batchBackfillRequested = false;
    let batchRebuildRequested = false;
    let batchAccountCheckRequested = false;

    while (true) {
      const currentTotal = await getPendingCount();
      if (currentTotal === 0) break;

      const batch = await getPendingBatch(100);
      if (batch.length === 0) break;

      const resp = await fetchWithAuthRefresh('/api/v1/events/batch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          browser,
          extensionId,
          ...(extensionVersion ? { extensionVersion } : {}),
          pendingTotalBeforeBatch: currentTotal,
          events: batch,
        }),
      });

      if (!resp.ok) {
        throw new Error(`Desktop bridge returned HTTP ${resp.status}`);
      }

      const result = await resp.json();
      if (result?.backfillRequested) {
        batchBackfillRequested = true;
      }
      if (result?.rebuildRequested) {
        batchRebuildRequested = true;
      }
      if (result?.accountCheckRequested) {
        batchAccountCheckRequested = true;
      }
      const confirmedIds = [
        ...(Array.isArray(result.ackIds) ? result.ackIds : []),
        ...(Array.isArray(result.duplicateIds) ? result.duplicateIds : []),
      ];

      if (confirmedIds.length > 0) {
        await acknowledgeEvents(confirmedIds);
        totalAcked += confirmedIds.length;
      }

      const afterBatchRemaining = await getPendingCount();
      await updateBadge(afterBatchRemaining);

      if (confirmedIds.length < batch.length) {
        interrupted = true;
        break;
      }
    }

    const remaining = await getPendingCount();
    await updateBadge(remaining);
    await reportPendingToDesktop(remaining);

    const now = new Date().toISOString();
    await saveStorage({
      lastSyncAt: now,
      lastSyncStatus: interrupted ? 'partial' : 'connected',
      lastError: interrupted ? 'The desktop did not accept some records. They are still queued. Check that Memor and Memor Sight are up to date.' : null,
      pendingCount: remaining,
    });

    return {
      ok: !interrupted,
      synced: totalAcked,
      pendingCount: remaining,
      backfillRequested: batchBackfillRequested,
      rebuildRequested: batchRebuildRequested,
      accountCheckRequested: batchAccountCheckRequested,
    };
  } catch (err) {
    const remaining = await getPendingCount().catch(() => initialPending);
    await updateBadge(remaining);
    await reportPendingToDesktop(remaining);
    const message = err instanceof Error ? err.message : 'Desktop bridge unreachable';
    await saveStorage({
      lastSyncStatus: 'offline',
      lastError: message,
      pendingCount: remaining,
    });
    return {
      ok: false,
      reason: 'bridge_unreachable',
      error: message,
      pendingCount: remaining,
    };
  }
}
