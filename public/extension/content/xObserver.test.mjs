import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const observerPath = path.resolve(process.cwd(), 'extension/content/xObserver.js');

test('xObserver.js is self-contained without dynamic import or ES module syntax', () => {
  const source = fs.readFileSync(observerPath, 'utf8');
  assert.equal(/\bimport\s*\(/.test(source), false, 'Must not use dynamic import()');
  assert.equal(/^\s*import\s+/m.test(source), false, 'Must not use static ES import');
  assert.equal(/^\s*export\s+/m.test(source), false, 'Must not use ES export');
  assert.equal(source.includes('observerLogic.js'), false, 'Must not reference observerLogic.js');
});

test('xObserver.js initializes in content-script VM and captures confirmed state transition', async () => {
  const source = fs.readFileSync(observerPath, 'utf8');

  const listeners = new Map();
  const sentMessages = [];
  let mutationCallback = null;

  class MockElement {
    constructor(attrs = {}, textContent = '') {
      this.attrs = { ...attrs };
      this.textContent = textContent;
      this._closestMap = new Map();
      this._queryMap = new Map();
    }
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }
    setAttribute(name, value) {
      this.attrs[name] = value;
    }
    closest(selector) {
      if (this._closestMap.has(selector)) return this._closestMap.get(selector);
      const wanted = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
      for (const [key, val] of this._closestMap.entries()) {
        const keyParts = String(key).split(',').map((s) => s.trim());
        if (wanted.some((w) => keyParts.includes(w))) return val;
      }
      return null;
    }
    querySelector(selector) {
      return this._queryMap.get(selector) ?? null;
    }
    querySelectorAll(selector) {
      return this._queryMap.get(selector) ?? [];
    }
  }

  class MockMutationObserver {
    constructor(cb) {
      mutationCallback = cb;
      this.disconnected = false;
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }

  const linkEl = new MockElement({ href: '/alice/status/190000000001' });
  const quoteEl = new MockElement({ href: '/bob/status/190000000002' });
  const mediaEl = new MockElement({ 'data-testid': 'tweetPhoto' });
  const textEl = new MockElement({}, 'Local-first check');
  const articleEl = new MockElement({ 'data-testid': 'tweet' });
  articleEl._queryMap.set('a[href*="/status/"]', [linkEl, quoteEl]);
  articleEl._queryMap.set('[data-testid="tweetText"]', textEl);
  articleEl._queryMap.set(
    '[data-testid="tweetPhoto"], [data-testid="videoPlayer"], video, [data-testid="card.wrapper"]',
    mediaEl
  );

  const likeBtn = new MockElement({
    'data-testid': 'like',
    'aria-label': 'Like',
    'aria-pressed': 'false',
  });
  likeBtn._closestMap.set('button, [role="button"]', likeBtn);
  likeBtn._closestMap.set('article[data-testid="tweet"], article', articleEl);
  likeBtn._closestMap.set('article[data-testid="tweet"], [data-testid="UserCell"], main', articleEl);

  const sandbox = {
    Element: MockElement,
    MutationObserver: MockMutationObserver,
    navigator: {
      userAgent: 'Mozilla/5.0 Chrome/128.0.0.0 Safari/537.36 OPR/114.0.0.0 (Edition gx)',
    },
    window: {
      location: { hostname: 'x.com', pathname: '/home', href: 'https://x.com/home', origin: 'https://x.com' },
      setTimeout,
      clearTimeout,
      setInterval: () => 1,
    },
    document: {
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      querySelector() {
        return null;
      },
    },
    chrome: {
      runtime: {
        sendMessage(msg) {
          sentMessages.push(msg);
          return Promise.resolve({ queued: true });
        },
      },
    },
    crypto: globalThis.crypto,
    Date,
    Math,
    WeakMap,
    JSON,
  };

  vm.runInNewContext(source, sandbox);

  assert.ok(listeners.has('pointerdown'), 'pointerdown listener should be registered');
  assert.ok(listeners.has('keydown'), 'keydown listener should be registered');

  listeners.get('pointerdown')({ target: likeBtn });
  assert.equal(typeof mutationCallback, 'function', 'MutationObserver should attach to control scope');

  likeBtn.setAttribute('data-testid', 'unlike');
  likeBtn.setAttribute('aria-label', 'Liked');
  likeBtn.setAttribute('aria-pressed', 'true');
  mutationCallback([]);

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, 'XAL_RECORD_EVENT');
  assert.equal(sentMessages[0].event.platform, 'x');
  assert.equal(sentMessages[0].event.eventType, 'like');
  assert.equal(sentMessages[0].event.postId, '190000000001');
  assert.equal(sentMessages[0].event.postAuthorHandle, 'alice');
  assert.equal(sentMessages[0].event.sourceBrowser, 'opera_gx');
  const rawMeta = JSON.parse(sentMessages[0].event.rawMeta);
  assert.equal(rawMeta.hasMedia, true);
  assert.equal(rawMeta.quotedPostUrl, 'https://x.com/bob/status/190000000002');

  // Simulate React unmounting the old Like button and inserting a new Unlike button inside the tweet scope
  const oldBtn = new MockElement({ 'data-testid': 'like', 'aria-label': '10 Likes. Like', 'aria-pressed': 'false' });
  oldBtn.isConnected = true;
  oldBtn._closestMap.set('button, [role="button"]', oldBtn);
  oldBtn._closestMap.set('article[data-testid="tweet"], article', articleEl);
  oldBtn._closestMap.set('article[data-testid="tweet"], [data-testid="UserCell"], main', articleEl);

  const newBtn = new MockElement({ 'data-testid': 'unlike', 'aria-label': '11 Likes. Liked', 'aria-pressed': 'true' });
  newBtn.isConnected = true;
  newBtn._closestMap.set('article[data-testid="tweet"], article', articleEl);

  listeners.get('click')({ target: oldBtn });
  oldBtn.isConnected = false;
  articleEl._queryMap.set('[data-testid="unlike"], [data-testid="like"]', newBtn);
  mutationCallback([]);

  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[1].event.eventType, 'like');
  assert.equal(sentMessages[1].event.postId, '190000000001');
  assert.equal(sentMessages[1].event.postText, 'Local-first check');

  // Test emoji-only tweet (<img alt="🔥">) inside lightbox modal outside <article>
  const emojiImg = new MockElement({ alt: '🔥' });
  emojiImg.nodeType = 1;
  emojiImg.tagName = 'IMG';
  const emojiTweetText = new MockElement({}, '');
  emojiTweetText.nodeType = 1;
  emojiTweetText.tagName = 'DIV';
  emojiTweetText.childNodes = [emojiImg];

  const lightboxArticle = new MockElement({ 'data-testid': 'tweet' });
  lightboxArticle._queryMap.set('a[href*="/status/"]', [new MockElement({ href: '/carol/status/190000000099' })]);
  lightboxArticle._queryMap.set('[data-testid="tweetText"]', emojiTweetText);

  const modalContainer = new MockElement({ 'aria-modal': 'true' });
  modalContainer._queryMap.set('article[data-testid="tweet"], article, [role="article"]', lightboxArticle);

  const modalLikeBtn = new MockElement({ 'data-testid': 'like', 'aria-label': 'Like', 'aria-pressed': 'false' });
  modalLikeBtn._closestMap.set('button, [role="button"]', modalLikeBtn);
  modalLikeBtn._closestMap.set('[aria-modal="true"]', modalContainer);

  listeners.get('pointerdown')({ target: modalLikeBtn });
  modalLikeBtn.setAttribute('data-testid', 'unlike');
  modalLikeBtn.setAttribute('aria-label', 'Liked');
  modalLikeBtn.setAttribute('aria-pressed', 'true');
  mutationCallback([]);

  assert.equal(sentMessages.length, 3);
  assert.equal(sentMessages[2].event.postId, '190000000099');
  assert.equal(sentMessages[2].event.postText, '🔥');

  // Test auto-translated X post where [data-testid="tweetText"] is absent and caption lives in [lang][dir="auto"]
  const translationHeaderEl = new MockElement({ dir: 'auto' }, 'Translated from Japanese');
  const translatedCaptionEl = new MockElement({ lang: 'en', dir: 'auto' }, 'A mermaid mom who loves her daughter');
  const translatedArticle = new MockElement({ 'data-testid': 'tweet' });
  translatedArticle._queryMap.set('a[href*="/status/"]', [new MockElement({ href: '/artist_jp/status/190000000123' })]);
  translatedArticle._queryMap.set('[lang][dir="auto"], [dir="auto"][lang]', [translationHeaderEl, translatedCaptionEl]);

  const transLikeBtn = new MockElement({ 'data-testid': 'like', 'aria-label': 'Like', 'aria-pressed': 'false' });
  transLikeBtn._closestMap.set('button, [role="button"]', transLikeBtn);
  transLikeBtn._closestMap.set('article[data-testid="tweet"], article', translatedArticle);
  transLikeBtn._closestMap.set('article[data-testid="tweet"], [data-testid="UserCell"], main', translatedArticle);

  listeners.get('pointerdown')({ target: transLikeBtn });
  transLikeBtn.setAttribute('data-testid', 'unlike');
  transLikeBtn.setAttribute('aria-label', 'Liked');
  transLikeBtn.setAttribute('aria-pressed', 'true');
  mutationCallback([]);

  assert.equal(sentMessages.length, 4);
  assert.equal(sentMessages[3].event.postId, '190000000123');
  assert.equal(sentMessages[3].event.postText, 'A mermaid mom who loves her daughter');

  // Test inline Japanese + emoji caption wrapped with translation banner inside tweetText
  const jpBannerCaption = new MockElement(
    { 'data-testid': 'tweetText' },
    'Translated from Japanese Show original 娘を愛する人魚のお母さん 🧜‍♀️'
  );
  // Even if X wraps tweetText inside a clickable role="button" ancestor, explicit tweetText must still be captured
  jpBannerCaption._closestMap.set(
    '[data-testid="User-Name"], [data-testid="UserCell"], [data-testid="socialContext"], [data-testid="caret"], [data-testid="app-text-transition-container"], [role="group"], nav, time, button, [role="button"], [data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="reply"], [data-testid="retweet"], [data-testid="like"], [data-testid="unlike"], [data-testid="bookmark"], [data-testid="removeBookmark"]',
    new MockElement({ role: 'button' })
  );
  const jpArticle = new MockElement({ 'data-testid': 'tweet' });
  jpArticle._queryMap.set('a[href*="/status/"]', [new MockElement({ href: '/artist_jp/status/190000000124' })]);
  jpArticle._queryMap.set('[data-testid="tweetText"]', [jpBannerCaption]);

  const jpLikeBtn = new MockElement({ 'data-testid': 'like', 'aria-label': 'Like', 'aria-pressed': 'false' });
  jpLikeBtn._closestMap.set('button, [role="button"]', jpLikeBtn);
  jpLikeBtn._closestMap.set('article[data-testid="tweet"], article', jpArticle);
  jpLikeBtn._closestMap.set('article[data-testid="tweet"], [data-testid="UserCell"], main', jpArticle);

  listeners.get('pointerdown')({ target: jpLikeBtn });
  // Simulate React clearing tweetText before mutation callback fires (preClick snapshot must save it)
  jpArticle._queryMap.delete('[data-testid="tweetText"]');
  jpLikeBtn.setAttribute('data-testid', 'unlike');
  jpLikeBtn.setAttribute('aria-label', 'Liked');
  jpLikeBtn.setAttribute('aria-pressed', 'true');
  mutationCallback([]);

  assert.equal(sentMessages.length, 5);
  assert.equal(sentMessages[4].event.postId, '190000000124');
  assert.equal(sentMessages[4].event.postText, '娘を愛する人魚のお母さん 🧜‍♀️');
  assert.match(JSON.parse(sentMessages[4].event.rawMeta).textDebug.src, /^preClick:/);

  // Test X status/photo page document.title fallback when container has no caption nodes at all
  sandbox.window.location.pathname = '/artist_jp/status/190000000125/photo/1';
  sandbox.document.title = 'Artist on X: "Caption from title fallback https://t.co/abc" / X';
  const emptyArticle = new MockElement({ 'data-testid': 'tweet' });
  emptyArticle._queryMap.set('a[href*="/status/"]', [new MockElement({ href: '/artist_jp/status/190000000125' })]);
  const emptyLikeBtn = new MockElement({ 'data-testid': 'like', 'aria-label': 'Like', 'aria-pressed': 'false' });
  emptyLikeBtn._closestMap.set('button, [role="button"]', emptyLikeBtn);
  emptyLikeBtn._closestMap.set('article[data-testid="tweet"], article', emptyArticle);
  emptyLikeBtn._closestMap.set('article[data-testid="tweet"], [data-testid="UserCell"], main', emptyArticle);

  listeners.get('pointerdown')({ target: emptyLikeBtn });
  emptyLikeBtn.setAttribute('data-testid', 'unlike');
  emptyLikeBtn.setAttribute('aria-label', 'Liked');
  emptyLikeBtn.setAttribute('aria-pressed', 'true');
  mutationCallback([]);

  assert.equal(sentMessages.length, 6);
  assert.equal(sentMessages[5].event.postId, '190000000125');
  assert.equal(sentMessages[5].event.postText, 'Caption from title fallback');
  assert.equal(JSON.parse(sentMessages[5].event.rawMeta).textDebug.src, 'documentTitle');
});

