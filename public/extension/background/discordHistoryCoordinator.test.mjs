import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscordHistoryCoordinator, historyEvents, matchesDiscordSearch, windowBefore } from './discordHistoryCoordinator.js';

const account = { id: '50000', username: 'signed_in' };
const scope = { id: '60000', type: 'channel' };
const tab = { id: 5, url: 'https://discord.com/channels/@me/60000' };
const discordId = (date) => String((BigInt(new Date(date).getTime()) - 1420070400000n) << 22n);
const newer = discordId('2026-12-31T10:00:00Z');
const older = discordId('2026-12-30T10:00:00Z');
const oldest = discordId('2026-12-29T10:00:00Z');

function record(id, author = account, channelId = scope.id) {
  return {
    kind: 'message', me: account, channelId,
    message: { id, author, content: 'message ' + id },
  };
}

function page(seq, offset, records, total = 2) {
  return {
    seq, offset, limit: 1, total, status: 200, valid: true, indexed: true,
    resultCount: records.length, channelId: scope.id, accountId: account.id, records,
  };
}

function fixture(react) {
  let job;
  let current = null;
  let seq = 0;
  let now = 0;
  let pending = [];
  let own = account;
  const steps = [];
  const stored = new Map();
  let storageFault;
  const storage = {
    get: async () => ({ discordHistoryJob: job && structuredClone(job) }),
    set: async ({ discordHistoryJob }) => {
      if (storageFault?.(discordHistoryJob)) throw new Error('Storage stopped');
      job = structuredClone(discordHistoryJob);
    },
  };
  const tabs = {
    sendMessage: async (_, action) => {
      if (action.action === 'inspect') {
        return {
          account: own, channelId: scope.id, seq, lastSearchSeq: current?.seq,
          page: current?.offset === (action.scope.offset ?? current?.offset) ? current : null,
          chat: pending.filter(({ seq: cursor }) => cursor > (action.scope.after ?? Infinity)),
        };
      }
      steps.push(action);
      return react(action, {
        number: () => seq,
        show: (offset, records, total = 2) => { current = page(++seq, offset, records, total); },
        showChat: (id, records) => {
          pending.push({ seq: ++seq, status: 200, valid: true, oldest: id, resultCount: records.length, records });
        },
        stored, last: () => job,
      });
    },
  };
  const deps = {
    tabs, storage, enqueue: async (events) => { for (const event of events) stored.set(event.id, event); },
    sync: async () => {}, browser: () => 'chrome',
    clock: () => now, wait: async (ms) => { now += ms; },
  };
  return {
    deps, steps, stored, current: () => job,
    seed: (value) => { job = value; },
    changeAccount: (value) => { own = value; },
    failStorage: (fn) => { storageFault = fn; },
  };
}

