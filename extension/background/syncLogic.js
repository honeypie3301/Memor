/**
 * Pure synchronization cycle coordinator used by serviceWorker.js and unit tests.
 * Ensures unacknowledged events are never deleted and exact pending counts are reported.
 */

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
}) {
  const initialPending = await getPendingCount();
  await updateBadge(initialPending);

  if (!config.bridgeSecret) {
    await saveStorage({
      lastSyncStatus: 'unpaired',
      lastError: 'Bridge pairing secret is not configured in extension popup.',
      pendingCount: initialPending,
    });
    return { ok: false, reason: 'missing_secret', pendingCount: initialPending };
  }

  const baseUrl = `http://127.0.0.1:${config.bridgePort}`;

  const reportPendingToDesktop = async (remainingCount) => {
    try {
      await fetchFn(`${baseUrl}/api/v1/queue-status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-XAL-Secret': config.bridgeSecret,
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

  try {
    if (initialPending === 0) {
      const healthResp = await fetchFn(`${baseUrl}/api/v1/health?pendingCount=0`, {
        method: 'GET',
        headers: {
          'X-XAL-Secret': config.bridgeSecret,
        },
      });
      if (!healthResp.ok) {
        throw new Error(`Bridge health check HTTP ${healthResp.status}`);
      }
      const now = new Date().toISOString();
      await saveStorage({
        lastSyncStatus: 'connected',
        lastError: null,
        lastHealthAt: now,
        pendingCount: 0,
      });
      return { ok: true, synced: 0, pendingCount: 0 };
    }

    let totalAcked = 0;
    let interrupted = false;

    while (true) {
      const currentTotal = await getPendingCount();
      if (currentTotal === 0) break;

      const batch = await getPendingBatch(100);
      if (batch.length === 0) break;

      const resp = await fetchFn(`${baseUrl}/api/v1/events/batch`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-XAL-Secret': config.bridgeSecret,
        },
        body: JSON.stringify({
          browser,
          extensionId,
          pendingTotalBeforeBatch: currentTotal,
          events: batch,
        }),
      });

      if (!resp.ok) {
        throw new Error(`Desktop bridge returned HTTP ${resp.status}`);
      }

      const result = await resp.json();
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
      lastError: interrupted ? 'Some queued events were not acknowledged by desktop.' : null,
      pendingCount: remaining,
    });

    return { ok: !interrupted, synced: totalAcked, pendingCount: remaining };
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
