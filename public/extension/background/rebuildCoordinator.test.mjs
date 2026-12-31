import test from 'node:test';
import assert from 'node:assert/strict';
import { createRebuildCoordinator } from './rebuildCoordinator.js';

function createFakeServer(initialRun, initialItems) {
  let run = { ...initialRun };
  const items = initialItems.map((i) => ({ ...i }));
  const checkpoints = [];
  const accountReports = [];

  return {
    get run() {
      return run;
    },
    items,
    checkpoints,
    accountReports,
    setRunPatch(patch) {
      run = { ...run, ...patch };
    },
    fetchNext: async () => {
      const next =
        items.find((i) => i.status === 'attempting') ||
        items.find((i) => i.status === 'pending') ||
        null;
      const verifiedTimestamps = {
        follow: items
          .filter((i) => i.actionType === 'follow' && i.status === 'completed' && i.verifiedAt)
          .map((i) => Date.parse(i.verifiedAt)),
        bookmark: items
          .filter((i) => i.actionType === 'bookmark' && i.status === 'completed' && i.verifiedAt)
          .map((i) => Date.parse(i.verifiedAt)),
        like: items
          .filter((i) => i.actionType === 'like' && i.status === 'completed' && i.verifiedAt)
          .map((i) => Date.parse(i.verifiedAt)),
      };
      return {
        run: run.status === 'running' || run.status === 'cooling_down' ? { ...run } : { ...run },
        item: next ? { ...next } : null,
        verifiedTimestamps,
        accountCheckRequested: false,
      };
    },
    postCheckpoint: async (payload) => {
      checkpoints.push(payload);
      if (payload.itemId) {
        const it = items.find((i) => i.id === payload.itemId);
        if (it) {
          if (payload.itemStatus) it.status = payload.itemStatus;
          if (payload.attemptIncrement) it.attemptCount += payload.attemptIncrement;
          if (payload.verifiedAt) it.verifiedAt = payload.verifiedAt;
          if (payload.lastError !== undefined) it.lastError = payload.lastError;
        }
      }
      if (payload.runStatus) {
        run.status = payload.runStatus;
        run.pauseReason = payload.pauseReason ?? null;
        run.pauseDetail = payload.pauseDetail ?? null;
        run.nextAllowedAt = payload.nextAllowedAt ?? null;
      }
    },
    postAccount: async (payload) => {
      accountReports.push(payload);
    },
  };
}

test('interrupted restore resumes without repeating completed or already-applied attempting action', async () => {
  // Simulate crash right after clicking B on X (B is applied on X, but DB still says 'attempting')
  const liveXState = new Map([
    ['https://x.com/alice', true], // A already completed
    ['https://x.com/bob', true], // B was clicked before crash!
    ['https://x.com/carol', false], // C not yet applied
  ]);
  const clickLog = [];
  const navLog = [];
  let currentUrl = 'https://x.com/home';
  const storage = {};

  const server = createFakeServer(
    {
      id: 'run_1',
      status: 'running',
      destinationHandle: 'newme',
      pacingPreset: 'standard',
      ignoreRateLimitGuardrails: true,
    },
    [
      {
        id: 'it_a',
        seqOrder: 1,
        actionType: 'follow',
        targetHandle: 'alice',
        targetUrl: 'https://x.com/alice',
        status: 'completed',
        attemptCount: 1,
        verifiedAt: new Date().toISOString(),
      },
      {
        id: 'it_b',
        seqOrder: 2,
        actionType: 'follow',
        targetHandle: 'bob',
        targetUrl: 'https://x.com/bob',
        status: 'attempting',
        attemptCount: 1,
        verifiedAt: null,
      },
      {
        id: 'it_c',
        seqOrder: 3,
        actionType: 'follow',
        targetHandle: 'carol',
        targetUrl: 'https://x.com/carol',
        status: 'pending',
        attemptCount: 0,
        verifiedAt: null,
      },
    ]
  );

  const coord = createRebuildCoordinator({
    getStorage: async () => ({ ...storage }),
    setStorage: async (vals) => Object.assign(storage, vals),
    fetchNext: server.fetchNext,
    postCheckpoint: server.postCheckpoint,
    postAccount: server.postAccount,
    tabsApi: {
      get: async (id) => ({ id, url: currentUrl }),
      create: async ({ url }) => {
        currentUrl = url;
        return { id: 99, url };
      },
      update: async (_id, { url }) => {
        currentUrl = url;
        navLog.push(url);
      },
    },
    waitForTabComplete: async () => {},
    waitFn: async () => {},
    rng: () => 0.5,
    sendTabMessage: async (_tabId, msg) => {
      if (msg.type === 'XAL_REBUILD_INSPECT_AND_APPLY') {
        const applied = liveXState.get(currentUrl) === true;
        if (msg.verifyOnly) {
          return {
            accountHandle: 'newme',
            outcome: applied ? 'already_applied' : 'not_applied',
          };
        }
        clickLog.push(currentUrl);
        liveXState.set(currentUrl, !applied); // Real X toggles on click!
        return { accountHandle: 'newme', outcome: !applied ? 'completed' : 'failed' };
      }
      return null;
    },
  });

  const result = await coord.runRebuildCycle();
  assert.equal(result.status, 'completed');
  // A must NEVER be navigated to or clicked again
  assert.equal(navLog.includes('https://x.com/alice'), false);
  // B must be read-first verified as already_applied and NEVER clicked (would unfollow!)
  assert.equal(clickLog.includes('https://x.com/bob'), false);
  assert.equal(liveXState.get('https://x.com/bob'), true);
  assert.equal(server.items.find((i) => i.id === 'it_b').status, 'already_applied');
  // C must be clicked exactly once and marked completed
  assert.deepEqual(clickLog, ['https://x.com/carol']);
  assert.equal(server.items.find((i) => i.id === 'it_c').status, 'completed');
});

