import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { makeDiscordEvent } from '../background/discordEvents.js';

const observer = fs.readFileSync(new URL('./discordMain.js', import.meta.url), 'utf8');
const origin = 'https://discord.com';
const me = { id: '50000', username: 'memor_user', global_name: 'Memor User' };
const original = { id: '70000', channel_id: '60000', guild_id: '40000', author: me, content: 'before', timestamp: '2026-12-31T01:00:00.000Z' };

test('Discord capture requires a confirmed response and retains original text and all revisions', async () => {
  const window = new EventTarget();
  const responses = [];
  const activity = [];
  window.addEventListener('memor-discord-activity', (event) => activity.push(JSON.parse(event.detail)));
  window.fetch = async () => responses.shift();
  class MockXhr { open() {} send() {} }
  vm.runInNewContext(observer, {
    window, location: { origin, pathname: '/channels/40000/60000' }, XMLHttpRequest: MockXhr,
    URL, CustomEvent,
  });

  async function request(path, method, status, body) {
    responses.push(new Response(body ? JSON.stringify(body) : null, { status }));
    await window.fetch(origin + '/api/v10' + path, { method });
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  await request('/users/@me', 'GET', 200, me);
  await request('/channels/60000/messages', 'POST', 403, original);
  assert.equal(activity.length, 0);
  await request('/channels/60000/messages', 'POST', 200, original);
  await request('/channels/60000/messages/70000', 'PATCH', 200, {
    ...original, content: 'after', edited_timestamp: '2026-12-31T02:00:00.000Z',
  });
  await request('/channels/60000/messages/70000', 'DELETE', 204, null);

  const stored = activity.map((record) => makeDiscordEvent(record, 'chrome'));
  assert.deepEqual(stored.map((record) => record.postText), ['before', 'before', 'after', 'after', 'after']);
  assert.deepEqual(stored.map((record) => record.dedupeKey), [
    'discord:message:70000', 'discord:message:70000',
    'discord:edit:70000:2026-12-31T02:00:00.000Z', 'discord:edit:70000:2026-12-31T02:00:00.000Z',
    'discord:delete:70000',
  ]);
  assert.equal(stored[0].postUrl, 'https://discord.com/channels/40000/60000/70000');
  assert.equal(JSON.parse(stored[4].rawMeta).discordAction, 'delete');
});

test('Discord friend records retain immutable IDs and unknown snapshot dates', () => {
  const event = makeDiscordEvent({
    kind: 'friend', me, userId: '77777', user: { username: 'friend', global_name: 'Friend' }, snapshot: true,
  }, 'chrome');
  assert.equal(event.activityAt, null);
  assert.equal(event.targetUsername, 'friend');
  assert.equal(event.targetDisplayName, 'Friend');
  assert.equal(JSON.parse(event.rawMeta).userId, '77777');
});
test('Discord history locates the signed-in account from inbound READY and excludes search context and other authors', async () => {
  const window = new EventTarget();
  class MockSocket extends EventTarget {}
  class MockXhr { open() {} send() {} }
  window.WebSocket = MockSocket;
  window.fetch = async () => response;
  let response;
  vm.runInNewContext(observer, {
    window, location: { origin, pathname: '/channels/40000/60000' }, XMLHttpRequest: MockXhr,
    URL, CustomEvent,
  });
  const socket = new window.WebSocket('wss://gateway.discord.gg/?v=10&encoding=json');
  socket.dispatchEvent(new MessageEvent('message', {
    data: JSON.stringify({ t: 'READY', d: { user: me } }),
  }));

  function state(scope) {
    let result;
    window.addEventListener('memor-discord-history-result', (event) => {
      result = JSON.parse(event.detail);
    }, { once: true });
    window.dispatchEvent(new CustomEvent('memor-discord-history', { detail: JSON.stringify(scope) }));
    return result;
  }
  assert.deepEqual(state({ type: 'channel' }).account, me);

  const impostor = { ...original, id: '70001', author: { id: '90001', username: me.username }, hit: true };
  const context = { ...original, id: '70002', hit: false };
  const records = { total_results: 2, messages: [[context, { ...original, hit: true }], [impostor]] };
  async function search(params) {
    response = new Response(JSON.stringify(records), { status: 200 });
    await window.fetch(origin + '/api/v10/guilds/40000/messages/search?' + params);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const channel = { type: 'channel', id: '60000' };
  await search('author_id=90001&channel_id=60000');
  assert.equal(state(channel).page, undefined);
  await search('author_id=50000&channel_id=60000&content=unwanted');
  assert.equal(state(channel).page, undefined);
  await search('author_id=50000&channel_id=60000');
  const page0 = state(channel).page;
  assert.equal(page0.accountId, me.id);
  assert.equal(page0.records.length, 1);
  assert.equal(page0.records[0].message.id, original.id);
  await search('author_id=50000&channel_id=60000&offset=25');
  assert.equal(state(channel).page.offset, 25);
  assert.equal(state({ ...channel, offset: 0 }).page.seq, page0.seq);
  assert.equal(state({ type: 'server', id: '40000' }).page, undefined);
});
