import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const script = readFileSync(new URL('./personalHistory.js', import.meta.url), 'utf8');
const sites = readFileSync(new URL('./personalPlatforms.js', import.meta.url), 'utf8');
const navigation = readFileSync(new URL('./historyViewport.js', import.meta.url), 'utf8');
const hints = readFileSync(new URL('./controlHints.js', import.meta.url), 'utf8');

function historyFixture(platform, url, profilePath, items, options = {}) {
  const location = new URL(url);
  const root = {
    querySelector: () => null,
    querySelectorAll(selector) {
      if (selector === 'button, a[href], [role="button"], [role="link"]') return options.pager ? [options.pager] : [];
      if (selector === 'img[src*="ig_cache_key"]') return options.tiles || [];
      if (selector.startsWith('[role="progressbar"]')) return options.indicators || [];
      return selector === 'a[href]' ? items.map(([href, text, rating, heading]) => ({
        href: location.origin + href,
        innerText: text,
        querySelector: () => null,
        closest: () => ({ querySelector: (query) => query.startsWith('h3') ?
          (heading ? { textContent: heading } : null) : (rating ? { innerText: rating } : null) }),
      })) : [];
    },
  };
  let handler;
  let clickHandler;
  const listeners = new Map();
  let scrolled = 0;
  const queued = [];
  const timers = [];
  let now = 1000;
  const context = vm.createContext({
    URL, location, atob, crypto: webcrypto,
    Date: class extends Date { static now() { return now; } },
    MutationObserver: options.observe ? class { observe() {} } : undefined,
    fetch: options.fetch, AbortSignal,
    setTimeout(fn) { timers.push(fn); },
    document: {
      addEventListener(name, callback) {
        listeners.set(name, callback);
        if (name === 'click') clickHandler = callback;
      },
      title: 'Test item',
      querySelector: (selector) => selector.startsWith('main') ? root : null,
      querySelectorAll: (selector) => selector.startsWith('[role="tooltip"]') ? options.tooltips?.() || [] :
        selector.includes('a[href]') || selector.includes('header-profile') || selector.includes('imdbHeader')
        ? [{ href: location.origin + profilePath, innerText: 'Profile' }] : [],
    },
    chrome: { runtime: {
      id: 'memor', onMessage: { addListener(listener) { handler = listener; } },
      async sendMessage(message) { queued.push(message); return { queued: message.events?.length ?? true }; },
    } },
    memorHistoryViewport: () => ({ signature: 'first', rows: items.length + (options.tiles?.length || 0),
      scroll() { scrolled += 1; return true; } }),
  });
  vm.runInContext(sites, context);
  const viewport = context.memorHistoryViewport;
  vm.runInContext(navigation, context);
  context.memorHistoryViewport = viewport;
  vm.runInContext(hints, context);
  vm.runInContext(script, context);
  return {
    account() {
      return new Promise((resolve) => handler({ type: 'XAL_AUTO_HISTORY_ACCOUNT' }, { id: 'memor' }, resolve));
    },
    read(view, account, extra = {}) {
      let response;
      handler({ type: 'XAL_AUTO_HISTORY_PAGE', platform, view, account, ...extra },
        { id: 'memor' }, (value) => { response = value; });
      return response;
    },
    scrolled: () => scrolled,
    click: (...path) => clickHandler({ isTrusted: true, clientX: 50, clientY: 50, composedPath: () => path }),
    hover: (...path) => listeners.get('pointerover')?.({ isTrusted: true, pointerType: 'mouse', composedPath: () => path }),
    emit: (name, detail) => listeners.get(name)?.({ detail: JSON.stringify(detail) }),
    confirm: () => { now += 150; return timers.shift()?.(); },
    queued,
  };
}

test('Instagram captures liked posts and scrolls only from the acknowledged viewport', () => {
  const page = historyFixture('instagram', 'https://www.instagram.com/your_activity/interactions/likes/',
    '/reader/', [['/p/post_123/', 'Post']]);
  assert.equal(page.read('likes', 'someone-else').loading, true);
  assert.equal(page.read('likes', 'reader').events[0].postId, 'post_123');
  page.read('likes', 'reader', { scroll: true, signature: 'older' });
  assert.equal(page.scrolled(), 0);
  page.read('likes', 'reader', { scroll: true, signature: 'first' });
  assert.equal(page.scrolled(), 1);
});

test('Instagram decodes a linkless Likes tile and ignores a hidden progress indicator', () => {
  const key = btoa('1234567890123456789_2468').replace(/=+$/, '');
  const tile = {
    src: `https://scontent.cdninstagram.com/thumbnail.jpg?ig_cache_key=${key}`,
    alt: 'Visible description',
    closest: (selector) => selector.startsWith('[role="button"]') ? {} : null,
  };
  const hidden = { getClientRects: () => [] };
  const unrelated = { getClientRects: () => [{}], closest: () => ({}) };
  const page = historyFixture('instagram', 'https://www.instagram.com/your_activity/interactions/likes/',
    '/reader/', [], { tiles: [tile], indicators: [hidden, unrelated] });
  const response = page.read('likes', 'reader');
  assert.equal(response.tiles, 1);
  assert.equal(response.unreadable, 0);
  assert.equal(response.busy, false);
  assert.equal(response.events[0].postUrl, 'https://www.instagram.com/p/BEiEPR96YEV/');
  assert.equal(response.events[0].postText, null);
  assert.equal(JSON.parse(response.events[0].rawMeta).permalinkSource, 'activity_thumbnail');
  page.read('likes', 'reader', { scroll: true, signature: 'first' });
  assert.equal(page.scrolled(), 1);
});