test('pauses immediately on rate-limit notice, account change, and tab closure even when guardrails are ignored', async () => {
  // 1. Rate-limit banner
  {
    const storage = {};
    let currentUrl = 'https://x.com/home';
    const server = createFakeServer(
      {
        id: 'run_rl',
        status: 'running',
        destinationHandle: 'newme',
        pacingPreset: 'standard',
        ignoreRateLimitGuardrails: true,
      },
      [
        {
          id: 'it_1',
          seqOrder: 1,
          actionType: 'like',
          targetUrl: 'https://x.com/u/status/1',
          status: 'pending',
          attemptCount: 0,
        },
      ]
    );
    const coord = createRebuildCoordinator({
      getStorage: async () => ({ ...storage }),
      setStorage: async (vals) => Object.assign(storage, vals),
      fetchNext: server.fetchNext,
      postCheckpoint: server.postCheckpoint,
      postAccount: server.postAccount,
      tabsApi: {
        get: async (id) => ({ id, url: currentUrl }),
        create: async ({ url }) => ({ id: 10, url }),
        update: async (_id, { url }) => {
          currentUrl = url;
        },
      },
      waitForTabComplete: async () => {},
      waitFn: async () => {},
      sendTabMessage: async () => ({
        accountHandle: 'newme',
        safetyIssue: 'rate_limit',
        detail: 'Rate limit exceeded',
      }),
    });
    const res = await coord.runRebuildCycle();
    assert.equal(res.paused, true);
    assert.equal(res.reason, 'rate_limit');
    assert.equal(server.run.status, 'paused');
  }

  // 2. Account mismatch
  {
    const storage = {};
    let currentUrl = 'https://x.com/home';
    const server = createFakeServer(
      {
        id: 'run_acc',
        status: 'running',
        destinationHandle: 'newme',
        pacingPreset: 'standard',
        ignoreRateLimitGuardrails: true,
      },
      [
        {
          id: 'it_1',
          seqOrder: 1,
          actionType: 'follow',
          targetUrl: 'https://x.com/alice',
          status: 'pending',
          attemptCount: 0,
        },
      ]
    );
    const coord = createRebuildCoordinator({
      getStorage: async () => ({ ...storage }),
      setStorage: async (vals) => Object.assign(storage, vals),
      fetchNext: server.fetchNext,
      postCheckpoint: server.postCheckpoint,
      postAccount: server.postAccount,
      tabsApi: {
        get: async (id) => ({ id, url: currentUrl }),
        create: async ({ url }) => ({ id: 11, url }),
        update: async (_id, { url }) => {
          currentUrl = url;
        },
      },
      waitForTabComplete: async () => {},
      waitFn: async () => {},
      sendTabMessage: async () => ({ accountHandle: 'wrong_account', outcome: 'not_applied' }),
    });
    const res = await coord.runRebuildCycle();
    assert.equal(res.paused, true);
    assert.equal(res.reason, 'account_mismatch');
  }

  // 3. Dedicated tab closed listener pauses active run
  {
    const storage = {
      rebuildCheckpoint: { runId: 'run_tab', dedicatedTabId: 42, activePhase: 'navigating' },
    };
    const server = createFakeServer(
      {
        id: 'run_tab',
        status: 'running',
        destinationHandle: 'newme',
        pacingPreset: 'standard',
        ignoreRateLimitGuardrails: true,
      },
      []
    );
    const coord = createRebuildCoordinator({
      getStorage: async () => ({ ...storage }),
      setStorage: async (vals) => Object.assign(storage, vals),
      fetchNext: server.fetchNext,
      postCheckpoint: server.postCheckpoint,
      postAccount: server.postAccount,
      tabsApi: {},
      waitForTabComplete: async () => {},
    });
    const closed = await coord.handleDedicatedTabRemoved(42);
    assert.equal(closed.handled, true);
    assert.equal(server.run.status, 'paused');
    assert.equal(server.run.pauseReason, 'tab_closed');
  }
});

