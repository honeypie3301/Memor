import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const script = fs.readFileSync(new URL('./discordHistory.js', import.meta.url), 'utf8');

test('the browser enters the detected Discord username and only advances the verified result page', async () => {
  const window = new EventTarget();
  const events = [];
  class Input {
    get value() { return this.text; }
    set value(value) { this.text = value; }
    getClientRects() { return [true]; }
    matches() { return false; }
    closest() { return null; }
    focus() {}
    dispatchEvent(event) { events.push(event.type); }
  }
  const editor = new Input();
  const next = {
    getClientRects: () => [true],
    getAttribute: () => null,
    closest() { return this; },
    click: () => events.push('next'),
  };
  const document = {
    querySelector: () => null,
    querySelectorAll: (selector) => selector.includes('[contenteditable=') ? [editor] :
      selector.includes('Next Page') ? [next] : [],
  };
  window.addEventListener('memor-discord-history', () => {
    window.dispatchEvent(new CustomEvent('memor-discord-history-result', {
      detail: JSON.stringify({ account: { id: '42', username: 'my_actual_name' }, channelId: '123', lastSearchSeq: 7 }),
    }));
  });
  let listener;
  vm.runInNewContext(script, {
    window, document, location: { pathname: '/channels/@me/123' }, HTMLInputElement: Input,
    CustomEvent, KeyboardEvent: Event, InputEvent: Event,
    setTimeout: (callback) => queueMicrotask(callback),
    chrome: { runtime: { id: 'memor', onMessage: { addListener: (fn) => { listener = fn; } } } },
  });

  function send(action, more = {}) {
    return new Promise((resolve) => listener({
      type: 'XAL_DISCORD_HISTORY_STEP', scope: { type: 'channel', id: '123' },
      accountId: '42', action, ...more,
    }, { id: 'memor' }, resolve));
  }
  const opened = await send('search', { username: 'ignored_unverified_name' });
  assert.equal(opened.error, null);
  assert.equal(editor.value, 'from: my_actual_name');
  assert.ok(events.includes('keydown'));
  assert.match((await send('next', { pageSeq: 6 })).error, /search results changed/);
  assert.equal((await send('next', { pageSeq: 7 })).clicked, true);
  assert.equal(events.filter((event) => event === 'next').length, 1);
  assert.match((await send('search', { accountId: '99' })).error, /user ID changed/);
});
