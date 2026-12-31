import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyXCaptionUpdatesInMemory,
  computeActivityStats,
  deduplicateActivities,
  deduplicateDatabaseRecords,
  extractMissingXCaptionSummary,
  filterAndPaginateActivities,
  getActivityDisplayText,
  isMissingOrPlaceholderXCaption,
  normalizeXPostUrl,
  parseRawMeta,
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

test('tokenized multi-word search, parseRawMeta, and duplicate metadata enrichment work cleanly', () => {
  const tokenized = filterAndPaginateActivities(sampleEvents, {
    search: 'alice sqlite',
    eventType: 'all',
    sourceOrigin: 'all',
    username: '',
    dateFrom: '',
    dateTo: '',
    sortOrder: 'newest',
    page: 1,
    pageSize: 25,
  });
  assert.equal(tokenized.totalCount, 1);
  assert.equal(tokenized.items[0].id, 'ev_1');

  const meta = parseRawMeta(
    JSON.stringify({ hasMedia: true, quotedPostUrl: 'https://x.com/rustlang/status/123' })
  );
  assert.equal(meta.hasMedia, true);
  assert.equal(meta.quotedPostUrl, 'https://x.com/rustlang/status/123');
  assert.deepEqual(parseRawMeta('not-json'), {
    hasMedia: false,
    quotedPostUrl: null,
    reactionType: null,
  });

  const sparseExisting: ActivityEvent[] = [
    {
      ...sampleEvents[0],
      postText: null,
      rawMeta: null,
    },
  ];
  const enrichedRes = deduplicateActivities(sparseExisting, [
    {
      ...sampleEvents[0],
      postText: 'Enriched from re-import',
      rawMeta: JSON.stringify({ hasMedia: true }),
    },
  ]);
  assert.equal(enrichedRes.inserted.length, 0);
  assert.equal(enrichedRes.duplicateCount, 1);
  assert.equal(enrichedRes.enriched.length, 1);
  assert.equal(enrichedRes.enriched[0].postText, 'Enriched from re-import');
  assert.equal(parseRawMeta(enrichedRes.enriched[0].rawMeta).hasMedia, true);
});

test('computeActivityStats counts YouTube dislikes, undislikes, and comments', () => {
  const ytEvents: ActivityEvent[] = [
    ...sampleEvents,
    {
      ...sampleEvents[0],
      id: 'yt_1',
      platform: 'youtube',
      eventType: 'dislike',
      dedupeKey: 'yt:dislike:abc',
    },
    {
      ...sampleEvents[0],
      id: 'yt_2',
      platform: 'youtube',
      eventType: 'undislike',
      dedupeKey: 'yt:undislike:abc',
    },
    {
      ...sampleEvents[0],
      id: 'yt_3',
      platform: 'youtube',
      eventType: 'comment',
      postText: 'Great breakdown!',
      dedupeKey: 'yt:comment:abc:1',
    },
  ];
  const stats = computeActivityStats(ytEvents);
  assert.equal(stats.totalDislikes, 1);
  assert.equal(stats.totalUndislikes, 1);
  assert.equal(stats.totalComments, 1);
  assert.equal(stats.totalRecords, 6);
});

test('getActivityDisplayText falls back cleanly through metadata and identifiers', () => {
  assert.equal(
    getActivityDisplayText({ ...sampleEvents[0], postText: '  Hello world  ' }),
    'Hello world'
  );
  assert.equal(
    getActivityDisplayText({
      ...sampleEvents[0],
      postText: '   ',
      rawMeta: JSON.stringify({ videoTitle: 'Rust Async Explained' }),
    }),
    'Rust Async Explained'
  );
  assert.equal(
    getActivityDisplayText({
      ...sampleEvents[0],
      postText: '',
      rawMeta: null,
      targetDisplayName: 'Veritasium',
      targetUsername: 'veritasium',
    }),
    'Veritasium (@veritasium)'
  );
  assert.equal(
    getActivityDisplayText({
      ...sampleEvents[0],
      postText: null,
      rawMeta: null,
      targetDisplayName: null,
      targetUsername: 'veritasium',
    }),
    '@veritasium'
  );
  assert.equal(
    getActivityDisplayText({
      ...sampleEvents[0],
      postText: null,
      rawMeta: null,
      targetDisplayName: null,
      targetUsername: null,
      targetUrl: 'https://youtube.com/@veritasium',
    }),
    'https://youtube.com/@veritasium'
  );
  assert.equal(
    getActivityDisplayText({
      ...sampleEvents[0],
      postText: null,
      rawMeta: null,
      targetDisplayName: null,
      targetUsername: null,
      targetUrl: null,
      postUrl: 'https://x.com/alice/status/100',
    }),
    'https://x.com/alice/status/100'
  );
  assert.equal(
    getActivityDisplayText({
      ...sampleEvents[0],
      postText: null,
      rawMeta: null,
      targetDisplayName: null,
      targetUsername: null,
      targetUrl: null,
      postUrl: null,
    }),
    'No post text captured.'
  );
});

