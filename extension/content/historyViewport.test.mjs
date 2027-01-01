import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('Hidden Catch-Up scrolls immediately without waiting on compositor animations', () => {
  const steps = [];
  const root = { scrollTop: 0, scrollHeight: 400, clientHeight: 100,
    scrollTo(step) { steps.push(step); this.scrollTop = step.top; } };
  const context = vm.createContext({ innerHeight: 100, matchMedia: () => ({ matches: false }),
    document: { hidden: true, scrollingElement: root, querySelectorAll: () => [] } });
  vm.runInContext(readFileSync(new URL('./historyViewport.js', import.meta.url), 'utf8'), context);
  assert.equal(context.memorHistoryViewport('article').scroll(), true);
  assert.equal(steps[0].behavior, 'instant');
  assert.equal(steps[0].top, 90);
});

test('History navigation recognizes semantic paging on a site with no adapter-specific selectors', () => {
  const location = new URL('https://example.test/account/history?page=1');
  const node = (labels, container, href) => ({
    href, textContent: '',
    getAttribute: (key) => labels[key] || null,
    closest: (selector) => selector.startsWith('nav') ? container : null,
  });
  const pager = { querySelector: () => ({ textContent: '1' }) };
  const disabled = node({ 'aria-label': 'Next page', 'aria-disabled': 'true' }, pager);
  const external = node({ rel: 'next' }, pager, 'https://example.invalid/account/history?page=2');
  const numbered = node({ 'aria-label': 'Go to page 2' }, pager, '?page=2');
  const context = vm.createContext({ URL, location, document: { getElementById: () => null } });
  vm.runInContext(readFileSync(new URL('./historyViewport.js', import.meta.url), 'utf8'), context);
  const next = context.memorHistoryNavigation({ querySelectorAll: () => [disabled, external, numbered] });
  assert.equal(next.node, numbered);
  assert.equal(next.url, 'https://example.test/account/history?page=2');
  const ambiguous = node({ 'aria-label': 'Go to page 2' }, pager, '?page=2&sort=other');
  assert.equal(context.memorHistoryNavigation({ querySelectorAll: () => [numbered, ambiguous] }), null);
});