async function finish(coordinator, resumed = false) {
  const started = await coordinator.start(tab, 'channel', resumed);
  assert.ok(started.job, started.error);
  for (let n = 0; n < 20; n++) {
    const status = await coordinator.status();
    if (!status.active) return status;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail('scan did not settle');
}

test('keeps only results with the confirmed immutable account and chosen scope', () => {
  const job = { accountId: account.id, scope };
  const another = { id: '70000', username: account.username };
  const output = historyEvents([record(newer), record(newer), record(older, another), record(oldest, account, '80000')], job, 'chrome');
  assert.equal(output.events.length, 1);
  assert.equal(output.oldest, newer);
  assert.equal(matchesDiscordSearch(page(1, 0, []), job, null, null), true);
  assert.equal(matchesDiscordSearch({ ...page(1, 0, []), accountId: another.id }, job, null, null), false);
});

test('search saves a durable batch before pressing Next and completes on the last page', async () => {
  const mock = fixture((action, view) => {
    if (action.action === 'search') {
      assert.equal(action.accountId, account.id);
      const seq = view.number();
      view.show(0, [record(newer)]);
      return { seq };
    }
    if (action.action === 'next') {
      assert.equal(view.stored.has('discord:message:' + newer), true);
      assert.equal(view.last().pageOffset, 0);
      const seq = view.number();
      view.show(1, [record(older)]);
      return { seq, clicked: true };
    }
    assert.fail(action.action);
  });
  const result = await finish(createDiscordHistoryCoordinator(mock.deps));
  assert.equal(result.state, 'completed');
  assert.equal(result.oldest, older);
  assert.equal(mock.stored.size, 2);
});

test('resume can restart a search window without skipping the last archived day', async () => {
  const mock = fixture((action, view) => {
    assert.equal(action.action, 'search');
    assert.equal(action.before, windowBefore(older));
    const seq = view.number();
    // Carry the oldest day into the resumed query so unseen messages on that
    // same date can appear even if the previous browser tab is gone.
    const limit = discordId(action.before + 'T00:00:00');
    view.show(0, [record(oldest)], 1);
    const original = mock.deps.tabs.sendMessage;
    mock.deps.tabs.sendMessage = async (...args) => {
      const result = await original(...args);
      if (result.page) result.page.maxId = limit;
      return result;
    };
    return { seq };
  });
  mock.seed({
    id: 'job', accountId: account.id, username: account.username, scope, fallbackChannel: scope.id,
    state: 'paused', mode: 'search', batches: 2, queued: 2, oldest: older,
    before: null, windowAnchor: null, pageOffset: 1,
  });
  const result = await finish(createDiscordHistoryCoordinator(mock.deps), true);
  assert.equal(result.state, 'completed');
  assert.equal(result.oldest, oldest);
  assert.equal(result.batches, 3);
});

test('falls back to the chat and stores multiple older responses from one scroll', async () => {
  let scrolled = false;
  const mock = fixture((action, view) => {
    if (action.action === 'search') return { error: 'Search unavailable.' };
    if (action.action === 'latest') return {};
    if (action.action === 'loaded') return { records: [record(newer)] };
    if (action.action === 'older' && !scrolled) {
      scrolled = true;
      view.showChat(older, [record(older)]);
      view.showChat(oldest, [record(oldest)]);
      return {};
    }
    if (action.action === 'older') return { atStart: true };
    assert.fail(action.action);
  });
  const result = await finish(createDiscordHistoryCoordinator(mock.deps));
  assert.equal(result.state, 'completed');
  assert.equal(result.mode, 'scroll');
  assert.equal(result.scrollAnchor, oldest);
  assert.equal(mock.stored.size, 3);
});

test('refuses to resume under a different Discord account, even with the same visible username', async () => {
  const mock = fixture((action) => assert.fail(action.action));
  mock.seed({ id: 'job', accountId: account.id, scope, state: 'paused' });
  mock.changeAccount({ username: account.username, id: '87654' });
  const result = await createDiscordHistoryCoordinator(mock.deps).start(tab, 'channel', true);
  assert.match(result.error, /same account/);
  assert.equal(mock.stored.size, 0);
});
test('a capped search opens an overlapping older window without treating 5,000 results as complete', async () => {
  let windows = 0;
  const mock = fixture((action, view) => {
    assert.equal(action.action, 'search');
    const seq = view.number();
    if (++windows === 1) {
      view.show(0, [record(newer)], 1);
      const original = mock.deps.tabs.sendMessage;
      mock.deps.tabs.sendMessage = async (...args) => {
        const result = await original(...args);
        if (result.page) Object.assign(result.page, { count: 5000, limit: 5000, resultCount: 5000, total: 5000 });
        return result;
      };
    } else {
      assert.equal(action.before, windowBefore(newer));
      view.show(0, [record(older)], 1);
      const original = mock.deps.tabs.sendMessage;
      mock.deps.tabs.sendMessage = async (...args) => {
        const result = await original(...args);
        if (result.page) Object.assign(result.page, { maxId: discordId(action.before + 'T00:00:00'), limit: 1, resultCount: 1, total: 1 });
        return result;
      };
    }
    return { seq };
  });
  const result = await finish(createDiscordHistoryCoordinator(mock.deps));
  assert.equal(windows, 2);
  assert.equal(result.state, 'completed');
  assert.equal(mock.stored.size, 2);
});