test('missing X caption detection, target grouping, and in-place updates preserve metadata', () => {
  assert.equal(isMissingOrPlaceholderXCaption(null), true);
  assert.equal(isMissingOrPlaceholderXCaption('   '), true);
  assert.equal(isMissingOrPlaceholderXCaption('No post text captured.'), true);
  assert.equal(isMissingOrPlaceholderXCaption('[Media] @alice'), true);
  assert.equal(isMissingOrPlaceholderXCaption('[Media] Image'), true);
  assert.equal(isMissingOrPlaceholderXCaption('[Media] 写真'), true);
  assert.equal(isMissingOrPlaceholderXCaption('Translated from Japanese'), true);
  assert.equal(isMissingOrPlaceholderXCaption('Translated from Japanese Show original'), true);
  assert.equal(isMissingOrPlaceholderXCaption('[Media] A cat sitting on a keyboard'), false);
  assert.equal(isMissingOrPlaceholderXCaption('Real caption text'), false);

  assert.equal(
    normalizeXPostUrl('12345', 'https://twitter.com/alice/status/12345/photo/1', null),
    'https://x.com/alice/status/12345'
  );
  assert.equal(
    normalizeXPostUrl('12345', null, 'bob'),
    'https://x.com/bob/status/12345'
  );
  assert.equal(
    normalizeXPostUrl('12345', null, null),
    'https://x.com/i/status/12345'
  );

  const events: ActivityEvent[] = [
    {
      ...sampleEvents[0],
      id: 'x_miss_1',
      platform: 'x',
      eventType: 'like',
      postId: '9001',
      postUrl: 'https://x.com/i/status/9001',
      postText: '[Media] @artist_jp',
      postAuthorHandle: 'artist_jp',
      postAuthorName: 'Artist JP',
      activityAt: '2026-01-01T12:00:00.000Z',
      capturedAt: '2026-01-01T12:00:01.000Z',
    },
    {
      ...sampleEvents[0],
      id: 'x_miss_2',
      platform: 'x',
      eventType: 'bookmark',
      postId: null,
      postUrl: 'https://twitter.com/artist_jp/status/9001/photo/1',
      postText: '',
      postAuthorHandle: 'artist_jp',
      postAuthorName: 'Artist JP',
      activityAt: '2026-01-02T12:00:00.000Z',
      capturedAt: '2026-01-02T12:00:01.000Z',
    },
    {
      ...sampleEvents[0],
      id: 'x_valid_1',
      platform: 'x',
      eventType: 'like',
      postId: '9001',
      postUrl: 'https://x.com/artist_jp/status/9001',
      postText: 'Existing valid caption must stay untouched',
      postAuthorHandle: 'artist_jp',
    },
    {
      ...sampleEvents[0],
      id: 'x_follow_1',
      platform: 'x',
      eventType: 'follow',
      postId: null,
      postUrl: null,
      postText: null,
    },
    {
      ...sampleEvents[0],
      id: 'yt_miss_1',
      platform: 'youtube',
      eventType: 'like',
      postId: '9002',
      postUrl: 'https://www.youtube.com/watch?v=abc',
      postText: null,
    },
  ];

  const summary = extractMissingXCaptionSummary(events, 50, false);
  assert.equal(summary.missingRows, 2);
  assert.equal(summary.uniquePostsCount, 1);
  assert.equal(summary.uniquePosts[0].postId, '9001');
  assert.equal(summary.uniquePosts[0].postUrl, 'https://x.com/artist_jp/status/9001');
  assert.equal(summary.uniquePosts[0].rowCount, 2);

  // Incoming placeholder updates must be skipped
  const skipped = applyXCaptionUpdatesInMemory(events, [
    { postId: '9001', postUrl: null, postText: '[Media] @artist_jp' },
  ]);
  assert.equal(skipped.updatedRows, 0);
  assert.equal(skipped.skippedPosts, 1);

  const applied = applyXCaptionUpdatesInMemory(events, [
    {
      postId: '9001',
      postUrl: 'https://x.com/artist_jp/status/9001',
      postText: 'Translated from Japanese Show original A mermaid mom who loves her daughter',
    },
  ]);
  assert.equal(applied.updatedRows, 2);
  assert.equal(applied.matchedPosts, 1);
  assert.equal(applied.updatedEvents[0].id, 'x_miss_1');
  assert.equal(applied.updatedEvents[0].postText, 'A mermaid mom who loves her daughter');
  assert.equal(applied.updatedEvents[0].activityAt, '2026-01-01T12:00:00.000Z');
  assert.equal(applied.updatedEvents[0].eventType, 'like');
  assert.equal(applied.updatedEvents[0].postAuthorHandle, 'artist_jp');
  assert.equal(applied.updatedEvents[1].id, 'x_miss_2');
  assert.equal(applied.updatedEvents[1].eventType, 'bookmark');
  assert.equal(applied.updatedEvents[1].activityAt, '2026-01-02T12:00:00.000Z');
  assert.equal(
    applied.updatedEvents.some((ev) => ev.id === 'x_valid_1'),
    false
  );
});

