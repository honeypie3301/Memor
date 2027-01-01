import assert from 'node:assert/strict';
import test from 'node:test';
import { createAutomatedHistory } from './automatedHistory.js';

function fixture(onPage, storage = { jobs: new Map(), captured: new Map() }) {
  const updates = [];
  const saved = [];
  let url;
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
        url = options.url;
        updates.push(url);
      },
      async get(id) {
        assert.equal(id, 19);
        return { url, discarded };
      },
      async sendMessage(id, message) {
        if (message.type === 'XAL_AUTO_HISTORY_ACCOUNT') {
          assert.equal(id, 2);
          return { account: 'MyName' };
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
  return { scan, storage, updates, saved, finished: finished.promise, discard: () => { discarded = true; } };
}

const event = (eventType, postId, accountUsername = 'MyName', platform = 'x') => ({
  id: `${eventType}:${postId}`, platform, eventType, postId, accountUsername,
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

test('Reddit Catch-Up follows same-view pagination and preserves records when the tab is unloaded', async () => {
  const next = 'https://old.reddit.com/user/MyName/saved/?after=t3_a';
  const first = event('bookmark', 't3_a', 'MyName', 'reddit');
  const second = event('bookmark', 't3_b', 'MyName', 'reddit');
  const run = fixture((message, url) => {
    if (url !== next) return { events: [first], next };
    run.discard();
    return { loading: true };
  });
  await run.scan.start({ id: 2, windowId: 3, url: 'https://old.reddit.com/r/test/' });
  const status = await run.finished;
  assert.equal(status.found, 1);
  assert.match(status.detail, /closed or unloaded/);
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
      run.discard();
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
