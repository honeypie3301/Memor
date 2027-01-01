import assert from 'node:assert/strict';
import test from 'node:test';

test('stopping caption repair saves the current lookup and skips the rest', async (t) => {
  const popup = 'chrome-extension://mock/popup/popup.html';
  const start = Promise.withResolvers();
  const lookup = Promise.withResolvers();
  const checked = [];
  const writes = [];
  let onMessage;
  const listener = { addListener() {} };
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options.method === 'POST') {
      writes.push(...JSON.parse(options.body));
      return Response.json({ updatedRows: 1 });
    }
    return Response.json({ targets: [
      ['one', 'https://www.instagram.com/p/one/'],
      ['two', 'https://www.instagram.com/p/two/'],
    ] });
  });
  globalThis.chrome = {
    runtime: {
      getURL: () => popup, onInstalled: listener, onStartup: listener,
      onMessage: { addListener(handler) { onMessage = handler; } },
    },
    alarms: { onAlarm: listener },
    storage: { local: { async get(config) { return { ...config, bridgeSecret: 'test-secret' }; } } },
    scripting: { async executeScript() {} },
    tabs: {
      async query() { return [{ id: 42, url: 'https://www.instagram.com/' }]; },
      async sendMessage(_id, message) {
        checked.push(message.url);
        start.resolve();
        return lookup.promise;
      },
    },
  };
  t.after(() => { delete globalThis.chrome; });
  await import('./serviceWorker.js');
  const send = (type) => new Promise((resolve) => onMessage({ type }, { url: popup }, resolve));
  const repair = send('XAL_REPAIR_PLATFORM_CAPTIONS');
  await start.promise;
  assert.deepEqual(await send('XAL_CANCEL_CAPTION_SCAN'), { ok: true });
  lookup.resolve({ caption: 'Caption found before stop' });
  assert.equal((await repair).cancelled, true);
  assert.deepEqual(checked, ['https://www.instagram.com/p/one/']);
  assert.deepEqual(writes, [['one', 'Caption found before stop']]);
});