test('deduplicateDatabaseRecords collapses cross-source duplicates, enriches survivor, and respects intervening undos', () => {
  const records: ActivityEvent[] = [
    // Duplicate X like: archive (no timestamp, has caption) + live (Dec 30) + sync catch-up (Dec 31, missing caption)
    {
      ...sampleEvents[0],
      id: 'dup_arch',
      sourceOrigin: 'archive_import',
      postId: '2108959708371394995',
      postUrl: 'https://twitter.com/eSM1LE_/status/2108959708371394995/photo/1',
      postText: 'Medusa wip',
      postAuthorHandle: 'eSM1LE_',
      activityAt: null,
      capturedAt: '2026-12-31T13:00:00.000Z',
      dedupeKey: 'archive:like:post:2108959708371394995',
    },
    {
      ...sampleEvents[0],
      id: 'dup_sync',
      sourceOrigin: 'live_extension',
      postId: '2108959708371394995',
      postUrl: 'https://x.com/eSM1LE_/status/2108959708371394995',
      postText: null,
      postAuthorHandle: 'eSM1LE_',
      activityAt: '2026-12-31T12:56:00.000Z',
      capturedAt: '2026-12-31T12:56:01.000Z',
      dedupeKey: 'sync:x:like:post:2108959708371394995',
    },
    {
      ...sampleEvents[0],
      id: 'dup_live_early',
      sourceOrigin: 'live_extension',
      postId: '2108959708371394995',
      postUrl: 'https://x.com/eSM1LE_/status/2108959708371394995',
      postText: null,
      postAuthorHandle: null,
      activityAt: '2026-12-30T23:19:00.000Z',
      capturedAt: '2026-12-30T23:19:01.000Z',
      dedupeKey: 'live:x:like:2108959708371394995:2026-12-30T23:19:00.000Z',
    },
    // Follow duplicates with handle casing and URL-only form
    {
      ...sampleEvents[2],
      id: 'follow_1',
      targetUsername: '@AliceDev',
      targetUrl: 'https://x.com/AliceDev',
      activityAt: '2026-12-30T10:00:00.000Z',
      capturedAt: '2026-12-30T10:00:01.000Z',
      dedupeKey: 'live:x:follow:alicedev:1',
    },
    {
      ...sampleEvents[2],
      id: 'follow_2',
      targetUsername: null,
      targetUrl: 'https://x.com/alicedev',
      activityAt: '2026-12-31T10:00:00.000Z',
      capturedAt: '2026-12-31T10:00:01.000Z',
      dedupeKey: 'sync:x:follow:user:alicedev',
    },
    // Like -> Unlike -> Re-like should keep the post-unlike like timestamp
    {
      ...sampleEvents[0],
      id: 'relike_early',
      postId: '777777',
      postUrl: 'https://x.com/dev/status/777777',
      activityAt: '2026-12-28T10:00:00.000Z',
      capturedAt: '2026-12-28T10:00:01.000Z',
      dedupeKey: 'live:x:like:777777:1',
    },
    {
      ...sampleEvents[0],
      id: 'relike_unlike',
      eventType: 'unlike',
      postId: '777777',
      postUrl: 'https://x.com/dev/status/777777',
      activityAt: '2026-12-29T10:00:00.000Z',
      capturedAt: '2026-12-29T10:00:01.000Z',
      dedupeKey: 'live:x:unlike:777777:2',
    },
    {
      ...sampleEvents[0],
      id: 'relike_late',
      postId: '777777',
      postUrl: 'https://x.com/dev/status/777777',
      activityAt: '2026-12-30T10:00:00.000Z',
      capturedAt: '2026-12-30T10:00:01.000Z',
      dedupeKey: 'live:x:like:777777:3',
    },
    // Distinct YouTube comments stay separate, identical duplicate collapses
    {
      ...sampleEvents[0],
      id: 'yt_c1',
      platform: 'youtube',
      eventType: 'comment',
      postId: 'abc123',
      postText: 'First comment',
      dedupeKey: 'live:youtube:comment:abc123:1',
    },
    {
      ...sampleEvents[0],
      id: 'yt_c2',
      platform: 'youtube',
      eventType: 'comment',
      postId: 'abc123',
      postText: 'Second different comment',
      dedupeKey: 'live:youtube:comment:abc123:2',
    },
    {
      ...sampleEvents[0],
      id: 'yt_c1_dup',
      platform: 'youtube',
      eventType: 'comment',
      postId: 'abc123',
      postText: 'First   comment',
      activityAt: '2026-12-31T10:00:00.000Z',
      dedupeKey: 'live:youtube:comment:abc123:3',
    },
  ];

  const out = deduplicateDatabaseRecords(records);
  assert.equal(out.result.scannedRows, 11);
  assert.equal(out.result.duplicateGroups, 4);
  assert.equal(out.result.deletedCount, 5);
  assert.equal(out.result.remainingRows, 6);

  const keptIds = new Set(out.kept.map((e) => e.id));
  assert.equal(keptIds.has('dup_live_early'), true);
  assert.equal(keptIds.has('follow_1'), true);
  assert.equal(keptIds.has('relike_late'), true);
  assert.equal(keptIds.has('relike_unlike'), true);
  assert.equal(keptIds.has('yt_c1'), true);
  assert.equal(keptIds.has('yt_c2'), true);

  const medusa = out.kept.find((e) => e.id === 'dup_live_early')!;
  assert.equal(medusa.postText, 'Medusa wip');
  assert.equal(medusa.postAuthorHandle, 'eSM1LE_');
});

