import test from 'node:test';
import assert from 'node:assert/strict';
import { createDiscordManagement } from './discordManagement.js';

test('Discord edit reuses the tab with the selected message and does not navigate it', async (t) => {
  const jumpUrl = 'https://discord.com/channels/@me/123/456';
  const calls = [];
  const states = [];
  const input = [];
  const job = { id: 'job', nextIndex: 0, action: 'edit', find: 'ttt', replacement: 'updated',
    accountId: '789', targets: [{ jumpUrl, messageId: '456', channelId: '123', expectedText: 'ttt' }] };
  t.mock.method(globalThis, 'fetch', () => assert.fail('Only the mocked local bridge should be used'));
  const previous = globalThis.chrome;
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) } },
    debugger: {
      attach: async ({ tabId }) => { assert.equal(tabId, 2); input.push('attach'); },
      sendCommand: async ({ tabId }, method, key) => {
        assert.equal(tabId, 2);
        if (method === 'Emulation.setFocusEmulationEnabled') {
          input.push(key.enabled ? 'focus-on' : 'focus-off');
          return;
        }
        if (method === 'Input.insertText') {
          assert.equal(key.text, 'updated');
          input.push('insert');
          return;
        }
        assert.equal(method, 'Input.dispatchKeyEvent');
        assert.equal(key.key, 'Enter');
        input.push(key.type);
      },
      detach: async () => { input.push('detach'); },
    },
    tabs: {
      query: async () => [{ id: 1, active: true, url: 'https://discord.com/channels/@me/100' },
        { id: 2, url: 'https://discord.com/channels/@me/123' }],
      get: async (id) => ({ id, url: jumpUrl }),
      create: async () => assert.fail('The runner must not open a duplicate tab'),
      update: async (id, update) => { calls.push([id, update]); },
      sendMessage: async (id, message) => {
        if (message.type === 'XAL_DISCORD_MANAGE_INSPECT') {
          return id === 2 ? { accountId: '789', text: 'ttt' } : { issue: 'not_ready', accountId: '789' };
        }
        assert.equal(id, 2);
        if (message.type === 'XAL_DISCORD_MANAGE_SELECT_TEXT') {
          input.push('select');
          return { ok: true };
        }
        if (message.type === 'XAL_DISCORD_MANAGE_COMMIT_TEXT') {
          input.push('verify');
          return { ok: true, clicked: false };
        }
        assert.equal(message.replacement, 'updated');
        const saved = await manager.saveWithBrowserInput(message.jobId, message.index, id);
        assert.equal(saved.ok, true);
        return { ok: true };
      },
    },
  };
  t.after(() => { globalThis.chrome = previous; });
  const manager = createDiscordManagement({
    bridge: async (_, init) => {
      if (init) states.push(JSON.parse(init.body).state);
      return { ok: true, json: async () => job };
    },
    waitForTab: async () => assert.fail('The selected message is already loaded'),
    wait: async () => {},
  });
  await manager.run();
  assert.deepEqual(input, ['attach', 'focus-on', 'select', 'insert', 'verify', 'keyDown', 'keyUp', 'focus-off', 'detach']);
  assert.deepEqual(calls, []);
  assert.deepEqual(states, ['running', 'running', 'running', 'running', 'completed']);
});
test('batch continues past an unavailable message and keeps editing the next message in the open tab', async (t) => {
  const targets = ['10', '20', '30'].map((messageId) => ({
    messageId, channelId: '123', jumpUrl: 'https://discord.com/channels/@me/123/' + messageId, expectedText: 'old',
  }));
  const job = { id: 'batch', nextIndex: 0, action: 'edit', find: null, replacement: 'new', targets, accountId: '7', delayMs: 1500 };
  const edits = [];
  let final;
  let navigations = 0;
  const previous = globalThis.chrome;
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) } },
    tabs: {
      query: async () => [{ id: 1, url: targets[1].jumpUrl }],
      get: async () => ({ id: 1, url: targets[1].jumpUrl }),
      update: async () => { navigations++; },
      sendMessage: async (_, message) => {
        if (message.type === 'XAL_DISCORD_MANAGE_INSPECT') {
          return message.messageId === '20' ? { issue: 'not_ready', accountId: '7' }
            : { accountId: '7', text: message.messageId === '30' ? 'current newer revision' : 'old' };
        }
        edits.push(message.target.messageId);
        if (message.target.messageId === '30') assert.equal(message.target.expectedText, 'current newer revision');
        return { ok: true };
      },
    },
  };
  t.after(() => { globalThis.chrome = previous; });
  const manager = createDiscordManagement({
    bridge: async (_, init) => {
      if (init) {
        final = JSON.parse(init.body);
        job.nextIndex = final.nextIndex;
      }
      return { ok: true, json: async () => ({ ...job }) };
    },
    waitForTab: async () => {}, wait: async () => {},
  });
  await manager.run();
  assert.deepEqual(edits, ['10', '30']);
  assert.equal(navigations, 0);
  assert.equal(final.state, 'completed');
  assert.match(final.detail, /2 changes.*1 message: 20/);
});
test('an uncertain retry never reapplies find-and-replace to text already saved by Discord', async (t) => {
  const target = { messageId: '42', channelId: '123', jumpUrl: 'https://discord.com/channels/@me/123/42', expectedText: 'x' };
  const job = { id: 'retry', nextIndex: 0, action: 'edit', find: 'x', replacement: 'xx', targets: [target],
    editPlans: { '42': { original: 'x', replacement: 'xx' } }, accountId: '7' };
  const reports = [];
  const previous = globalThis.chrome;
  globalThis.chrome = {
    storage: { local: { get: async () => ({}) } },
    tabs: {
      query: async () => [{ id: 1, url: target.jumpUrl }],
      sendMessage: async (_, request) => {
        assert.equal(request.type, 'XAL_DISCORD_MANAGE_INSPECT');
        return { accountId: '7', text: 'xx' };
      },
    },
  };
  t.after(() => { globalThis.chrome = previous; });
  await createDiscordManagement({
    bridge: async (_, init) => {
      if (init) reports.push(JSON.parse(init.body));
      return { ok: true, json: async () => job };
    },
    waitForTab: async () => {}, wait: async () => {},
  }).run();
  assert.equal(reports.find((report) => report.nextIndex === 1).outcome, 'unchanged');
});
