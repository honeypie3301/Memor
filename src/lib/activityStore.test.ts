import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeActivityStats,
  deduplicateActivities,
  filterAndPaginateActivities,
  serializeActivitiesToCsv,
} from './activityStore';
import type { ActivityEvent } from '../types/activity';

const sampleEvents: ActivityEvent[] = [
  {
    id: 'ev_1',
    eventType: 'like',
    sourceOrigin: 'live_extension',
    accountUsername: 'me',
    accountDisplayName: 'Me',
    postId: '100',
    postUrl: 'https://x.com/alice/status/100',
    postText: 'Local-first SQLite architecture',
    postAuthorHandle: 'alice',
    postAuthorName: 'Alice',
    targetUsername: null,
    targetDisplayName: null,
    targetUrl: null,
    activityAt: '2026-12-29T10:00:00.000Z',
    capturedAt: '2026-12-29T10:00:01.000Z',
    sourceBrowser: 'opera_gx',
    dedupeKey: 'live:like:100',
  },
  {
    id: 'ev_2',
    eventType: 'bookmark',
    sourceOrigin: 'live_extension',
    accountUsername: 'me',
    accountDisplayName: 'Me',
    postId: '200',
    postUrl: 'https://x.com/bob/status/200',
    postText: 'Tauri v2 window clamping',
    postAuthorHandle: 'bob',
    postAuthorName: 'Bob',
    targetUsername: null,
    targetDisplayName: null,
    targetUrl: null,
    activityAt: '2026-12-28T09:00:00.000Z',
    capturedAt: '2026-12-28T09:00:02.000Z',
    sourceBrowser: 'chrome',
    dedupeKey: 'live:bookmark:200',
  },
  {
    id: 'ev_3',
    eventType: 'follow',
    sourceOrigin: 'archive_import',
    accountUsername: 'me',
    accountDisplayName: 'Me',
    postId: null,
    postUrl: null,
    postText: null,
    postAuthorHandle: null,
    postAuthorName: null,
    targetUsername: 'charlie',
    targetDisplayName: 'Charlie',
    targetUrl: 'https://x.com/charlie',
    activityAt: null,
    capturedAt: '2026-12-27T08:00:00.000Z',
    sourceBrowser: 'x_archive',
    dedupeKey: 'archive:follow:user:charlie',
  },
];

test('filterAndPaginateActivities filters by type, username, search, and sorts cleanly', () => {
  const res = filterAndPaginateActivities(sampleEvents, {
    search: 'sqlite',
    eventType: 'like',
    sourceOrigin: 'all',
    username: '@alice',
    dateFrom: '',
    dateTo: '',
    sortOrder: 'newest',
    page: 1,
    pageSize: 25,
  });
  assert.equal(res.totalCount, 1);
  assert.equal(res.items[0].id, 'ev_1');

  const oldest = filterAndPaginateActivities(sampleEvents, {
    search: '',
    eventType: 'all',
    sourceOrigin: 'all',
    username: '',
    dateFrom: '',
    dateTo: '',
    sortOrder: 'oldest',
    page: 1,
    pageSize: 2,
  });
  assert.equal(oldest.totalPages, 2);
  assert.equal(oldest.items[0].id, 'ev_3');
});

test('deduplicateActivities skips duplicate dedupeKey and id', () => {
  const res = deduplicateActivities(sampleEvents, [
    sampleEvents[0],
    { ...sampleEvents[1], id: 'ev_new_id' },
    {
      ...sampleEvents[0],
      id: 'ev_4',
      postId: '300',
      dedupeKey: 'live:like:300',
    },
  ]);
  assert.equal(res.duplicateCount, 2);
  assert.equal(res.inserted.length, 1);
  assert.equal(res.inserted[0].id, 'ev_4');
});

test('computeActivityStats and serializeActivitiesToCsv produce accurate summaries', () => {
  const stats = computeActivityStats(sampleEvents, 3, '2026-12-29T10:00:01.000Z', 'opera_gx');
  assert.equal(stats.totalLikes, 1);
  assert.equal(stats.totalBookmarks, 1);
  assert.equal(stats.totalFollows, 1);
  assert.equal(stats.archiveRecords, 1);
  assert.equal(stats.liveRecords, 2);
  assert.equal(stats.pendingSyncCount, 3);

  const csv = serializeActivitiesToCsv(sampleEvents);
  assert.equal(csv.split('\n').length, 4);
  assert.equal(csv.includes('ev_1,like,live_extension'), true);
});
