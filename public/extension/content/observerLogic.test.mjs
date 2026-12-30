import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyControlState,
  classifyBskyControlState,
  classifyYouTubeControlState,
  extractReadableText,
  resolveTransitionEventType,
  parseStatusUrl,
  parseBskyPostUrl,
  parseYouTubeUrl,
  isSupportedPlatformUrl,
  detectBrowserName,
} from './observerLogic.js';

test('classifyControlState & resolveTransitionEventType detect real state flips', () => {
  const beforeLike = classifyControlState({ dataTestId: 'like', ariaLabel: 'Like', ariaPressed: 'false' });
  const afterLike = classifyControlState({ dataTestId: 'unlike', ariaLabel: 'Liked', ariaPressed: 'true' });
  assert.equal(resolveTransitionEventType(beforeLike, afterLike), 'like');
  assert.equal(resolveTransitionEventType(afterLike, beforeLike), 'unlike');
  assert.equal(resolveTransitionEventType(beforeLike, beforeLike), null);

  const beforeBm = classifyControlState({ dataTestId: 'bookmark', ariaLabel: 'Bookmark' });
  const afterBm = classifyControlState({ dataTestId: 'removeBookmark', ariaLabel: 'Remove Bookmark' });
  assert.equal(resolveTransitionEventType(beforeBm, afterBm), 'bookmark');
  assert.equal(resolveTransitionEventType(afterBm, beforeBm), 'unbookmark');

  const beforeFollow = classifyControlState({ dataTestId: '12345-follow', ariaLabel: 'Follow @alice', textContent: 'Follow' });
  const afterFollow = classifyControlState({ dataTestId: '12345-unfollow', ariaLabel: 'Following @alice', textContent: 'Following' });
  assert.equal(resolveTransitionEventType(beforeFollow, afterFollow), 'follow');
  assert.equal(resolveTransitionEventType(afterFollow, beforeFollow), 'unfollow');

  const countBefore = classifyControlState({ ariaLabel: '42 Likes. Like', ariaPressed: 'false' });
  const countAfter = classifyControlState({ ariaLabel: '43 Likes. Liked', ariaPressed: 'true' });
  assert.equal(resolveTransitionEventType(countBefore, countAfter), 'like');
});

test('Bluesky and YouTube state classifiers detect like, dislike, bookmark/save, and follow/subscribe', () => {
  const bskyBefore = classifyBskyControlState({ dataTestId: 'likeBtn', ariaLabel: 'Like', ariaPressed: 'false' });
  const bskyAfter = classifyBskyControlState({ dataTestId: 'likeBtn', ariaLabel: 'Unlike', ariaPressed: 'true' });
  assert.equal(resolveTransitionEventType(bskyBefore, bskyAfter), 'like');

  const ytLikeBefore = classifyYouTubeControlState({ ariaLabel: 'like this video along with 10 other people', ariaPressed: 'false' });
  const ytLikeAfter = classifyYouTubeControlState({ ariaLabel: 'like this video along with 11 other people', ariaPressed: 'true' });
  assert.equal(resolveTransitionEventType(ytLikeBefore, ytLikeAfter), 'like');

  const ytDislikeBefore = classifyYouTubeControlState({ ariaLabel: 'Dislike this video', ariaPressed: 'false' });
  const ytDislikeAfter = classifyYouTubeControlState({ ariaLabel: 'Dislike this video', ariaPressed: 'true' });
  assert.equal(ytDislikeBefore?.category, 'dislike');
  assert.equal(resolveTransitionEventType(ytDislikeBefore, ytDislikeAfter), 'dislike');
  assert.equal(resolveTransitionEventType(ytDislikeAfter, ytDislikeBefore), 'undislike');

  const ytCommentDislikeBefore = classifyYouTubeControlState({ ariaLabel: 'Dislike this comment', ariaPressed: 'false' });
  const ytCommentDislikeAfter = classifyYouTubeControlState({ ariaLabel: 'Remove dislike', ariaPressed: 'true' });
  assert.equal(resolveTransitionEventType(ytCommentDislikeBefore, ytCommentDislikeAfter), 'dislike');

  const ytSubBefore = classifyYouTubeControlState({ ariaLabel: 'Subscribe to Channels.', textContent: 'Subscribe' });
  const ytSubAfter = classifyYouTubeControlState({ ariaLabel: 'Unsubscribe from Channels.', textContent: 'Subscribed' });
  assert.equal(resolveTransitionEventType(ytSubBefore, ytSubAfter), 'follow');
});

test('extractReadableText preserves inline emoji img alt attributes and spaces', () => {
  const mockTweetText = {
    nodeType: 1,
    tagName: 'DIV',
    textContent: 'Shipping fast  today',
    childNodes: [
      { nodeType: 3, nodeValue: 'Shipping fast ' },
      { nodeType: 1, tagName: 'IMG', getAttribute: (n) => (n === 'alt' ? '🚀' : null), childNodes: [] },
      { nodeType: 3, nodeValue: ' today' },
    ],
  };
  assert.equal(extractReadableText(mockTweetText), 'Shipping fast 🚀 today');

  const emojiOnly = {
    nodeType: 1,
    tagName: 'DIV',
    textContent: '',
    childNodes: [
      { nodeType: 1, tagName: 'IMG', getAttribute: (n) => (n === 'alt' ? '🔥' : null), childNodes: [] },
    ],
  };
  assert.equal(extractReadableText(emojiOnly), '🔥');
});

test('parseStatusUrl, Bluesky/YouTube URLs, and detectBrowserName work accurately', () => {
  const info = parseStatusUrl('https://x.com/rustlang/status/1899999999999');
  assert.equal(info.postId, '1899999999999');
  assert.equal(info.handle, 'rustlang');

  const bsky = parseBskyPostUrl('/profile/atproto.com/post/3lbk9q2z1w');
  assert.equal(bsky.handle, 'atproto.com');
  assert.equal(bsky.postId, '3lbk9q2z1w');
  assert.equal(bsky.postUrl, 'https://bsky.app/profile/atproto.com/post/3lbk9q2z1w');

  const yt = parseYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5s');
  assert.equal(yt.postId, 'dQw4w9WgXcQ');
  assert.equal(yt.postUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');

  const ytComment = parseYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&lc=UgzABC123');
  assert.equal(ytComment.postId, 'dQw4w9WgXcQ#UgzABC123');
  assert.equal(ytComment.postUrl, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&lc=UgzABC123');

  assert.equal(isSupportedPlatformUrl('https://bsky.app/'), true);
  assert.equal(isSupportedPlatformUrl('https://www.youtube.com/watch?v=abc'), true);
  assert.equal(isSupportedPlatformUrl('https://example.com/'), false);

  assert.equal(detectBrowserName('Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36 OPR/114.0.0.0 (Edition gx)'), 'opera_gx');
  assert.equal(detectBrowserName('Mozilla/5.0 Edg/128.0.0.0'), 'edge');
});