test('Facebook platform filtering, reactionType search, and canonical dedupe work seamlessly', () => {
  const fbRecords: ActivityEvent[] = [
    {
      ...sampleEvents[0],
      id: 'fb_arch_love',
      platform: 'fb.com',
      eventType: 'like',
      sourceOrigin: 'archive_import',
      postId: 'pfbid0fb1',
      postUrl: 'https://web.facebook.com/eng/posts/pfbid0fb1?__cft__=xyz',
      postText: 'Reacted Love to Engineering post',
      postAuthorHandle: 'eng',
      activityAt: '2026-12-30T10:00:00.000Z',
      capturedAt: '2026-12-31T00:00:00.000Z',
      dedupeKey: 'archive:facebook:like:post:pfbid0fb1',
      rawMeta: JSON.stringify({ platform: 'facebook', reactionType: 'love' }),
    },
    {
      ...sampleEvents[0],
      id: 'fb_sync_love',
      platform: 'facebook',
      eventType: 'like',
      sourceOrigin: 'live_extension',
      postId: 'pfbid0fb1',
      postUrl: 'https://www.facebook.com/eng/posts/pfbid0fb1',
      postText: null,
      postAuthorHandle: 'eng',
      activityAt: '2026-12-31T12:00:00.000Z',
      capturedAt: '2026-12-31T12:00:01.000Z',
      dedupeKey: 'sync:facebook:like:post:pfbid0fb1',
      rawMeta: JSON.stringify({ platform: 'facebook', reactionType: 'love' }),
    },
  ];

  const meta = parseRawMeta(fbRecords[0].rawMeta);
  assert.equal(meta.reactionType, 'love');

  const filtered = filterAndPaginateActivities(fbRecords, {
    search: 'love',
    platform: 'facebook',
    eventType: 'like',
    sourceOrigin: 'all',
    username: '',
    dateFrom: '',
    dateTo: '',
    sortOrder: 'newest',
    page: 1,
    pageSize: 25,
  });
  assert.equal(filtered.totalCount, 2);

  const deduped = deduplicateDatabaseRecords(fbRecords);
  assert.equal(deduped.result.deletedCount, 1);
  assert.equal(deduped.kept[0].id, 'fb_sync_love');
  assert.equal(deduped.kept[0].postText, 'Reacted Love to Engineering post');
});


