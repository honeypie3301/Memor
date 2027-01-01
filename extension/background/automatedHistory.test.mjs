import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutomatedHistory } from './automatedHistory.js';

function fixture(onPage, storage = { jobs: new Map(), captured: new Map() }, account = 'MyName') {
  const updates = [];
  const saved = [];
  let url;
  let closed = false;
  let discarded = false;
  const finished = Promise.withResolvers();
  const scan = createAutomatedHistory({
    tabs: {
      async create(options) {
        assert.equal(options.active, false);
        if (options.windowId !== undefined) assert.equal(options.windowId, 3);
        url = options.url;
        updates.push(url);
        return { id: 19 };
      },
      async update(id, options) {
        assert.equal(id, 19);
        if (options.url === undefined) return { id, url };
        url = options.url;
        discarded = false;
        updates.push(url);
      },
      async get(id) {
        assert.equal(id, 19);
        if (closed) throw new Error('Tab closed');
        return { url, discarded };
      },
      async sendMessage(id, message) {
        if (message.type === 'XAL_AUTO_HISTORY_ACCOUNT') {
          assert.equal(id, 2);
          return { account };
        }
        assert.equal(id, 19);
        if (message.type === 'XAL_AUTO_HISTORY_FINISH') return { ok: true };
        return onPage(message, url);
      },
    },
    waitForTab: async () => {},
    wait: async () => {},
    enqueue: async (scanId, records) => {
      const captured = storage.captured.get(scanId) || new Set();
      let count = 0;
      for (const [key, record] of records) {
        if (captured.has(key)) continue;
        captured.add(key);
        saved.push(record);
        count += 1;
      }
      storage.captured.set(scanId, captured);
      return count;
    },
    count: async (scanId) => storage.captured.get(scanId)?.size || 0,
    clear: async (scanId) => storage.captured.delete(scanId),
    load: async (key = storage.active) => structuredClone(storage.jobs.get(key)),
    persist: async (job) => {
      storage.active = job.key;
      storage.jobs.set(job.key, structuredClone(job));
    },
    sync: async () => {},
    report: async (status) => {
      if (!status.running) finished.resolve(status);
    },
  });
  return { scan, storage, updates, saved, finished: finished.promise,
    discard: () => { discarded = true; }, close: () => { closed = true; } };
}

const event = (eventType, postId, accountUsername = 'MyName', platform = 'x') => ({
  id: `${eventType}:${postId}`, platform, eventType, postId, accountUsername,
});

test('stopping Catch-Up keeps the saved batch and prevents the next scroll', async () => {
  const run = fixture((message) => {
    assert.equal(message.scroll, undefined);
    run.scan.stop();
    return { events: [event('like', '1')], signature: 'page', bottom: false };
  });
  await run.scan.start({ id: 2, windowId: 3, url: 'https://x.com/' }, 'likes');
  const result = await run.finished;
  assert.equal(result.found, 1);
  assert.equal(result.resumable, true);
  assert.match(result.detail, /cancelled/);
});

test('a selected history scope visits only that section', async () => {
  const run = fixture(() => ({ end: true }));
  await run.scan.start({ id: 2, windowId: 3, url: 'https://x.com/' }, 'bookmarks');
  await run.finished;
  assert.deepEqual(run.updates, ['https://x.com/i/bookmarks']);
});

test('Catch-Up survives the old polling limits and waits for more history', async () => {
  let reads = 0;
  const run = fixture((message) => {
    if (message.scroll) return { moved: false };
    reads += 1;
    if (reads <= 30) return null;
    if (reads <= 80) return { busy: true, bottom: true, signature: 'loading' };
    if (reads <= 110) return { bottom: false, signature: 'waiting' };
    if (reads <= 113) return { bottom: true, signature: 'first', events: [event('like', '1')] };
    return { end: true, events: [event('like', '2')] };
  });
  await run.scan.start({ id: 2, url: 'https://x.com/' }, 'likes');
  assert.equal((await run.finished).found, 2);
  assert.equal(reads, 114);
});

