import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

for (const hasSaveLink of [true, false]) test('Discord edit ' + (hasSaveLink ? 'opens the target menu and clicks its Save link' : 'uses browser input when there is no Save link'), async () => {
  let listener;
  let menuOpen = false;
  let editorOpen = false;
  let response;
  let entered;
  const window = new EventTarget();
  const surface = { isConnected: true, getClientRects: () => [{}], closest: () => null, getAttribute: () => null };
  const edit = { ...surface, contains: () => false, click() { editorOpen = true; menuOpen = false; } };
  const save = { ...surface, textContent: 'Save', click() { response = { at: Date.now(), method: 'PATCH', status: 200, text: entered }; } };
  const editor = { isConnected: true, get innerText() { return entered; }, focus() {} };
  const content = {
    ...surface, closest: () => row,
    getBoundingClientRect: () => ({ left: 10, top: 10, width: 40, height: 15 }),
    dispatchEvent(event) { assert.equal(event.type, 'contextmenu'); menuOpen = true; },
  };
  const row = {
    querySelector: (selector) => selector.includes('slate-editor') && editorOpen ? editor : null,
    querySelectorAll: (selector) => editorOpen && hasSaveLink && selector.includes('a,') ? [save] : [],
    contains: (node) => node === content || node === row || node === editor,
    scrollIntoView() {},
  };
  window.getSelection = () => ({ removeAllRanges() {}, addRange() {} });
  window.addEventListener('memor-discord-message-state', () => {
    window.dispatchEvent(new CustomEvent('memor-discord-message-state-result', {
      detail: JSON.stringify({ accountId: '789', channelId: '123', text: 'ttt', result: response }),
    }));
  });
  const document = { activeElement: editor,
    getElementById: (id) => id === 'message-content-456' ? content : null,
    querySelector: () => null,
    querySelectorAll: (selector) => menuOpen && selector.includes('#message-edit') ? [edit] : [],
    createRange: () => ({ selectNodeContents() {} }),
    execCommand: (_, __, text) => { entered = text; return true; },
  };
  vm.runInNewContext(fs.readFileSync(new URL('./discordManagement.js', import.meta.url), 'utf8'), {
    window, document, location: { pathname: '/channels/@me/123' }, CustomEvent, MouseEvent: Event,
    setTimeout: (callback) => queueMicrotask(callback),
    chrome: { runtime: { id: 'memor', sendMessage: async ({ type }) => {
      if (type === 'XAL_DISCORD_MANAGE_BROWSER_SAVE') {
        if (hasSaveLink) return { unavailable: true };
        const send = (type) => new Promise((resolve) => listener({
          type, jobId: 'job', index: 0,
        }, { id: 'memor' }, resolve));
        assert.equal((await send('XAL_DISCORD_MANAGE_SELECT_TEXT')).ok, true);
        entered = 'updated';
        assert.equal((await send('XAL_DISCORD_MANAGE_COMMIT_TEXT')).ok, true);
        save.click();
      }
      return { ok: true };
    },
      onMessage: { addListener: (fn) => { listener = fn; } } } },
  });
  const result = await new Promise((resolve) => listener({
    type: 'XAL_DISCORD_MANAGE_APPLY', action: 'edit', accountId: '789', replacement: 'updated', jobId: 'job', index: 0,
    target: { messageId: '456', channelId: '123', expectedText: 'ttt' },
  }, { id: 'memor' }, resolve));
  assert.equal(result.ok, true);
  assert.equal(entered, 'updated');
});