test('xObserver.js tracks YouTube dislikes, subscriptions, video title, and comment submissions', async () => {
  const source = fs.readFileSync(observerPath, 'utf8');
  const listeners = new Map();
  const sentMessages = [];
  let mutationCallback = null;

  class MockElement {
    constructor(attrs = {}, textContent = '') {
      this.attrs = { ...attrs };
      this.textContent = textContent;
      this.isConnected = true;
      this._closestMap = new Map();
      this._queryMap = new Map();
    }
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }
    setAttribute(name, value) {
      this.attrs[name] = value;
    }
    closest(selector) {
      return this._closestMap.get(selector) ?? null;
    }
    querySelector(selector) {
      return this._queryMap.get(selector) ?? null;
    }
    querySelectorAll(selector) {
      return this._queryMap.get(selector) ?? [];
    }
  }

  class MockMutationObserver {
    constructor(cb) {
      mutationCallback = cb;
    }
    observe() {}
    disconnect() {}
  }

  const channelLink = new MockElement({ href: '/@systemseng' }, 'Systems Eng');
  const docTitleMap = new Map([
    ['#owner #channel-name a, ytd-channel-name a', channelLink],
  ]);

  const dislikeBtn = new MockElement({ 'aria-label': 'Dislike this video', 'aria-pressed': 'false' });
  const ytScope = new MockElement({});
  dislikeBtn._closestMap.set(
    'like-button-view-model button, dislike-button-view-model button, #like-button button, #dislike-button button, #subscribe-button button, yt-subscribe-button-view-model button, ytd-subscribe-button-renderer button',
    dislikeBtn
  );
  dislikeBtn._closestMap.set(
    'ytd-comment-view-model, ytd-comment-renderer, ytd-watch-metadata, #above-the-fold, ytd-reel-player-overlay-renderer, ytd-reel-video-renderer, ytd-channel-renderer, #page-header, main',
    ytScope
  );

  const commentInput = new MockElement({}, 'Great explanation of WAL checkpoints');
  const submitBtn = new MockElement({ 'aria-label': 'Comment' });
  const commentBox = new MockElement({});
  commentBox._queryMap.set('#contenteditable-root, textarea', commentInput);
  submitBtn._closestMap.set(
    '#submit-button button, #submit-button tp-yt-paper-button, ytd-button-renderer#submit-button button, button[aria-label="Comment"], button[aria-label="Reply"]',
    submitBtn
  );
  submitBtn._closestMap.set('ytd-commentbox, yt-commentbox, ytd-comment-dialog-renderer', commentBox);

  const sandbox = {
    Element: MockElement,
    MutationObserver: MockMutationObserver,
    URL,
    navigator: { userAgent: 'Mozilla/5.0 Chrome/128.0.0.0' },
    window: {
      location: {
        hostname: 'www.youtube.com',
        pathname: '/watch',
        href: 'https://www.youtube.com/watch?v=abc123XYZ',
        origin: 'https://www.youtube.com',
      },
      setTimeout,
      clearTimeout,
      setInterval: () => 1,
    },
    document: {
      title: 'SQLite WAL Internals - YouTube',
      addEventListener(type, fn) {
        listeners.set(type, fn);
      },
      querySelector(sel) {
        return docTitleMap.get(sel) ?? null;
      },
      querySelectorAll() {
        return [];
      },
    },
    chrome: {
      runtime: {
        sendMessage(msg) {
          sentMessages.push(msg);
          return Promise.resolve({ queued: true });
        },
      },
    },
    crypto: globalThis.crypto,
    Date,
    Math,
    WeakMap,
    WeakSet,
    Map,
    Set,
    JSON,
  };

  vm.runInNewContext(source, sandbox);

  listeners.get('pointerdown')({ target: dislikeBtn });
  dislikeBtn.setAttribute('aria-pressed', 'true');
  mutationCallback([]);

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].event.platform, 'youtube');
  assert.equal(sentMessages[0].event.eventType, 'dislike');
  assert.equal(sentMessages[0].event.postId, 'abc123XYZ');
  assert.equal(sentMessages[0].event.postText, 'SQLite WAL Internals');
  assert.equal(sentMessages[0].event.postAuthorHandle, 'systemseng');

  listeners.get('click')({ target: submitBtn });
  commentInput.textContent = '';
  mutationCallback([]);

  assert.equal(sentMessages.length, 2);
  assert.equal(sentMessages[1].event.platform, 'youtube');
  assert.equal(sentMessages[1].event.eventType, 'comment');
  assert.equal(sentMessages[1].event.postId, 'abc123XYZ');
  assert.equal(sentMessages[1].event.postText, 'Great explanation of WAL checkpoints');
});