test('Instagram sends a live event to the queue after the post control changes state', () => {
  const page = historyFixture('instagram', 'https://www.instagram.com/p/post_123/', '/reader/', []);
  let label = 'Like';
  const control = {
    matches: () => true,
    getAttribute: () => label,
    closest: () => null,
    querySelector: () => null,
    isConnected: true,
  };
  page.click(control);
  page.confirm();
  assert.equal(page.queued.length, 0);
  label = 'Unlike';
  page.confirm();
  assert.equal(page.queued.length, 0);
  page.confirm();
  assert.equal(page.queued[0].type, 'XAL_RECORD_EVENT');
  assert.equal(page.queued[0].event.platform, 'instagram');
  assert.equal(page.queued[0].event.eventType, 'like');
  assert.equal(page.queued[0].event.postId, 'post_123');
});

test('IMDb captures the user rating without treating a title with no user score as rated', () => {
  const page = historyFixture('imdb', 'https://www.imdb.com/user/ur123/ratings/', '/user/ur123/',
    [['/title/tt123/', 'Sample film', '8'], ['/title/tt456/', 'Missing score']]);
  const result = page.read('ratings', 'ur123');
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].eventType, 'rating');
  assert.equal(JSON.parse(result.events[0].rawMeta).rating, 8);
  assert.equal(result.unreadable, 1);
});

test('IMDb titles come from the card heading even when the first link is an empty poster link', () => {
  const page = historyFixture('imdb', 'https://www.imdb.com/user/ur123/ratings/', '/user/ur123/',
    [['/title/tt123/', '', '8', '17. The Real Title'], ['/title/tt123/', 'Trailer', '8', '17. The Real Title']]);
  const result = page.read('ratings', 'ur123');
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].postText, 'The Real Title · 8/10');
  assert.equal(JSON.parse(result.events[0].rawMeta).mediaTitle, 'The Real Title');
});

test('Instagram queues a click confirmed by the site even without a readable profile label', () => {
  const page = historyFixture('instagram', 'https://www.instagram.com/', '/accounts/', []);
  page.click({ matches: (selector) => selector.startsWith('article'), querySelector: () => null, querySelectorAll: () => [] });
  page.emit('memor:instagram-action-confirmed', { mediaId: '1234567890123456789', actorId: '987', action: 'like' });
  assert.equal(page.queued.length, 1);
  assert.equal(page.queued[0].event.postUrl, 'https://www.instagram.com/p/BEiEPR96YEV/');
  assert.equal(page.queued[0].event.accountUsername, null);
});

test('Instagram saves use the confirmed caption as Timeline text', () => {
  const page = historyFixture('instagram', 'https://www.instagram.com/', '/accounts/', []);
  page.click({ matches: (selector) => selector.startsWith('article'), querySelector: () => null, querySelectorAll: () => [] });
  page.emit('memor:instagram-action-confirmed', {
    mediaId: '1234567890123456789', actorId: '987', action: 'save', caption: 'The post caption',
  });
  assert.equal(page.queued[0].event.eventType, 'bookmark');
  assert.equal(page.queued[0].event.postText, 'The post caption');
  assert.equal(page.queued[0].event.postUrl, 'https://www.instagram.com/p/BEiEPR96YEV/');
});

test('Instagram uses a new nearby hover tooltip to identify an unlabeled save button', () => {
  const tooltips = [];
  const page = historyFixture('instagram', 'https://www.instagram.com/p/BEiEPR96YEV/', '/reader/', [],
    { tooltips: () => tooltips });
  let pressed = false;
  const button = { isConnected: true, matches: (selector) => selector.startsWith('button'),
    getAttribute: (name) => name === 'aria-pressed' ? String(pressed) : null,
    closest: () => null, querySelector: () => null, querySelectorAll: () => [] };
  page.hover(button);
  tooltips.push({ textContent: 'Save', getClientRects: () => [{}],
    getBoundingClientRect: () => ({ left: 50, right: 70, top: 60, bottom: 75 }) });
  page.click(button);
  page.confirm();
  assert.equal(page.queued.length, 0);
  pressed = true;
  page.confirm();
  page.confirm();
  assert.equal(page.queued[0].event.eventType, 'bookmark');
});

