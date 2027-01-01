import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('Instagram recognizes confirmed media-note reposts, Direct shares, and renamed save mutations', async () => {
  const location = new URL('https://www.instagram.com/');
  const events = [];
  const id = '1234567890123456789';
  const window = { async fetch(url) {
    return { ok: true, url, clone: () => ({ async json() {
      return url.endsWith('/api/graphql') ? { data: { xig_media_bookmark: { media: { has_viewer_saved: true } } } } :
        { status: 'ok', payload: { item_id: 'private-item', text: 'private message' } };
    } }) };
  } };
  class Event { constructor(type, { detail }) { this.type = type; this.detail = detail; } }
  class Xhr { send() {} }
  vm.runInNewContext(readFileSync(new URL('./instagramSavedSignals.js', import.meta.url), 'utf8'), {
    URL, URLSearchParams, location, window, XMLHttpRequest: Xhr, CustomEvent: Event,
    document: { dispatchEvent(event) { events.push(JSON.parse(event.detail)); }, addEventListener() {} },
  });
  const send = (path, body) => window.fetch(`${location.origin}${path}`, { method: 'POST', body: new URLSearchParams(body) });
  await send('/api/v1/media/create_note/v2/', { media_id: id, note_style: '13' });
  await send('/api/v1/media/create_note/v2/', { media_id: id, note_style: '2' });
  await send('/api/v1/direct_v2/threads/broadcast/media_share/', { media_id: `${id}_42`, recipient_users: 'private' });
  await send('/api/graphql', { variables: JSON.stringify({ input: { media_id: id } }) });
  await new Promise(setImmediate);
  assert.deepEqual(events, ['repost', 'share', 'save'].map((action) => ({ mediaId: id, action })));
});

test('Instagram observes a successful user like and discards GraphQL errors', async () => {
  const location = new URL('https://www.instagram.com/');
  const endpoint = 'https://www.instagram.com/api/graphql';
  let errors = true;
  const events = [];
  const window = { async fetch() {
    return { ok: true, url: endpoint, clone: () => ({ async json() {
      return errors ? { errors: [{ message: 'Rejected' }] } : { data: { xig_media_like: { has_liked: true } } };
    } }) };
  } };
  class Event {
    constructor(type, { detail }) { this.type = type; this.detail = detail; }
  }
  class Xhr { send() {} }
  vm.runInNewContext(readFileSync(new URL('./instagramSavedSignals.js', import.meta.url), 'utf8'), {
    URL, URLSearchParams, location, window, XMLHttpRequest: Xhr, CustomEvent: Event,
    document: { dispatchEvent(event) { events.push(event); }, addEventListener() {} },
  });
  const body = new URLSearchParams({
    fb_api_req_friendly_name: 'usePolarisLikeMediaXIGLikeMutation',
    variables: JSON.stringify({ input: { media_id: '1234567890123456789' } }),
  });
  await window.fetch(endpoint, { method: 'POST', body });
  await new Promise(setImmediate);
  assert.equal(events.length, 0);
  errors = false;
  await window.fetch(endpoint, { method: 'POST', body });
  await new Promise(setImmediate);
  assert.equal(events[0].type, 'memor:instagram-action-confirmed');
  assert.deepEqual(JSON.parse(events[0].detail), { mediaId: '1234567890123456789', action: 'like' });
});

test('Instagram recognizes the browser save and unsave responses without dispatching its own writes', async () => {
  const location = new URL('https://www.instagram.com/p/BEiEPR96YEV/');
  const seen = [];
  const requests = [];
  const window = { async fetch(url) {
    requests.push(url);
    return { ok: true, url, clone: () => ({ async json() {
      return { status: 'ok', media: { caption: { text: 'A caption from Instagram' } } };
    } }) };
  } };
  class Event { constructor(type, { detail }) { this.type = type; this.detail = detail; } }
  class Xhr { send() {} }
  vm.runInNewContext(readFileSync(new URL('./instagramSavedSignals.js', import.meta.url), 'utf8'), {
    URL, URLSearchParams, location, window, XMLHttpRequest: Xhr, CustomEvent: Event,
    document: { dispatchEvent(event) { seen.push(event); }, addEventListener() {} },
  });
  for (const action of ['save', 'unsave']) {
    const url = `https://www.instagram.com/api/v1/web/save/1234567890123456789/${action}/`;
    await window.fetch(url, { method: 'POST' });
    await new Promise(setImmediate);
    const event = seen.at(-1);
    assert.equal(event.type, 'memor:instagram-action-confirmed');
    assert.deepEqual(JSON.parse(event.detail), {
      mediaId: '1234567890123456789', action, caption: 'A caption from Instagram',
    });
  }
  await window.fetch('https://www.instagram.com/api/v1/collections/42/edit/', {
    method: 'POST', body: new URLSearchParams({ added_media_ids: '["1234567890123456789"]' }),
  });
  await new Promise(setImmediate);
  assert.equal(JSON.parse(seen.at(-1).detail).collectionId, '42');
  assert.equal(requests.length, 3);
});

test('Instagram saved feed is observed without replacing the response or issuing a request', async () => {
  const location = new URL('https://www.instagram.com/reader/saved/all-posts/');
  const events = [];
  const requests = [];
  const response = {
    ok: true,
    url: 'https://www.instagram.com/api/v1/feed/saved/posts/',
    clone: () => ({ async json() {
      return { more_available: false, items: [
        { media: { code: 'Abc123', saved_collection_ids: ['4321'], caption: { text: 'A saved post' }, secret: 'ignored' } },
      ] };
    } }),
  };
  class Event {
    constructor(type, { detail } = {}) { this.type = type; this.detail = detail; }
  }
  class Xhr { send() {} }
  const window = { fetch(url) { requests.push(url); return Promise.resolve(response); } };
  const handlers = {};
  const document = {
    dispatchEvent(event) { events.push(event); },
    addEventListener(name, listener) { handlers[name] = listener; },
  };
  vm.runInNewContext(readFileSync(new URL('./instagramSavedSignals.js', import.meta.url), 'utf8'),
    { URL, URLSearchParams, window, XMLHttpRequest: Xhr, CustomEvent: Event, document, location });
  assert.equal(await window.fetch(response.url), response);
  await new Promise(setImmediate);
  assert.deepEqual(requests, [response.url]);
  assert.deepEqual(JSON.parse(events.at(-1).detail), {
    path: location.pathname,
    items: [{ code: 'Abc123', collectionIds: ['4321'], caption: 'A saved post' }],
    complete: true,
  });
  handlers['memor:instagram-saved-request']();
  assert.equal(events.length, 2);
  location.pathname = '/reader/';
  await window.fetch(response.url);
  await new Promise(setImmediate);
  assert.equal(events.length, 2);
});
