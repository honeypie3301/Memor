import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyControlState,
  resolveTransitionEventType,
  parseStatusUrl,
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

test('parseStatusUrl and detectBrowserName handle X URLs and Opera GX UA', () => {
  const info = parseStatusUrl('https://x.com/rustlang/status/1899999999999');
  assert.equal(info.postId, '1899999999999');
  assert.equal(info.handle, 'rustlang');
  assert.equal(detectBrowserName('Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36 OPR/114.0.0.0 (Edition gx)'), 'opera_gx');
  assert.equal(detectBrowserName('Mozilla/5.0 Edg/128.0.0.0'), 'edge');
});
