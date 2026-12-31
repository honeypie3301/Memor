import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import {
  decodeFacebookMojibake,
  normalizeFacebookReaction,
  parseFacebookUrl,
} from './facebookUtils';
import {
  classifyFacebookArchiveFileName,
  parseFacebookArchiveFileEntry,
  parseFacebookArchiveZipBytes,
} from './facebookArchiveParser';

test('decodeFacebookMojibake restores Meta Latin-1 escaped UTF-8 strings', () => {
  const mojibake = 'Jos\u00c3\u00a9 reacted \u00e2\u009d\u00a4\u00ef\u00b8\u008f';
  assert.equal(decodeFacebookMojibake(mojibake), 'José reacted ❤️');
  assert.equal(decodeFacebookMojibake('Plain ASCII text'), 'Plain ASCII text');
});

test('parseFacebookUrl canonicalizes desktop Facebook post, reel, watch, photo, and group links', () => {
  const post = parseFacebookUrl(
    'https://www.facebook.com/story.php?story_fbid=pfbid02abc123&id=1000123&__cft__[0]=secret&__tn__=%2CO%2CP-R'
  );
  assert.equal(post.postId, 'pfbid02abc123');
  assert.equal(
    post.postUrl,
    'https://www.facebook.com/story.php?story_fbid=pfbid02abc123&id=1000123'
  );

  const reel = parseFacebookUrl('https://web.facebook.com/reel/987654321/?mibextid=abc');
  assert.equal(reel.postId, '987654321');
  assert.equal(reel.targetKind, 'reel');
  assert.equal(reel.postUrl, 'https://www.facebook.com/reel/987654321');

  const grp = parseFacebookUrl('https://www.facebook.com/groups/rustdevs/posts/44556677/');
  assert.equal(grp.postId, '44556677');
  assert.equal(grp.authorHandle, 'groups/rustdevs');
  assert.equal(grp.targetKind, 'group_post');

  const external = parseFacebookUrl('https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com');
  assert.equal(external.postId, null);
  assert.equal(external.postUrl, null);
});

test('parseFacebookArchiveZipBytes parses reactions, saved items, following, comments, and profile info', () => {
  assert.equal(
    classifyFacebookArchiveFileName('your_facebook_activity/comments_and_reactions/likes_and_reactions.json'),
    'like'
  );
  assert.equal(
    classifyFacebookArchiveFileName('your_facebook_activity/saved_items_and_collections/saved_items_and_collections.json'),
    'bookmark'
  );

  const zipBytes = zipSync({
    'personal_information/profile_information/profile_information.json': strToU8(
      JSON.stringify({
        profile_v2: {
          name: { full_name: 'Jos\u00c3\u00a9 Silva' },
          profile_uri: 'https://www.facebook.com/jose.silva',
        },
      })
    ),
    'your_facebook_activity/comments_and_reactions/likes_and_reactions.json': strToU8(
      JSON.stringify({
        reactions_v2: [
          {
            timestamp: 1735600000,
            title: 'Jos\u00c3\u00a9 Silva reacted to Engineering Weekly\'s post.',
            data: [{ reaction: { reaction: 'LOVE', actor: 'Jos\u00c3\u00a9 Silva' } }],
            attachments: [
              {
                data: [
                  {
                    external_context: {
                      url: 'https://www.facebook.com/engweekly/posts/pfbid0999?__cft__[0]=abc',
                    },
                  },
                ],
              },
            ],
          },
        ],
      })
    ),
    'your_facebook_activity/saved_items_and_collections/saved_items_and_collections.json': strToU8(
      JSON.stringify({
        saves_v2: [
          {
            timestamp: 1735600500,
            title: 'Architecture notes saved from Design Guild',
            attachments: [
              {
                data: [
                  {
                    external_context: {
                      url: 'https://www.facebook.com/designguild/posts/887766',
                    },
                  },
                ],
              },
            ],
          },
        ],
      })
    ),
    'connections/followers_and_following/who_you_follow.json': strToU8(
      JSON.stringify({
        following_v2: [
          {
            name: 'Systems Builders',
            timestamp: 1735601000,
            uri: 'https://www.facebook.com/systemsbuilders',
          },
        ],
      })
    ),
    'your_facebook_activity/comments_and_reactions/comments.json': strToU8(
      JSON.stringify({
        comments_v2: [
          {
            timestamp: 1735602000,
            title: 'Jos\u00c3\u00a9 Silva commented on Bob\'s post.',
            data: [
              {
                comment: {
                  timestamp: 1735602000,
                  comment: 'Great writeup Jos\u00c3\u00a9!',
                  author: 'Jos\u00c3\u00a9 Silva',
                },
              },
            ],
            attachments: [
              {
                data: [
                  {
                    external_context: {
                      url: 'https://www.facebook.com/bob/posts/554433',
                    },
                  },
                ],
              },
            ],
          },
        ],
      })
    ),
  });

  const parsed = parseFacebookArchiveZipBytes(zipBytes, '2026-12-31T00:00:00.000Z');
  assert.equal(parsed.errorCount, 0);
  assert.equal(parsed.events.length, 4);
  assert.equal(parsed.events.every((e) => e.platform === 'facebook'), true);
  assert.equal(parsed.events.every((e) => e.accountUsername === 'jose.silva'), true);

  const likeEv = parsed.events.find((e) => e.eventType === 'like')!;
  assert.equal(likeEv.postId, 'pfbid0999');
  assert.equal(likeEv.postUrl, 'https://www.facebook.com/engweekly/posts/pfbid0999');
  assert.equal(JSON.parse(likeEv.rawMeta || '{}').reactionType, 'love');
  assert.equal(likeEv.activityAt, new Date(1735600000 * 1000).toISOString());

  const bmEv = parsed.events.find((e) => e.eventType === 'bookmark')!;
  assert.equal(bmEv.postId, '887766');

  const followEv = parsed.events.find((e) => e.eventType === 'follow')!;
  assert.equal(followEv.targetUsername, 'systemsbuilders');
  assert.equal(followEv.targetDisplayName, 'Systems Builders');

  const commentEv = parsed.events.find((e) => e.eventType === 'comment')!;
  assert.equal(commentEv.postText, 'Great writeup José!');
  assert.equal(commentEv.postId, '554433');
});

test('parseFacebookArchiveFileEntry supports newer label_values Meta export schema', () => {
  const raw = JSON.stringify([
    {
      timestamp: 1735610000,
      label_values: [
        { label: 'Reaction', value: 'HAHA' },
        { label: 'Title', value: 'Alice reacted haha to a video' },
        { label: 'URL', href: 'https://www.facebook.com/watch/?v=11223344&__cft__=1' },
      ],
    },
  ]);

  const res = parseFacebookArchiveFileEntry(
    'your_facebook_activity/likes_and_reactions/likes_and_reactions_1.json',
    raw,
    '2026-12-31T00:00:00.000Z'
  );
  assert.equal(res.events.length, 1);
  assert.equal(res.events[0].platform, 'facebook');
  assert.equal(res.events[0].postId, '11223344');
  assert.equal(res.events[0].postUrl, 'https://www.facebook.com/watch?v=11223344');
  assert.equal(JSON.parse(res.events[0].rawMeta || '{}').reactionType, 'haha');
  assert.equal(normalizeFacebookReaction('HAHA'), 'haha');
});
