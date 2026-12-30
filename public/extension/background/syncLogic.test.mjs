import test from 'node:test';
import assert from 'node:assert/strict';
import { executeSyncCycle } from './syncLogic.js';

function createQueueHarness(initialEvents) {
  let queue = [...initialEvents];
  const badgeUpdates = [];
  const storageUpdates = [];

  return {
    get queue() {
      return queue;
    },
    badgeUpdates,
    storageUpdates,
    getPendingCount: async () => queue.length,
    getPendingBatch: async (limit = 100) => queue.slice(0, limit),
    acknowledgeEvents: async (ids) => {
      const idSet = new Set(ids);
      queue = queue.filter((ev) => !idSet.has(ev.id));
      return ids.length;
    },
    updateBadge: async (count) => {
      badgeUpdates.push(count);
    },
    saveStorage: async (vals) => {
      storageUpdates.push(vals);
    },
  };
}

function makeEvents(count) {
  return Array.from({ length: count }, (_, idx) => ({
    id: `evt_${idx + 1}`,
    eventType: 'like',
    sourceOrigin: 'live_extension',
    capturedAt: `2026-12-29T12:00:${String(idx % 60).padStart(2, '0')}.000Z`,
    dedupeKey: `live:like:${idx + 1}`,
  }));
}

test('executeSyncCycle sends pendingTotalBeforeBatch and reports 0 only after multi-batch queue drains', async () => {
  const harness = createQueueHarness(makeEvents(150));
  const postedBatches = [];
  const reportedStatuses = [];

  const fetchFn = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (url.endsWith('/api/v1/events/batch')) {
      postedBatches.push(body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ackIds: body.events.map((e) => e.id),
          duplicateIds: [],
        }),
      };
    }
    if (url.endsWith('/api/v1/queue-status')) {
      reportedStatuses.push(body.pendingCount);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await executeSyncCycle({
    config: { bridgePort: 47832, bridgeSecret: 'secret123' },
    browser: 'opera_gx',
    extensionId: 'ext_1',
    ...harness,
    fetchFn,
  });

  assert.equal(result.ok, true);
  assert.equal(result.synced, 150);
  assert.equal(result.pendingCount, 0);
  assert.equal(harness.queue.length, 0);
  assert.deepEqual(
    postedBatches.map((b) => [b.pendingTotalBeforeBatch, b.events.length]),
    [
      [150, 100],
      [50, 50],
    ]
  );
  assert.deepEqual(harness.badgeUpdates, [150, 50, 0, 0]);
  assert.deepEqual(reportedStatuses, [0]);
});

test('executeSyncCycle retains unacknowledged events and never reports zero when queue remains non-empty', async () => {
  const harness = createQueueHarness(makeEvents(3));
  const reportedStatuses = [];

  const fetchFn = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (url.endsWith('/api/v1/events/batch')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ackIds: [body.events[0].id],
          duplicateIds: [],
        }),
      };
    }
    if (url.endsWith('/api/v1/queue-status')) {
      reportedStatuses.push(body.pendingCount);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await executeSyncCycle({
    config: { bridgePort: 47832, bridgeSecret: 'secret123' },
    browser: 'opera',
    extensionId: 'ext_1',
    ...harness,
    fetchFn,
  });

  assert.equal(result.ok, false);
  assert.equal(result.synced, 1);
  assert.equal(result.pendingCount, 2);
  assert.equal(harness.queue.length, 2);
  assert.deepEqual(reportedStatuses, [2]);
  assert.equal(harness.storageUpdates.at(-1).pendingCount, 2);
});

test('executeSyncCycle keeps full queue and reports accurate count when batch request fails mid-sync', async () => {
  const harness = createQueueHarness(makeEvents(120));
  const reportedStatuses = [];
  let batchAttempt = 0;

  const fetchFn = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (url.endsWith('/api/v1/events/batch')) {
      batchAttempt++;
      if (batchAttempt === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ackIds: body.events.map((e) => e.id),
            duplicateIds: [],
          }),
        };
      }
      return { ok: false, status: 500 };
    }
    if (url.endsWith('/api/v1/queue-status')) {
      reportedStatuses.push(body.pendingCount);
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await executeSyncCycle({
    config: { bridgePort: 47832, bridgeSecret: 'secret123' },
    browser: 'opera_gx',
    extensionId: 'ext_1',
    ...harness,
    fetchFn,
  });

  assert.equal(result.ok, false);
  assert.equal(result.pendingCount, 20);
  assert.equal(harness.queue.length, 20);
  assert.deepEqual(reportedStatuses, [20]);
  assert.equal(harness.storageUpdates.at(-1).pendingCount, 20);
});

test('executeSyncCycle forwards extensionVersion and returns backfillRequested on health check', async () => {
  const harness = createQueueHarness([]);
  let requestedUrl = '';

  const fetchFn = async (url) => {
    requestedUrl = url;
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, backfillRequested: true }),
    };
  };

  const result = await executeSyncCycle({
    config: { bridgePort: 47832, bridgeSecret: 'secret123' },
    browser: 'opera_gx',
    extensionId: 'ext_1',
    extensionVersion: '1.0.3',
    ...harness,
    fetchFn,
  });

  assert.equal(result.ok, true);
  assert.equal(result.backfillRequested, true);
  assert.equal(requestedUrl, 'http://127.0.0.1:47832/api/v1/health?pendingCount=0&v=1.0.3');
});

test('executeSyncCycle forwards extensionVersion and returns backfillRequested on batch sync', async () => {
  const harness = createQueueHarness(makeEvents(2));
  let postedBody = null;

  const fetchFn = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    if (url.endsWith('/api/v1/events/batch')) {
      postedBody = body;
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ackIds: body.events.map((e) => e.id),
          duplicateIds: [],
          backfillRequested: true,
        }),
      };
    }
    if (url.endsWith('/api/v1/queue-status')) {
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const result = await executeSyncCycle({
    config: { bridgePort: 47832, bridgeSecret: 'secret123' },
    browser: 'opera_gx',
    extensionId: 'ext_1',
    extensionVersion: '1.0.3',
    ...harness,
    fetchFn,
  });

  assert.equal(result.ok, true);
  assert.equal(result.backfillRequested, true);
  assert.equal(postedBody.extensionVersion, '1.0.3');
});