test('Instagram records confirmed reposts and Direct shares for the clicked post', () => {
  const page = historyFixture('instagram', 'https://www.instagram.com/p/BEiEPR96YEV/', '/reader/', []);
  const button = (label) => ({ matches: (selector) => selector.startsWith('button'),
    getAttribute: (name) => name === 'aria-label' ? label : null, closest: () => null, querySelector: () => null,
    querySelectorAll: () => [] });
  page.click(button('Repost'));
  page.emit('memor:instagram-action-confirmed', { mediaId: '1234567890123456789', action: 'repost' });
  page.click(button('Share'));
  assert.equal(page.queued.length, 1);
  page.emit('memor:instagram-action-confirmed', { mediaId: '1234567890123456790', action: 'share' });
  assert.equal(page.queued.length, 1);
  page.emit('memor:instagram-action-confirmed', { mediaId: '1234567890123456789', action: 'share' });
  assert.deepEqual(page.queued.map(({ event }) => event.eventType), ['repost', 'share']);
});

test('Instagram discovers the signed-in account from owned settings without profile controls', async () => {
  const page = historyFixture('instagram', 'https://www.instagram.com/another_user/', '/accounts/', [], {
    async fetch(url) {
      assert.equal(url, '/accounts/edit/');
      return { ok: true, url: 'https://www.instagram.com/accounts/edit/',
        async text() { return '<script type="application/json" data-sjs>{"define":[["PolarisViewer",[],{"id":"42","data":{"id":"42","username":"actual_viewer"}}]]}</script>'; } };
    },
  });
  assert.equal((await page.account()).account, 'actual_viewer');
});

test('IMDb identifies a plain Next control from its numbered pagination footer', () => {
  let clicks = 0;
  const next = {
    getAttribute: () => null,
    textContent: 'Next',
    closest: () => null,
    parentElement: { textContent: 'Previous 1 of 3 Next' },
    click() { clicks += 1; },
  };
  const page = historyFixture('imdb', 'https://www.imdb.com/user/ur123/ratings/', '/user/ur123/',
    [['/title/tt123/', 'Sample film', '8']], { pager: next });
  const view = page.read('ratings', 'ur123');
  assert.equal(view.canAdvance, true);
  assert.equal(view.events.length, 1);
  assert.equal(page.read('ratings', 'ur123', { advance: true, signature: 'stale' }).moved, false);
  assert.equal(page.read('ratings', 'ur123', { advance: true, signature: view.signature }).moved, true);
  assert.equal(clicks, 1);
});

test('IMDb gets the signed-in user from the profile redirect when its menu has no user link', async () => {
  const page = historyFixture('imdb', 'https://www.imdb.com/', '/profile/', [], {
    async fetch(url) {
      assert.equal(url, '/profile/');
      return { ok: true, redirected: true, url: 'https://www.imdb.com/user/p.exampleprofile123456789/' };
    },
  });
  assert.equal((await page.account()).account, 'p.exampleprofile123456789');
});

test('IMDb queues the already-loaded ratings only when they belong to the signed-in modern profile', async () => {
  const id = 'p.exampleprofile123456789';
  const publicRatings = 'https://www.imdb.com/user/p.differentprofile123456/ratings/';
  const ownRatings = `https://www.imdb.com/user/${id}/ratings/`;
  for (const [url, expected] of [[ownRatings, 1], [publicRatings, 0]]) {
    const page = historyFixture('imdb', url, `/user/${id}/`, [['/title/tt123/', 'Sample', '8']], { observe: true });
    page.confirm();
    await new Promise(setImmediate);
    assert.equal(page.queued.length, expected);
    if (expected) assert.equal(page.queued[0].events[0].accountUsername, id);
  }
});

test('Pinterest recognizes save and unsave by hook and pressed state with no button text', () => {
  const page = historyFixture('pinterest', 'https://www.pinterest.com/pin/123456/', '/reader/', []);
  let pressed = 'false';
  const control = {
    matches: () => true, closest: () => null, querySelector: () => null, isConnected: true,
    getAttribute: (key) => ({ 'data-test-id': 'board-dropdown-save-button', 'aria-pressed': pressed })[key],
  };
  page.click(control);
  pressed = 'true';
  page.confirm();
  page.confirm();
  page.click(control);
  pressed = 'false';
  page.confirm();
  page.confirm();
  assert.deepEqual(page.queued.map((message) => message.event.eventType), ['bookmark', 'unbookmark']);
});

test('Pinterest confirms a profile follow and records the target account', () => {
  const page = historyFixture('pinterest', 'https://www.pinterest.com/another-profile/', '/reader/', []);
  let label = 'Follow';
  const control = {
    matches: () => true, closest: () => null, querySelector: () => null, isConnected: true,
    getAttribute: (key) => key === 'aria-label' ? label : null,
  };
  page.click(control);
  label = 'Following';
  page.confirm();
  page.confirm();
  assert.equal(page.queued[0].event.eventType, 'follow');
  assert.equal(page.queued[0].event.targetUsername, 'another-profile');
});

test('Pinterest reads board links across its regional and canonical .com layouts', () => {
  const page = historyFixture('pinterest', 'https://uk.pinterest.com/reader/_saved/',
    '/reader/_saved/', [['/reader/travel/', 'Travel']]);
  const scan = page.read('boards', 'reader');
  assert.equal(scan.events[0].eventType, 'collection');
  assert.equal(scan.children[0].url, 'https://uk.pinterest.com/reader/travel/');
});
