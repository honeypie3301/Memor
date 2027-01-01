import assert from 'node:assert/strict';
import test from 'node:test';
import { scanCommunityHistory } from './communityHistory.js';

const first = 'https://github.com/signed-in?tab=stars';
const next = first + '&page=2';
const event = (platform, id, accountUsername = 'signed-in') => ({ platform, id, accountUsername });

test('GitHub Stars uses one signed-in tab and queues each list page before moving on', async () => {
  const navigation = [];
  const saved = [];
  const result = await scanCommunityHistory({ id: 5, url: 'https://github.com/other/project' }, {
    send: async (id, request) => {
      assert.equal(id, 5);
      if (request.type === 'XAL_GITHUB_ACCOUNT') return { account: 'signed-in' };
      assert.equal(request.account, 'signed-in');
      return request.url === first ? { events: [event('github', 'repo1')], next }
        : { events: [event('github', 'repo2')] };
    },
    navigate: async (id, url) => {
      assert.equal(id, 5);
      if (url === next) assert.deepEqual(saved, ['repo1']);
      navigation.push(url);
    },
    save: async (events) => saved.push(...events.map(({ id }) => id)),
  });
  assert.deepEqual(navigation, [first, next]);
  assert.deepEqual(saved, ['repo1', 'repo2']);
  assert.equal(result.partial, false);
});

test('GitHub stops before following a pagination link to a different account', async () => {
  const result = await scanCommunityHistory({ id: 5, url: first }, {
    send: async (_, request) => request.type === 'XAL_GITHUB_ACCOUNT' ? { account: 'signed-in' }
      : { events: [event('github', 'repo1')], next: 'https://github.com/stranger?tab=stars&page=2' },
    navigate: async () => assert.fail('Unexpected navigation'),
    save: async () => {},
  });
  assert.equal(result.partial, true);
  assert.equal(result.found, 1);
});

test('Reddit counts loaded downvotes, and reports partial coverage for an infinite list', async () => {
  const result = await scanCommunityHistory({ id: 5, url: 'https://www.reddit.com/user/signed-in/downvoted/' }, {
    send: async () => ({ account: 'signed-in', view: 'downvoted', loadedOnly: true, events: [event('reddit', 't3_abc')] }),
    navigate: async () => assert.fail('Unexpected navigation'),
    save: async (events) => assert.equal(events[0].id, 't3_abc'),
  });
  assert.equal(result.partial, true);
  assert.equal(result.found, 1);
});