test('xObserver.js answers XAL_EXTRACT_CAPTIONS_FOR_IDS and XAL_EXTRACT_CAPTION_FOR_POST using caption extractor', () => {
  const source = fs.readFileSync(observerPath, 'utf8');
  let runtimeListener = null;

  class MockElement {
    constructor(attrs = {}, textContent = '') {
      this.attrs = { ...attrs };
      this.textContent = textContent;
      this._queryMap = new Map();
      this._closestMap = new Map();
    }
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }
    closest(selector) {
      return this._closestMap.get(selector) ?? null;
    }
    querySelector(selector) {
      const val = this._queryMap.get(selector);
      if (Array.isArray(val)) return val[0] ?? null;
      return val ?? null;
    }
    querySelectorAll(selector) {
      const val = this._queryMap.get(selector);
      if (Array.isArray(val)) return val;
      return val ? [val] : [];
    }
  }

  const artValid = new MockElement({ 'data-testid': 'tweet' });
  artValid._queryMap.set('a[href*="/status/"]', [new MockElement({ href: '/alice/status/20001' })]);
  artValid._queryMap.set('[data-testid="tweetText"]', [
    new MockElement({}, 'Translated from Japanese Show original Mermaid illustration'),
  ]);

  const artPlaceholder = new MockElement({ 'data-testid': 'tweet' });
  artPlaceholder._queryMap.set('a[href*="/status/"]', [new MockElement({ href: '/bob/status/20002' })]);
  artPlaceholder._queryMap.set('[data-testid="tweetText"]', [new MockElement({}, '[Media] @bob')]);

  const sandbox = {
    Element: MockElement,
    MutationObserver: class { observe() {} disconnect() {} },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/128.0.0.0' },
    window: {
      location: { hostname: 'x.com', pathname: '/home', href: 'https://x.com/home', origin: 'https://x.com' },
      setTimeout,
      clearTimeout,
      setInterval: () => 1,
    },
    document: {
      title: 'Home / X',
      addEventListener() {},
      querySelector() {
        return null;
      },
      querySelectorAll(sel) {
        if (sel === 'article[data-testid="tweet"], article, [role="article"]') {
          return [artValid, artPlaceholder];
        }
        return [];
      },
    },
    chrome: {
      runtime: {
        id: 'test-ext',
        onMessage: {
          addListener(fn) {
            runtimeListener = fn;
          },
          removeListener() {},
        },
        sendMessage() {
          return Promise.resolve({ ok: true });
        },
      },
    },
    crypto: globalThis.crypto,
    Date,
    Math,
    WeakMap,
    WeakSet,
    Map,
    Set,
    JSON,
  };

  vm.runInNewContext(source, sandbox);
  assert.equal(typeof runtimeListener, 'function');

  let batchResp = null;
  runtimeListener(
    { type: 'XAL_EXTRACT_CAPTIONS_FOR_IDS', postIds: ['20001', '20002'] },
    {},
    (res) => {
      batchResp = res;
    }
  );
  assert.equal(batchResp.found.length, 1);
  assert.equal(batchResp.found[0].postId, '20001');
  assert.equal(batchResp.found[0].postText, 'Mermaid illustration');

  let singleResp = null;
  runtimeListener(
    { type: 'XAL_EXTRACT_CAPTION_FOR_POST', postId: '20001' },
    {},
    (res) => {
      singleResp = res;
    }
  );
  assert.equal(singleResp.found.postId, '20001');
  assert.equal(singleResp.found.postText, 'Mermaid illustration');

  // Document-title fallback on a status page with no rendered article caption
  sandbox.window.location.pathname = '/carol/status/20003';
  sandbox.document.title = 'Carol on X: "Caption from title https://t.co/xyz" / X';
  let fallbackResp = null;
  runtimeListener(
    { type: 'XAL_EXTRACT_CAPTION_FOR_POST', postId: '20003' },
    {},
    (res) => {
      fallbackResp = res;
    }
  );
  assert.equal(fallbackResp.found.postId, '20003');
  assert.equal(fallbackResp.found.postText, 'Caption from title');
});