test('Catch-Up restores a browser-discarded tab and keeps queued history', async () => {
  let scrolled = false;
  const run = fixture((message) => {
    if (message.scroll) {
      scrolled = true;
      run.discard();
      return { moved: true };
    }
    return scrolled ? { end: true, events: [event('like', '1'), event('like', '2')] } :
      { signature: 'first', anchors: ['first'], events: [event('like', '1')] };
  });
  await run.scan.start({ id: 2, url: 'https://x.com/' }, 'likes');
  assert.equal((await run.finished).found, 2);
  assert.deepEqual(run.updates, ['https://x.com/MyName/likes', 'https://x.com/MyName/likes']);
});

test('Spotify visits every discovered playlist once and preserves membership of a shared track', async () => {
  const first = 'https://open.spotify.com/playlist/First';
  const second = 'https://open.spotify.com/playlist/Second';
  const run = fixture((message, url) => message.view === 'playlists' ? {
    end: true, children: [{ url: first, label: 'First' }, { url: first, label: 'First' }, { url: second, label: 'Second' }],
  } : { end: true, events: [event('track', 'Song1', 'MyName', 'spotify')] });
  await run.scan.start({ id: 2, windowId: 3, url: 'https://open.spotify.com/' }, 'playlists');
  assert.equal((await run.finished).found, 2);
  assert.deepEqual(run.updates, ['https://open.spotify.com/', first, second]);
});

test('IMDb Catch-Up preserves a modern profile ID and queues its ratings', async () => {
  const account = 'p.exampleprofile123456789';
  const ratings = `https://www.imdb.com/user/${account}/ratings/`;
  const run = fixture((message) => ({
    end: true,
    events: message.view === 'ratings' ? [event('rating', 'tt123', account, 'imdb')] : [],
  }), undefined, account);
  assert.equal((await run.scan.start({ id: 2, windowId: 3, url: ratings })).ok, true);
  assert.equal((await run.finished).found, 1);
  assert.equal(run.updates[0], ratings);
});

test('IMDb Catch-Up follows the Next control only after queueing each page of 701 ratings', async () => {
  const account = 'p.exampleprofile123456789';
  const ratings = `https://www.imdb.com/user/${account}/ratings/`;
  let page = 0;
  const run = fixture((message) => {
    if (message.view !== 'ratings') return { end: true };
    if (message.advance) {
      assert.equal(run.saved.length, 250 * (page + 1));
      page += 1;
      return { moved: true };
    }
    const events = Array.from({ length: page === 2 ? 201 : 250 }, (_, index) =>
      event('rating', `tt${page * 250 + index}`, account, 'imdb'));
    return { events, pageKey: String(page), signature: String(page), canAdvance: page < 2, bottom: page === 2 };
  }, undefined, account);
  await run.scan.start({ id: 2, windowId: 3, url: ratings });
  assert.equal((await run.finished).found, 701);
  assert.equal(page, 2);
});

test('IMDb Catch-Up keeps going after an unreadable rating and reports the gap', async () => {
  const account = 'p.exampleprofile123456789';
  const ratings = `https://www.imdb.com/user/${account}/ratings/`;
  let page = 0;
  const run = fixture((message) => {
    if (message.view !== 'ratings') return { end: true };
    if (message.advance) { page += 1; return { moved: true }; }
    return {
      events: [event('rating', `tt${page + 1}`, account, 'imdb')],
      pageKey: String(page), pageIndex: page + 1, signature: String(page),
      unreadable: page === 0 ? 1 : 0, canAdvance: page === 0, end: page === 1,
    };
  }, undefined, account);
  await run.scan.start({ id: 2, windowId: 3, url: ratings });
  const result = await run.finished;
  assert.equal(result.found, 2);
  assert.match(result.detail, /some loaded rows could not be read/);
});