test('enforces rolling 15m cap when guardrails are ON and wakes immediately when toggled OFF mid-cooldown', async () => {
  let clock = Date.UTC(2026, 11, 30, 12, 0, 0);
  const startNow = clock;
  const storage = {};
  let currentUrl = 'https://x.com/home';
  let cooldownWaitCalls = 0;

  const saturatedItems = Array.from({ length: 12 }, (_, idx) => ({
    id: `done_${idx}`,
    seqOrder: idx + 1,
    actionType: 'follow',
    targetUrl: `https://x.com/u${idx}`,
    status: 'completed',
    attemptCount: 1,
    verifiedAt: new Date(startNow - 60_000 - idx * 1000).toISOString(),
  }));
  const nextItem = {
    id: 'it_next',
    seqOrder: 13,
    actionType: 'follow',
    targetUrl: 'https://x.com/target_after_cap',
    status: 'pending',
    attemptCount: 0,
  };

  const server = createFakeServer(
    {
      id: 'run_cap',
      status: 'running',
      destinationHandle: 'newme',
      pacingPreset: 'standard',
      ignoreRateLimitGuardrails: false,
    },
    [...saturatedItems, nextItem]
  );

  const coord = createRebuildCoordinator({
    getStorage: async () => ({ ...storage }),
    setStorage: async (vals) => Object.assign(storage, vals),
    fetchNext: server.fetchNext,
    postCheckpoint: server.postCheckpoint,
    postAccount: server.postAccount,
    nowFn: () => clock,
    tabsApi: {
      get: async (id) => ({ id, url: currentUrl }),
      create: async ({ url }) => ({ id: 55, url }),
      update: async (_id, { url }) => {
        currentUrl = url;
      },
    },
    waitForTabComplete: async () => {},
    waitFn: async (ms) => {
      clock += Number(ms || 0);
      if (server.run.status === 'cooling_down') {
        cooldownWaitCalls++;
        if (cooldownWaitCalls === 1) {
          server.setRunPatch({ ignoreRateLimitGuardrails: true, status: 'running', nextAllowedAt: null });
        }
      }
    },
    sendTabMessage: async (_id, msg) => ({
      accountHandle: 'newme',
      outcome: msg.verifyOnly ? 'not_applied' : 'completed',
    }),
  });

  const res = await coord.runRebuildCycle();
  assert.equal(res.status, 'completed');
  assert.equal(server.items.find((i) => i.id === 'it_next').status, 'completed');
  assert.ok(server.checkpoints.some((c) => c.runStatus === 'cooling_down'));
  assert.equal(cooldownWaitCalls, 1);
});
test('foreground Restoration routes a Discord friend target through the Discord Friends tab', async () => {
  const server = createFakeServer({
    id: 'discord_run', status: 'running', destinationHandle: 'new_discord',
    ignoreRateLimitGuardrails: false, scope: { platform: 'discord', foreground: true },
  }, [{
    id: 'discord_friend', actionType: 'follow', targetUrl: 'https://discord.com/users/456789',
    targetHandle: 'friend_name', postId: '456789', status: 'pending', attemptCount: 0,
  }]);
  let created;
  const restore = createRebuildCoordinator({
    getStorage: async (defaults) => defaults,
    setStorage: async () => {},
    fetchNext: server.fetchNext,
    postCheckpoint: server.postCheckpoint,
    postAccount: server.postAccount,
    tabsApi: {
      create: async (options) => { created = options; return { id: 1 }; },
      get: async () => ({ id: 1, url: 'https://discord.com/channels/@me' }),
      update: async () => assert.fail('Do not navigate away from the open Discord Friends tab'),
    },
    waitForTabComplete: async () => {},
    waitFn: async () => {},
    sendTabMessage: async (_, msg) => {
      assert.equal(msg.platform, 'discord');
      assert.equal(msg.postId, '456789');
      assert.equal(msg.verifyOnly, true);
      return { accountHandle: 'new_discord', outcome: 'already_applied' };
    },
  });
  assert.equal((await restore.runRebuildCycle()).status, 'completed');
  assert.deepEqual(created, { url: 'https://discord.com/channels/@me', active: true });
  assert.equal(server.items[0].status, 'already_applied');
});
