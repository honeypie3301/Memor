import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRebuildQueueFromEvents,
  computeRollingBudgetUsage,
  DEFAULT_REBUILD_SCOPE,
  estimateRebuildEta,
  formatEtaDuration,
} from './rebuildLogic';
import type { ActivityEvent } from '../types/activity';

function makeEv(overrides: Partial<ActivityEvent>): ActivityEvent {
  return {
    id: overrides.id ?? 'ev_1',
    platform: 'x',
    eventType: overrides.eventType ?? 'like',
    sourceOrigin: overrides.sourceOrigin ?? 'live_extension',
    accountUsername: overrides.accountUsername ?? 'old_acc',
    accountDisplayName: null,
    postId: overrides.postId ?? null,
    postUrl: overrides.postUrl ?? null,
    postText: null,
    postAuthorHandle: overrides.postAuthorHandle ?? null,
    postAuthorName: null,
    targetUsername: overrides.targetUsername ?? null,
    targetDisplayName: null,
    targetUrl: overrides.targetUrl ?? null,
    activityAt: overrides.activityAt ?? null,
    capturedAt: overrides.capturedAt ?? '2026-12-29T12:00:00.000Z',
    sourceBrowser: 'opera_gx',
    dedupeKey: overrides.dedupeKey ?? overrides.id ?? 'ev_1',
  };
}

test('latest known state wins, undo cancels earlier actions, duplicates collapse, and order is follows -> bookmarks -> likes', () => {
  const events: ActivityEvent[] = [
    // Follow then later unfollow -> cancelled
    makeEv({
      id: 'f1',
      eventType: 'follow',
      targetUsername: 'Alice',
      activityAt: '2026-12-20T10:00:00.000Z',
    }),
    makeEv({
      id: 'f2',
      eventType: 'unfollow',
      targetUsername: 'alice',
      activityAt: '2026-12-21T10:00:00.000Z',
    }),
    // Unfollow then newer follow -> kept
    makeEv({
      id: 'f3',
      eventType: 'unfollow',
      targetUsername: 'bob',
      activityAt: '2026-12-20T10:00:00.000Z',
    }),
    makeEv({
      id: 'f4',
      eventType: 'follow',
      targetUsername: 'Bob',
      activityAt: '2026-12-22T10:00:00.000Z',
    }),
    // Duplicate archive + live follow for charlie -> collapsed to 1
    makeEv({
      id: 'f5',
      eventType: 'follow',
      sourceOrigin: 'archive_import',
      targetUsername: 'charlie',
      activityAt: null,
      capturedAt: '2026-12-25T10:00:00.000Z',
    }),
    makeEv({
      id: 'f6',
      eventType: 'follow',
      sourceOrigin: 'live_extension',
      targetUsername: 'charlie',
      activityAt: '2026-12-19T10:00:00.000Z',
    }),
    // Bookmark kept, another cancelled
    makeEv({
      id: 'b1',
      eventType: 'bookmark',
      postId: '100',
      postUrl: 'https://x.com/u/status/100',
      activityAt: '2026-12-22T10:00:00.000Z',
    }),
    makeEv({
      id: 'b2',
      eventType: 'bookmark',
      postId: '200',
      postUrl: 'https://twitter.com/u/status/200',
      activityAt: '2026-12-22T10:00:00.000Z',
    }),
    makeEv({
      id: 'b3',
      eventType: 'unbookmark',
      postId: '200',
      postUrl: 'https://x.com/u/status/200',
      activityAt: '2026-12-23T10:00:00.000Z',
    }),
    // Like kept, another cancelled
    makeEv({
      id: 'l1',
      eventType: 'like',
      postId: '300',
      postUrl: 'https://x.com/u/status/300',
      activityAt: '2026-12-24T10:00:00.000Z',
    }),
    makeEv({
      id: 'l2',
      eventType: 'like',
      postId: '400',
      postUrl: 'https://x.com/u/status/400',
      activityAt: '2026-12-20T10:00:00.000Z',
    }),
    makeEv({
      id: 'l3',
      eventType: 'unlike',
      postId: '400',
      postUrl: 'https://x.com/u/status/400',
      activityAt: '2026-12-21T10:00:00.000Z',
    }),
  ];

  const preview = buildRebuildQueueFromEvents(events, DEFAULT_REBUILD_SCOPE, 'standard', true);
  assert.deepEqual(
    preview.items.map((i) => `${i.actionType}:${i.targetKey}`),
    [
      'follow:follow:bob',
      'follow:follow:charlie',
      'bookmark:bookmark:post:100',
      'like:like:post:300',
    ]
  );
  assert.equal(preview.cancelledByUndoCount, 3);
  assert.equal(preview.deduplicatedCount, 5);
  assert.equal(preview.counts.followCount, 2);
  assert.equal(preview.counts.bookmarkCount, 1);
  assert.equal(preview.counts.likeCount, 1);
});