test('Pinterest expands only verified own boards and their sections in the same tab', async () => {
  const board = 'https://www.pinterest.com/MyName/travel/';
  const section = board + 'trains/';
  const run = fixture((message, url) => {
    if (message.view === 'boards') return { end: true, children: [
      { url: board, label: 'Travel' }, { url: 'https://www.pinterest.com/other/travel/', label: 'Other' },
    ] };
    if (url === board) return { end: true, children: [{ url: section, label: 'Trains' }] };
    if (url === section) return { end: true, events: [event('bookmark', '123', 'MyName', 'pinterest')] };
    return { end: true };
  });
  await run.scan.start({ id: 2, windowId: 3, url: 'https://www.pinterest.com/' });
  assert.equal((await run.finished).found, 1);
  assert.deepEqual(run.updates.slice(-2), [board, section]);
});

test('X Catch-Up saves each viewport before scrolling and reuses an inactive tab', async () => {
  let scrolled = false;
  const run = fixture((message) => {
    if (message.view === 'likes' && message.scroll) {
      assert.deepEqual(run.saved, [event('like', '1')]);
      scrolled = true;
      return { moved: true };
    }
    if (message.view === 'likes') return {
      events: [event('like', '1'), event('like', '2', 'OtherAccount')],
      end: scrolled,
    };
    return { events: [event(message.view, '3')], end: true };
  });
  assert.equal((await run.scan.start({ id: 2, windowId: 3, url: 'https://x.com/home' })).automatic, true);
  assert.equal((await run.finished).found, 3);
  assert.deepEqual(run.updates, [
    'https://x.com/MyName/likes', 'https://x.com/i/bookmarks', 'https://x.com/MyName/following',
  ]);
});

test('Reddit Catch-Up follows same-view pagination and preserves records when the tab is closed', async () => {
  const next = 'https://old.reddit.com/user/MyName/saved/?after=t3_a';
  const first = event('bookmark', 't3_a', 'MyName', 'reddit');
  const second = event('bookmark', 't3_b', 'MyName', 'reddit');
  const run = fixture((message, url) => {
    if (url !== next) return { events: [first], next };
    run.close();
    return { loading: true };
  });
  await run.scan.start({ id: 2, windowId: 3, url: 'https://old.reddit.com/r/test/' });
  const status = await run.finished;
  assert.equal(status.found, 1);
  assert.match(status.detail, /was closed/);
  assert.deepEqual(run.updates, [
    'https://old.reddit.com/user/MyName/saved/', next,
  ]);
  const restored = fixture((message, url) => {
    if (message.view === 'saved') {
      assert.equal(url, next);
      return { events: [first, second], end: true };
    }
    return { events: [], end: true };
  }, run.storage);
  await restored.scan.resumeOnStartup();
  assert.equal((await restored.finished).found, 2);
  assert.deepEqual(restored.saved, [second]);
});

test('X Catch-Up resumes an interrupted scrolling view without queuing the same posts again', async () => {
  const first = event('like', '1');
  const second = event('like', '2');
  const source = { id: 2, windowId: 3, url: 'https://x.com/home' };
  const run = fixture((message) => {
    if (message.scroll) {
      run.close();
      return { moved: true };
    }
    return { events: [first], anchors: ['/one/status/1'], signature: 'first' };
  });
  await run.scan.start(source);
  await run.finished;
  assert.deepEqual(run.storage.jobs.get(run.storage.active).routes[0].anchors, ['/one/status/1']);

  const restored = fixture((message) => message.view === 'likes'
    ? { events: [first, second], anchors: ['/one/status/1', '/two/status/2'], end: true }
    : { events: [], end: true }, run.storage);
  await restored.scan.start(source);
  assert.equal((await restored.finished).found, 2);
  assert.deepEqual(restored.saved, [second]);
});
