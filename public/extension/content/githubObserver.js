(() => {
  const { emit, itemEvent, waitFor } = globalThis.memorSocialCapture;
  const pendingKey = 'memor-github-pending';
  const handlePattern = /^[a-z0-9](?:[a-z0-9-]{0,38})$/i;
  const name = () => document.querySelector('meta[name="user-login"]')?.content?.trim() || null;

  function repo(raw) {
    try {
      const url = new URL(raw, location.origin);
      const match = /^\/([\w.-]+)\/([\w.-]+)(?:\/(?:star|unstar|subscription))?\/?$/.exec(url.pathname);
      if (url.origin !== 'https://github.com' || !match) return null;
      const path = match[1] + '/' + match[2];
      return { id: path.toLowerCase(), url: 'https://github.com/' + path, text: path, author: match[1], kind: 'repository' };
    } catch { return null; }
  }

  const visible = (node) => Boolean(node?.getClientRects().length) &&
    !node.closest('[hidden], [aria-hidden="true"], .d-none');

  function marker(item, category) {
    const selectors = category === 'star' ? 'form[action$="/star"], form[action$="/unstar"]' : 'form[action$="/subscription"]';
    const forms = [...document.querySelectorAll(selectors)].filter((form) => repo(form.action)?.id === item.id);
    if (category === 'star') {
      const active = forms.find((form) => visible(form) && [...form.querySelectorAll('button')].some(visible));
      if (active) return /\/unstar$/.test(new URL(active.action).pathname);
    } else {
      for (const form of forms) {
        const selected = form.querySelector('input[name="do"]:checked');
        if (selected && ['subscribed', 'included', 'ignore', 'ignored', 'unsubscribe'].includes(selected.value)) {
          return selected.value === 'subscribed';
        }
        const group = form.closest('details, details-menu, [data-target="subscription-menu.menu"]') || form.parentElement;
        const button = group?.querySelector('summary, button[aria-haspopup="menu"]');
        const label = (button?.getAttribute('aria-label') || globalThis.memorControlHints?.label(button) || button?.textContent || '').trim();
        if (/^(?:unwatch|watching)\b/i.test(label)) return true;
        if (/^(?:watch|notifications)\b/i.test(label)) return false;
      }
    }
    return null;
  }

  const transitions = new Map();

  function confirm(change) {
    if (transitions.has(change.id)) return;
    transitions.set(change.id, true);
    waitFor(() => name()?.toLowerCase() === change.account.toLowerCase() &&
      marker(change.item, change.category) === change.expected).then((confirmed) => {
      const list = readPending().filter((entry) => entry.id !== change.id);
      try { sessionStorage.setItem(pendingKey, JSON.stringify(list)); } catch {}
      transitions.delete(change.id);
      if (!confirmed || Date.now() - change.at > 30000) return;
      if (change.category === 'star') emit(change.expected ? 'bookmark' : 'unbookmark', change.account, change.item);
      else emit(change.expected ? 'follow' : 'unfollow', change.account, change.item);
    }).catch(() => transitions.delete(change.id));
  }

  function readPending() {
    try { return JSON.parse(sessionStorage.getItem(pendingKey) || '[]').filter((entry) => Date.now() - entry.at < 30000); }
    catch { return []; }
  }

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || !name()) return;
    const item = repo(form.action);
    if (!item) return;
    const action = new URL(form.action).pathname.split('/').at(-1);
    const value = event.submitter?.value || new FormData(form).get('do');
    const category = ['star', 'unstar'].includes(action) ? 'star' : action === 'subscription' ? 'watch' : null;
    if (!category) return;
    if (category === 'watch' && !['subscribed', 'included', 'ignore', 'ignored', 'unsubscribe'].includes(value)) return;
    const expected = category === 'star' ? action === 'star' : value === 'subscribed';
    if (marker(item, category) === expected) return;
    const change = { account: name(), item, category, expected, id: crypto.randomUUID(), at: Date.now() };
    try { sessionStorage.setItem(pendingKey, JSON.stringify([...readPending(), change].slice(-30))); } catch {}
    confirm(change);
  }, true);

  function scan(account, expectedUrl) {
    const url = new URL(location.href);
    if (expectedUrl && url.href !== expectedUrl) return { loading: true };
    if (!name() || name().toLowerCase() !== account.toLowerCase()) return { error: 'The signed-in GitHub account changed.' };
    if (url.pathname.toLowerCase() !== '/' + account.toLowerCase() || url.searchParams.get('tab') !== 'stars') {
      return { error: 'GitHub did not load the signed-in account’s Stars page.' };
    }
    const items = new Map();
    const cards = document.querySelectorAll('.col-12.d-block.width-full.border-bottom, [data-testid="starred-repository"], [data-testid="starred-repo"]');
    for (const card of cards) {
      const item = repo(card.querySelector('h3 a[href], a[data-testid="repository-link"]')?.getAttribute('href'));
      if (!item) continue;
      item.text = card.querySelector('[itemprop="description"]')?.textContent?.trim() || item.text;
      items.set(item.id, item);
    }
    const nextLink = [...document.querySelectorAll('a[rel="next"], .paginate-container a, [aria-label="Pagination"] a')]
      .find((link) => link.rel === 'next' || /^(?:next|next page)$/i.test((link.getAttribute('aria-label') ||
        globalThis.memorControlHints?.label(link) || link.textContent || '').trim()));
    const main = document.querySelector('main, [role="main"]') || document.body;
    const empty = /(?:hasn.t|haven.t|have not) starred any|no starred repositories|doesn.t have any starred repositories/i.test(main?.textContent || '');
    if (!items.size && !empty && document.querySelector('main [aria-busy="true"], turbo-frame[busy]')) return { loading: true };
    if (items.size && !nextLink && document.querySelector('.paginate-container a.next_page:not([aria-disabled="true"]), [aria-label="Pagination"] button[aria-label*="Next" i]:not([disabled])')) {
      return { events: [...items.values()].map((item) => itemEvent('bookmark', account, item, true)), loadedOnly: true };
    }
    if (!items.size && !empty) return { error: 'GitHub’s Stars list did not expose any recognizable repositories.' };
    return { events: [...items.values()].map((item) => itemEvent('bookmark', account, item, true)), next: nextLink?.href || null };
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message?.type === 'XAL_GITHUB_ACCOUNT') reply({ account: handlePattern.test(name() || '') ? name() : null });
    else if (message?.type === 'XAL_GITHUB_STAR_PAGE' && handlePattern.test(message.account || '')) reply(scan(message.account, message.url));
    return false;
  });
  for (const pending of readPending()) confirm(pending);
})();
