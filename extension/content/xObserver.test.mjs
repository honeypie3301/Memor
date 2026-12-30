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
      this.disconnected = false;
    }
    observe() {}
    disconnect() {
      this.disconnected = true;
    }
  }

  const linkEl = new MockElement({ href: '/alice/status/190000000001' });
  const textEl = new MockElement({}, 'Local-first check');
  const articleEl = new MockElement({ 'data-testid': 'tweet' });
  articleEl._queryMap.set('a[href*="/status/"]', [linkEl]);
  articleEl._queryMap.set('[data-testid="tweetText"]', textEl);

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
});

