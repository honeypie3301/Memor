import test from 'node:test';
import assert from 'node:assert/strict';
import '../archiveParser';
import {
  collectPlatformOptions,
  getPlatformLabel,
  getRegisteredPlatforms,
  registerSocialPlatform,
} from './registry';
import { filterAndPaginateActivities, serializeActivitiesToCsv } from '../activityStore';
import type { ActivityEvent } from '../../types/activity';

test('platform registry supports extensible social platforms alongside X', () => {
  registerSocialPlatform({
    id: 'bluesky',
    label: 'Bluesky',
    hostPatterns: ['https://bsky.app/*'],
    archiveSupport: false,
    liveExtensionSupport: true,
    supportedEvents: ['like', 'unlike', 'bookmark', 'unbookmark', 'follow', 'unfollow'],
  });

  const registered = getRegisteredPlatforms().map((p) => p.id);
  assert.ok(registered.includes('x'));
  assert.ok(registered.includes('bluesky'));
  assert.equal(getPlatformLabel('bluesky'), 'Bluesky');

  const events: ActivityEvent[] = [
    {
      id: 'ev_x_1',
      platform: 'x',
      eventType: 'like',
      sourceOrigin: 'live_extension',
      accountUsername: 'me',
      accountDisplayName: 'Me',
      postId: '1',
      postUrl: 'https://x.com/a/status/1',
      postText: 'X post',
      postAuthorHandle: 'a',
      postAuthorName: null,
      targetUsername: null,
      targetDisplayName: null,
      targetUrl: null,
      activityAt: '2026-12-29T10:00:00.000Z',
      capturedAt: '2026-12-29T10:00:00.000Z',
      sourceBrowser: 'opera_gx',
      dedupeKey: 'live:x:like:1',
    },
    {
      id: 'ev_bsky_1',
      platform: 'bluesky',
      eventType: 'follow',
      sourceOrigin: 'live_extension',
      accountUsername: 'me.bsky.social',
      accountDisplayName: 'Me',
      postId: null,
      postUrl: null,
      postText: null,
      postAuthorHandle: null,
      postAuthorName: null,
      targetUsername: 'alice.bsky.social',
      targetDisplayName: 'Alice',
      targetUrl: 'https://bsky.app/profile/alice.bsky.social',
      activityAt: '2026-12-29T11:00:00.000Z',
      capturedAt: '2026-12-29T11:00:00.000Z',
      sourceBrowser: 'chrome',
      dedupeKey: 'live:bluesky:follow:alice',
    },
  ];

  const options = collectPlatformOptions(events);
  const values = options.map((o) => o.value);
  assert.equal(values[0], 'all');
  assert.ok(values.includes('x'));
  assert.ok(values.includes('bsky'));
  assert.ok(values.includes('youtube'));
  assert.ok(values.includes('bluesky'));

  const bskyOnly = filterAndPaginateActivities(events, {
    search: '',
    platform: 'bluesky',
    eventType: 'all',
    sourceOrigin: 'all',
    username: '',
    dateFrom: '',
    dateTo: '',
    sortOrder: 'newest',
    page: 1,
    pageSize: 25,
  });
  assert.equal(bskyOnly.totalCount, 1);
  assert.equal(bskyOnly.items[0].id, 'ev_bsky_1');

  const csv = serializeActivitiesToCsv(events);
  assert.ok(csv.includes('ev_bsky_1,follow,live_extension,bluesky,'));
});
