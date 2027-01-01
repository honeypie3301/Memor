(() => {
  const scrollSteps = new WeakMap();
  function viewport(selectors, keyOf = defaultKey) {
    const root = document.scrollingElement;
    const nodes = [...document.querySelectorAll(selectors)];
    let scroller = root;
    for (let parent = nodes[0]?.parentElement; parent && parent !== root; parent = parent.parentElement) {
      if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) {
        scroller = parent;
        break;
      }
    }
    const ids = nodes.map(keyOf);
    const bounds = scroller && scroller !== root ? scroller.getBoundingClientRect() : { top: 0, bottom: innerHeight };
    const visible = nodes.flatMap((node, index) => {
      const rect = node.getBoundingClientRect();
      return ids[index] && rect.height > 0 && rect.bottom > bounds.top && rect.top < bounds.bottom ? [ids[index]] : [];
    });
    const position = scroller?.scrollTop || 0;
    const step = scroller && scrollSteps.get(scroller);
    let moving = false;
    if (step) {
      if (Math.abs(position - step.top) <= 2) scrollSteps.delete(scroller);
      else if (Date.now() >= step.deadline) {
        // Hidden tabs can suspend compositor animations. Finish this same step before scanning again.
        scroller.scrollTo({ top: step.top, behavior: 'instant' });
        scrollSteps.delete(scroller);
        moving = true;
      } else moving = true;
    }
    const atBottom = Boolean(scroller && position + scroller.clientHeight >= scroller.scrollHeight - 2);
    const visibleMarker = (selector) => [...document.querySelectorAll(selector)].some((node) => node.getClientRects().length > 0);
    return {
      signature: [ids.length, ids[0] || '', ids.at(-1) || '', ...visible, scroller?.scrollHeight || 0, position].join('|'),
      anchors: visible.slice(-3),
      bottom: atBottom,
      rows: ids.filter(Boolean).length,
      end: visibleMarker('shreddit-feed [data-testid="end-of-feed"], [data-testid="primaryColumn"] [data-testid="emptyState"]'),
      busy: moving || visibleMarker('[data-testid="primaryColumn"] [data-testid="loadingIndicator"], shreddit-feed[aria-busy="true"], shreddit-feed [role="progressbar"]'),
      scroll() {
        if (!scroller || atBottom || moving) return false;
        const top = Math.min(scroller.scrollHeight - scroller.clientHeight,
          position + Math.max(1, Math.floor(scroller.clientHeight * 0.90)));
        const smooth = !document.hidden && typeof matchMedia === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
        if (smooth) scrollSteps.set(scroller, { top, deadline: Date.now() + 800 });
        scroller.scrollTo({ top, behavior: smooth ? 'smooth' : 'instant' });
        return smooth || scroller.scrollTop !== position;
      },
    };
  }
  function defaultKey(node) {
    return node.querySelector('a[href*="/status/"]')?.getAttribute('href') ||
      node.querySelector('a[href^="/"]')?.getAttribute('href') || node.getAttribute('id') || null;
  }

  // Shared history navigation for new adapters. Prefer browser semantics and local
  // pagination evidence before adding a platform exception. The runner must confirm
  // that an action produces a new batch before advancing again.
  function historyNavigation(root, { atBottom = false } = {}) {
    const currentUrl = new URL(location.href);
    const nodes = [...(root?.querySelectorAll('button, a[href], [role="button"], [role="link"]') || [])];
    const choices = [];
    for (const node of nodes) {
      if (node.disabled || node.getAttribute('aria-disabled') === 'true' ||
          node.closest('[aria-hidden="true"], [inert], [hidden], aside, [role="dialog"]')) continue;
      const labels = [node.getAttribute('aria-label'), node.textContent, node.getAttribute('title'),
        globalThis.memorControlHints?.label(node),
        node.getAttribute('aria-labelledby')?.split(/\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ')]
        .map((label) => label?.replace(/\s+/g, ' ').trim()).filter(Boolean);
      const href = node.href;
      let target;
      if (href) {
        try { target = new URL(href, currentUrl); } catch { continue; }
        if (target.origin !== currentUrl.origin ||
            target.pathname.replace(/\/$/, '') !== currentUrl.pathname.replace(/\/$/, '')) continue;
      }
      const relNext = node.getAttribute('rel')?.toLowerCase().split(/\s+/).includes('next');
      const landmark = node.closest('nav[aria-label*="pagin" i], [role="navigation"][aria-label*="pag" i], [data-testid*="pagination" i]');
      const current = Number(landmark?.querySelector('[aria-current="page"]')?.textContent?.trim());
      const nextNumber = current > 0 && labels.some((label) => Number(/^(?:go to )?(?:page )?(\d+)$/i.exec(label)?.[1]) === current + 1);
      const nextLabel = labels.some((label) => /^(?:next(?: page)?|go to next page)$/i.test(label));
      let nearbyPager = false;
      if (nextLabel) {
        for (let parent = node.parentElement, depth = 0; parent && parent !== root && depth < 5; parent = parent.parentElement, depth++) {
          const text = parent.innerText || parent.textContent || '';
          if (/\bprevious\b/i.test(text) && /\b\d+\s+(?:of|\/)\s+\d+\b/i.test(text)) {
            nearbyPager = true;
            break;
          }
        }
      }
      const more = atBottom && !href && labels.some((label) => /^(?:load|show|see) more(?: (?:items|posts|results|titles|entries))?$/i.test(label));
      const pageLabel = labels.some((label) => /^(?:next page|go to next page)$/i.test(label));
      const priority = relNext ? 6 : (landmark && nextLabel) || nearbyPager ? 5 :
        (landmark && nextNumber) ? 4 : (atBottom && pageLabel) ? 3 : more ? 2 : 0;
      if (priority) choices.push({
        node, priority, append: priority === 2,
        url: target && target.search !== currentUrl.search ? target.href : null,
      });
    }
    choices.sort((a, b) => b.priority - a.priority);
    const chosen = choices[0];
    if (!chosen) return null;
    if (choices[1]?.priority === chosen.priority) {
      if (chosen.url && choices.every((choice) => choice.priority !== chosen.priority || choice.url === chosen.url)) return chosen;
      return null;
    }
    return chosen;
  }
  globalThis.memorHistoryViewport = viewport;
  globalThis.memorHistoryNavigation = historyNavigation;
})();
