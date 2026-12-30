import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import {
  unwrapXArchiveJs,
  parseArchiveFileEntry,
  parseXArchiveZipBytes,
} from './archiveParser';

test('unwrapXArchiveJs strips window.YTD wrapper and trailing semicolon', () => {
  const input = `window.YTD.like.part0 = [
    { "like": { "tweetId": "12345", "fullText": "Hello world", "expandedUrl": "https://x.com/alice/status/12345" } }
  ];`;
  const parsed = unwrapXArchiveJs(input) as Array<{ like: { tweetId: string } }>;
  assert.equal(Array.isArray(parsed), true);
  assert.equal(parsed[0].like.tweetId, '12345');
});

test('parseArchiveFileEntry preserves unknown activityAt as null for likes and following', () => {
  const likeRes = parseArchiveFileEntry(
    'data/like.js',
    `window.YTD.like.part0 = [
      { "like": { "tweetId": "999", "fullText": "Archive post", "expandedUrl": "https://twitter.com/bob/status/999" } }
    ]`,
    '2026-12-30T00:00:00.000Z'
  );
  assert.equal(likeRes.events.length, 1);
  assert.equal(likeRes.events[0].activityAt, null);
  assert.equal(likeRes.events[0].sourceOrigin, 'archive_import');
  assert.equal(likeRes.events[0].postAuthorHandle, 'bob');

  const followRes = parseArchiveFileEntry(
    'data/following.js',
    `window.YTD.following.part0 = [
      { "following": { "accountId": "42", "userLink": "https://twitter.com/intent/user?user_id=42" } }
    ]`,
    '2026-12-30T00:00:00.000Z'
  );
  assert.equal(followRes.events.length, 1);
  assert.equal(followRes.events[0].activityAt, null);
  assert.equal(followRes.events[0].eventType, 'follow');
});

test('parseXArchiveZipBytes extracts account metadata, likes, following, and bookmarks', () => {
  const zipBytes = zipSync({
    'data/account.js': strToU8(
      'window.YTD.account.part0 = [{"account":{"username":"myhandle","accountDisplayName":"My Name"}}]'
    ),
    'data/like.js': strToU8(
      'window.YTD.like.part0 = [{"like":{"tweetId":"111","fullText":"Liked item","expandedUrl":"https://x.com/dev/status/111"}}]'
    ),
    'data/following.js': strToU8(
      'window.YTD.following.part0 = [{"following":{"accountId":"777","screenName":"rustlang","userLink":"https://x.com/rustlang"}}]'
    ),
    'data/bookmarks.json': strToU8(
      '[{"tweetId":"222","text":"Saved post","authorHandle":"tauriapps","url":"https://x.com/tauriapps/status/222"}]'
    ),
  });

  const result = parseXArchiveZipBytes(zipBytes, '2026-12-30T01:00:00.000Z');
  assert.equal(result.errorCount, 0);
  assert.equal(result.events.length, 3);
  assert.equal(result.events.every((e) => e.accountUsername === 'myhandle'), true);
  assert.equal(result.events.every((e) => e.activityAt === null), true);
  assert.equal(result.detectedFiles.length, 4);
});

test('parseLikesEntries extracts rich hasMedia and quotedPostUrl metadata when present', () => {
  const likeRes = parseArchiveFileEntry(
    'data/like.js',
    `window.YTD.like.part0 = [
      {
        "like": {
          "tweetId": "555",
          "fullText": "Check this media and quote",
          "expandedUrl": "https://x.com/alice/status/555/photo/1",
          "extendedEntities": {
            "media": [{ "type": "photo" }],
            "urls": [{ "expanded_url": "https://x.com/bob/status/666" }]
          }
        }
      }
    ]`,
    '2026-12-30T00:00:00.000Z'
  );
  assert.equal(likeRes.events.length, 1);
  const meta = JSON.parse(likeRes.events[0].rawMeta || '{}') as {
    hasMedia?: boolean;
    quotedPostUrl?: string;
  };
  assert.equal(meta.hasMedia, true);
  assert.equal(meta.quotedPostUrl, 'https://x.com/bob/status/666');
});
