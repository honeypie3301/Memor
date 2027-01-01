(() => {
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
    const atBottom = Boolean(scroller && position + scroller.clientHeight >= scroller.scrollHeight - 2);
    const visibleMarker = (selector) => [...document.querySelectorAll(selector)].some((node) => node.getClientRects().length > 0);
    return {
      signature: [ids.length, ids[0] || '', ids.at(-1) || '', ...visible, scroller?.scrollHeight || 0, position].join('|'),
      anchors: visible.slice(-3),
      bottom: atBottom,
      rows: ids.filter(Boolean).length,
      end: visibleMarker('shreddit-feed [data-testid="end-of-feed"], [data-testid="primaryColumn"] [data-testid="emptyState"]'),
      busy: visibleMarker('[data-testid="primaryColumn"] [data-testid="loadingIndicator"], shreddit-feed[aria-busy="true"], shreddit-feed [role="progressbar"]'),
      scroll() {
        if (!scroller || atBottom) return false;
        scroller.scrollTo({ top: position + Math.max(1, Math.floor(scroller.clientHeight * 0.78)), behavior: 'instant' });
        return scroller.scrollTop !== position;
      },
    };
  }
  function defaultKey(node) {
    return node.querySelector('a[href*="/status/"]')?.getAttribute('href') ||
      node.querySelector('a[href^="/"]')?.getAttribute('href') || node.getAttribute('id') || null;
  }
  globalThis.memorHistoryViewport = viewport;
})();
