import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const scripts = ['personalPlatforms.js', 'captionReader.js'].map((file) =>
  readFileSync(new URL(file, import.meta.url), 'utf8'));

function readInstagramCaption(fields, code, redirect) {
  const requests = [];
  let onMessage;
  const context = vm.createContext({
    URL, AbortSignal, location: new URL('https://www.instagram.com/'),
    chrome: { runtime: { id: 'test', onMessage: { addListener(listener) { onMessage = listener; } } } },
    async fetch(url, options) {
      requests.push([url.href, options.credentials]);
      return {
        ok: true, url: redirect || url.href,
        async text() { return `<script type="application/json">${JSON.stringify(fields)}</script>`; },
      };
    },
  });
  for (const script of scripts) vm.runInContext(script, context);
  const result = new Promise((resolve) => onMessage({
    type: 'XAL_READ_PLATFORM_CAPTION', url: 'https://instagram.com/reel/real_post/', instagramCode: code,
  }, { id: 'test' }, resolve));
  return { result, requests };
}

test('live Instagram reads the exact permalink through the caption repair reader', async () => {
  const { result, requests } = readInstagramCaption([
    { shortcode: 'real_post', caption_text: 'The actual caption' },
    { shortcode: 'another_post', caption_text: 'An unrelated suggestion' },
  ], 'real_post', 'https://www.instagram.com/p/real_post/');
  assert.equal((await result).caption, 'The actual caption');
  assert.deepEqual(requests, [['https://www.instagram.com/reel/real_post/', 'same-origin']]);
});

test('live Instagram refuses a mismatch between its recorded ID and permalink', async () => {
  const { result, requests } = readInstagramCaption([], 'another_post');
  assert.equal((await result).caption, undefined);
  assert.equal(requests.length, 0);
});
