import fs from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

test('GitHub reads starred repository cards only from the verified account Stars list', () => {
  let listener;
  const location = new URL('https://github.com/Owner?tab=stars');
  const document = {
    body: { textContent: '' },
    querySelector: (selector) => selector === 'meta[name="user-login"]' ? { content: 'Owner' } : null,
    querySelectorAll: (selector) => selector.startsWith('.col-12') ? [{
      querySelector: (inner) => inner.startsWith('h3') ? { getAttribute: () => '/Someone/Repo' } : null,
    }] : selector.startsWith('a[rel=') ? [{
      rel: 'next', href: 'https://github.com/Owner?tab=stars&page=2',
    }] : [],
    addEventListener() {},
  };
  vm.runInNewContext(fs.readFileSync(new URL('./githubObserver.js', import.meta.url), 'utf8'), {
    URL, location, document, sessionStorage: { getItem: () => null },
    memorSocialCapture: { itemEvent: (type, account, item) => ({ type, account, item }) },
    chrome: { runtime: { id: 'memor', onMessage: { addListener: (fn) => { listener = fn; } } } },
  });
  const run = (account) => {
    let result;
    listener({ type: 'XAL_GITHUB_STAR_PAGE', account }, { id: 'memor' }, (reply) => { result = reply; });
    return result;
  };
  assert.match(run('Other').error, /account changed/);
  const result = run('Owner');
  assert.equal(result.events[0].item.id, 'someone/repo');
  assert.equal(result.events[0].type, 'bookmark');
  assert.equal(result.next, 'https://github.com/Owner?tab=stars&page=2');
});