test('xObserver.js answers XAL_SCAN_CATCHUP for likes, bookmarks, and following with dedupe', () => {
  const source = fs.readFileSync(observerPath, 'utf8');
  let runtimeListener = null;
  const sentMessages = [];

  class MockElement {
    constructor(attrs = {}, textContent = '') {
      this.attrs = { ...attrs };
      this.textContent = textContent;
      this._queryMap = new Map();
      this._closestMap = new Map();
    }
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }
    closest(selector) {
      if (this._closestMap.has(selector)) return this._closestMap.get(selector);
      const wanted = String(selector).split(',').map((s) => s.trim()).filter(Boolean);
      for (const [key, val] of this._closestMap.entries()) {
        const keyParts = String(key).split(',').map((s) => s.trim());
        if (wanted.some((w) => keyParts.includes(w))) return val;
      }
      return null;
    }
    querySelector(selector) {
      const val = this._queryMap.get(selector);
      if (Array.isArray(val)) return val[0] ?? null;
      return val ?? null;
    }
    querySelectorAll(selector) {
      const val = this._queryMap.get(selector);
      if (Array.isArray(val)) return val;
      return val ? [val] : [];
    }
  }

  const likedArticle = new MockElement({ 'data-testid': 'tweet' });
  likedArticle._queryMap.set('a[href*="/status/"]', [new MockElement({ href: '/alice/status/30001' })]);
  likedArticle._queryMap.set('[data-testid="tweetText"]', [new MockElement({}, 'Liked from phone')]);
  const unlikeBtn = new MockElement({ 'data-testid': 'like', 'aria-pressed': 'true' });
  unlikeBtn._closestMap.set('[role="article"]', likedArticle);
  const inactiveBtn = new MockElement({ 'data-testid': 'like', 'aria-pressed': 'false' });

  const bookmarkedArticle = new MockElement({ 'data-testid': 'tweet' });
  bookmarkedArticle._queryMap.set('a[href*="/status/"]', [new MockElement({ href: '/bob/status/30002' })]);
  bookmarkedArticle._queryMap.set('[data-testid="tweetText"]', [new MockElement({}, 'Bookmarked on phone')]);
  inactiveBtn._closestMap.set('[role="article"]', bookmarkedArticle);
  const removeBookmarkBtn = new MockElement({ 'data-testid': 'removeBookmark', 'aria-label': 'Bookmarked' });
  removeBookmarkBtn._closestMap.set('article[data-testid="tweet"], article', bookmarkedArticle);

  const userCell = new MockElement({ 'data-testid': 'UserCell' }, 'Carol @carol_dev');
  userCell._queryMap.set('a[href^="/"] span', new MockElement({}, 'Carol'));
  const unfollowBtn = new MockElement({ 'data-testid': '12345-unfollow', 'aria-label': 'Following @carol_dev' });
  unfollowBtn._closestMap.set('[data-testid="UserCell"]', userCell);

  const sandbox = {
    Element: MockElement,
    MutationObserver: class { observe() {} disconnect() {} },
    navigator: { userAgent: 'Mozilla/5.0 Chrome/128.0.0.0' },
    window: {
      location: { hostname: 'x.com', pathname: '/i/bookmarks', href: 'https://x.com/i/bookmarks', origin: 'https://x.com' },
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
    },
    document: {
      title: 'Bookmarks / X',
      addEventListener() {},
      querySelector() {
        return null;
      },
      querySelectorAll(sel) {
        if (sel === '[data-testid="unlike"], [data-testid="like"], button[aria-label*="liked" i], button[aria-label*="unlike" i], [role="button"][aria-label*="liked" i], [role="button"][aria-label*="unlike" i]') return [inactiveBtn, unlikeBtn];
        if (sel === 'article[data-testid="tweet"] [data-testid="removeBookmark"]') return [removeBookmarkBtn];
        if (sel === '[data-testid="UserCell"] [data-testid$="-unfollow"], [data-testid="UserCell"] [data-testid="unfollow"]') {
          return [unfollowBtn];
        }
        return [];
      },
    },
    chrome: {
      runtime: {
        id: 'test-ext',
        onMessage: {
          addListener(fn) {
            runtimeListener = fn;
          },
          removeListener() {},
        },
        sendMessage(msg) {
          sentMessages.push(msg);
          return Promise.resolve({ ok: true });
        },
      },
    },
    crypto: globalThis.crypto,
    Date,
    Math,
    WeakMap,
    WeakSet,
    Map,
    Set,
    JSON,
  };

  vm.runInNewContext(source, sandbox);

  let firstResp = null;
  runtimeListener({ type: 'XAL_SCAN_CATCHUP' }, {}, (res) => {
    firstResp = res;
  });
  assert.equal(firstResp.found, 3);
  assert.equal(firstResp.likes, 1);
  assert.equal(firstResp.bookmarks, 1);
  assert.equal(firstResp.follows, 1);
  assert.equal(firstResp.pageKind, 'bookmarks');

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, 'XAL_RECORD_BATCH');
  const keys = Array.from(sentMessages[0].events, (e) => e.dedupeKey);
  assert.deepEqual(keys, [
    'sync:x:like:post:30001',
    'sync:x:bookmark:post:30002',
    'sync:x:follow:user:carol_dev',
  ]);

  let secondResp = null;
  runtimeListener({ type: 'XAL_SCAN_CATCHUP' }, {}, (res) => {
    secondResp = res;
  });
  assert.equal(secondResp.found, 0);
  assert.equal(sentMessages.length, 1);
});