test('ETA simulator differentiates ignored guardrails, rolling window caps, and EMA calibration', () => {
  const now = Date.UTC(2026, 11, 30, 12, 0, 0);
  const actions = Array.from({ length: 15 }, () => 'follow' as const);

  const unguarded = estimateRebuildEta({
    remainingActionTypes: actions,
    verifiedTimestampsByType: { follow: [], bookmark: [], like: [] },
    preset: 'standard',
    ignoreRateLimitGuardrails: true,
    nowMs: now,
    avgFollowMs: 5000,
  });
  assert.equal(unguarded.cooldownMs, 0);
  // 15 * 5000 + 14 * 2250 = 106500
  assert.equal(unguarded.totalMs, 106_500);

  const guarded = estimateRebuildEta({
    remainingActionTypes: actions,
    verifiedTimestampsByType: { follow: [], bookmark: [], like: [] },
    preset: 'standard',
    ignoreRateLimitGuardrails: false,
    nowMs: now,
    avgFollowMs: 5000,
  });
  assert.ok(guarded.cooldownMs > unguarded.totalMs);
  assert.equal(guarded.totalMs, guarded.activeMs + guarded.cooldownMs);

  // Already saturated 15m cap (12 follows performed 1 minute ago) must add ~14m cooldown jump
  const saturatedTs = Array.from({ length: 12 }, (_, idx) => now - 60_000 - idx * 1000);
  const budget = computeRollingBudgetUsage(
    { follow: saturatedTs, bookmark: [], like: [] },
    now,
    'standard'
  );
  assert.equal(budget.follow.m15.used, 12);
  assert.equal(budget.follow.m15.cap, 12);

  const delayed = estimateRebuildEta({
    remainingActionTypes: ['follow'],
    verifiedTimestampsByType: { follow: saturatedTs, bookmark: [], like: [] },
    preset: 'standard',
    ignoreRateLimitGuardrails: false,
    nowMs: now,
    avgFollowMs: 5000,
  });
  assert.ok(delayed.cooldownMs >= 13 * 60_000);

  // EMA calibration updates activeMs proportionally
  const slower = estimateRebuildEta({
    remainingActionTypes: ['follow', 'follow'],
    verifiedTimestampsByType: { follow: [], bookmark: [], like: [] },
    preset: 'standard',
    ignoreRateLimitGuardrails: true,
    nowMs: now,
    avgFollowMs: 10_000,
  });
  assert.equal(slower.activeMs, 22_250);
  assert.equal(formatEtaDuration(90_000), '1m 30s');
});
test('Discord queue uses immutable friend IDs and ignores non-Discord records and unsafe URLs', () => {
  const records: ActivityEvent[] = [
    { ...makeEv({ id: 'f1', eventType: 'follow', targetUsername: 'old_name',
      targetUrl: 'https://discord.com/users/100', activityAt: '2026-12-29T00:00:00Z' }), platform: 'discord' },
    { ...makeEv({ id: 'f2', eventType: 'unfollow', targetUsername: 'new_name',
      targetUrl: 'https://discord.com/users/100', activityAt: '2026-12-30T00:00:00Z' }), platform: 'discord' },
    { ...makeEv({ id: 'f3', eventType: 'follow', targetUsername: 'kept', targetUrl: 'https://discord.com/users/200' }), platform: 'discord' },
    { ...makeEv({ id: 'f4', eventType: 'follow', targetUsername: 'fake', targetUrl: 'https://discord.com.example.org/users/300' }), platform: 'discord' },
    makeEv({ id: 'x', eventType: 'follow', targetUsername: 'x_user', targetUrl: 'https://x.com/x_user' }),
  ];
  const preview = buildRebuildQueueFromEvents(records, { ...DEFAULT_REBUILD_SCOPE, platform: 'discord' });
  assert.equal(preview.items.length, 1);
  assert.equal(preview.items[0].postId, '200');
  assert.equal(preview.items[0].targetHandle, 'kept');
});
