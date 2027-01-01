import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

test('Reddit Catch-Up emits bridge records for profile comments and post cards without a permalink', () => {
  const makeRow = (kind, attrs, body) => ({
    matches: (selector) => selector.split(',').some((part) => part.trim() === kind),
    getAttribute: (name) => attrs[name] ?? null,
    querySelector: (selector) => selector.includes('[slot="comment"]') ? { textContent: body } : null,
    querySelectorAll: () => [],
    closest: () => null,
  });
  const profileComment = makeRow('shreddit-profile-comment', {
    'comment-id': 'reply123', 'post-id': 't3_parent123', author: 'u/reader',
  }, 'Verified profile comment');
  const savedPost = makeRow('shreddit-post', { id: 't3_saved123', 'post-title': 'A saved link post' });
  const location = new URL('https://www.reddit.com/user/reader/comments/');
  let handleMessage;
  const document = {
    querySelector: (selector) => selector === 'shreddit-app[logged-in-username]'
      ? { getAttribute: () => 'reader' } : null,
    querySelectorAll: () => location.pathname.endsWith('/saved/') ? [savedPost] : [profileComment],
    addEventListener() {},
  };
  const context = vm.createContext({
    URL, location, document, crypto: webcrypto, navigator: { userAgent: 'Chrome' },
    chrome: { runtime: { id: 'memor', onMessage: { addListener(listener) { handleMessage = listener; } } } },
  });
  for (const script of ['socialCapture.js', 'redditObserver.js']) {
    vm.runInContext(fs.readFileSync(new URL(script, import.meta.url), 'utf8'), context);
  }
  const scan = (view) => {
    location.pathname = `/user/reader/${view}/`;
    let response;
    handleMessage({ type: 'XAL_AUTO_HISTORY_PAGE', view, account: 'reader' }, { id: 'memor' }, (value) => { response = value; });
    return response.events[0];
  };
  const comment = scan('comments');
  assert.equal(comment.platform, 'reddit');
  assert.equal(comment.accountUsername, 'reader');
  assert.equal(comment.sourceOrigin, 'live_extension');
  assert.equal(comment.postId, 't1_reply123');
  assert.equal(comment.postUrl, 'https://www.reddit.com/comments/parent123/_/reply123/');
  assert.equal(comment.postText, 'Verified profile comment');
  const saved = scan('saved');
  assert.equal(saved.eventType, 'bookmark');
  assert.equal(saved.postId, 't3_saved123');
  assert.equal(saved.postUrl, 'https://www.reddit.com/comments/saved123/');
});

test('Reddit observes confirmed vote changes and records removals when the vote switches or clears', async () => {
  const listeners = new Map();
  const events = [];
  let vote = 'NONE';
  const attrs = {
    'post-id': 't3_abc', 'permalink': '/r/test/comments/abc/example/',
    'post-title': 'Example', 'author': 'another',
  };
  const row = {
    getAttribute: (key) => key === 'vote-state' ? vote : attrs[key] || null,
    matches: (selector) => selector.startsWith('shreddit-post'), querySelector: () => null,
    isConnected: true,
  };
  const location = new URL('https://www.reddit.com/r/test/comments/abc/example/');
  const document = {
    querySelector: (selector) => selector === 'shreddit-app[logged-in-username]'
      ? { getAttribute: (name) => name === 'logged-in-username' ? 'captured_user' : null } : null,
    querySelectorAll: () => [row],
    addEventListener: (name, listener) => listeners.set(name, listener),
  };
  let check;
  vm.runInNewContext(fs.readFileSync(new URL('./redditObserver.js', import.meta.url), 'utf8'), {
    URL, location, document,
    memorSocialCapture: {
      emit: (eventType, account, item) => events.push([eventType, account, item.id]),
      waitFor: (predicate) => new Promise((resolve) => { check = () => resolve(predicate()); }),
    },
    chrome: { runtime: { id: 'memor', onMessage: { addListener() {} } } },
  });

  async function click(direction, after) {
    const button = {
      matches: (selector) => selector.startsWith('button'),
      getAttribute: (name) => name === 'aria-label' ? direction + 'vote' : null,
      hasAttribute: () => false,
    };
    listeners.get('click')({ composedPath: () => [button, row] });
    vote = after;
    check();
    await Promise.resolve();
  }
  await click('Up', 'UP');
  await click('Down', 'DOWN');
  await click('Down', 'NONE');
  assert.deepEqual(events.map(([type]) => type), ['like', 'unlike', 'dislike', 'undislike']);
  assert.ok(events.every(([, account, id]) => account === 'captured_user' && id === 't3_abc'));
});
