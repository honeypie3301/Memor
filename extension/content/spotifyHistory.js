(() => {
  const runtime = chrome.runtime;
  if (!runtime.id || globalThis.memorSpotifyHistory === runtime.id) return;
  globalThis.memorSpotifyHistory = runtime.id;

  const library = '[data-testid="your-library"], [data-testid="library-container"], #Desktop_LeftSidebar_Id';
  const playlist = '[data-testid="playlist-tracklist"], [data-testid="playlist-page"]';
  const rows = '[data-testid="tracklist-row"], [role="row"][aria-rowindex]';
  const playlistPath = /^\/playlist\/([\da-z]+)\/?$/i;
  const trackPath = /^\/track\/([\da-z]+)\/?$/i;
  let verified;
  let openedMenu = 0;

  function urlOf(anchor) {
    try {
      const url = new URL(anchor?.href, location.origin);
      return url.origin === location.origin ? url : null;
    } catch { return null; }
  }

  function account() {
    const menu = document.querySelector('[data-testid="user-widget-dropdown"], [role="menu"]:has(a[href^="/user/"])');
    const profile = menu?.querySelector('a[href^="/user/"]');
    const identity = /^\/user\/([\w.-]+)\/?$/.exec(urlOf(profile)?.pathname || '')?.[1];
    if (identity) {
      verified = identity;
      const toggle = document.querySelector('[data-testid="user-widget-link"][aria-expanded="true"]');
      if (openedMenu && toggle) toggle.click();
      openedMenu = 0;
    }
    if (verified && !document.querySelector('a[href*="accounts.spotify.com"][data-testid="login-button"]')) return verified;
    const toggle = document.querySelector('[data-testid="user-widget-link"], button[data-testid="user-widget"]');
    if (toggle && !menu && Date.now() - openedMenu > 3000) {
      openedMenu = Date.now();
      toggle.click();
    }
    return null;
  }

  function event(who, type, id, url, text, metadata) {
    const key = `history:spotify:${who}:${type}:${metadata.playlistId || ''}:${id}`;
    return {
      id: key, dedupeKey: key, platform: 'spotify', eventType: type, sourceOrigin: 'live_extension',
      accountUsername: who, postId: id, postUrl: url, postText: text || null,
      targetDisplayName: metadata.playlistName || null, capturedAt: new Date().toISOString(),
      rawMeta: JSON.stringify({ capturedFrom: 'catch_up', ...metadata }),
    };
  }

  runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== runtime.id) return false;
    if (message?.type === 'XAL_AUTO_HISTORY_ACCOUNT') {
      reply({ account: account() });
      return false;
    }
    if (message?.type !== 'XAL_AUTO_HISTORY_PAGE' || message.platform !== 'spotify') return false;
    const who = account();
    if (!who || who !== message.account) { reply({ loading: true }); return false; }
    const isLibrary = message.view === 'playlists';
    const list = document.querySelector(isLibrary ? library : playlist);
    const id = playlistPath.exec(location.pathname)?.[1];
    if (!list || (!isLibrary && !id)) { reply({ loading: true, accountVerified: true }); return false; }
    const selector = isLibrary ? `:is(${library}) a[href*="/playlist/"]` : `:is(${playlist}) :is(${rows})`;
    const viewport = globalThis.memorHistoryViewport?.(selector,
      (node) => node.getAttribute('href') || node.getAttribute('aria-rowindex') || node.textContent?.slice(0, 80));
    if (!viewport) { reply({ loading: true, accountVerified: true }); return false; }
    const busy = viewport.busy || list.getAttribute('aria-busy') === 'true';
    if (message.scroll) {
      reply({ moved: !busy && message.signature === viewport.signature && viewport.scroll() });
      return false;
    }
    const events = new Map();
    const children = new Map();
    if (isLibrary) {
      for (const link of list.querySelectorAll('a[href*="/playlist/"]')) {
        const url = urlOf(link);
        const key = playlistPath.exec(url?.pathname || '')?.[1];
        if (!key) continue;
        const label = link.innerText?.split('\n')[0]?.trim() || link.getAttribute('aria-label') || key;
        const target = `https://open.spotify.com/playlist/${key}`;
        children.set(key, { url: target, label });
        events.set(key, event(who, 'collection', key, target, label, { playlistId: key }));
      }
    } else {
      const playlistName = document.querySelector('main h1')?.textContent?.trim() || message.group?.name;
      for (const row of list.querySelectorAll(rows)) {
        const a = row.querySelector('a[href*="/track/"]');
        const key = trackPath.exec(urlOf(a)?.pathname || '')?.[1] ||
          /^spotify:track:([\da-z]+)$/i.exec(row.getAttribute('data-uri') || '')?.[1];
        if (!key) continue;
        const title = a?.textContent?.trim() || row.querySelector('[data-testid="track-name"]')?.textContent?.trim();
        const artists = [...row.querySelectorAll('a[href*="/artist/"]')].map((link) => link.textContent.trim()).filter(Boolean);
        const position = Number(row.getAttribute('aria-rowindex'));
        const text = [title, artists.join(', ')].filter(Boolean).join(' · ');
        events.set(key, event(who, 'track', key, `https://open.spotify.com/track/${key}`, text,
          { playlistId: id, playlistName, artists, ...(position > 0 ? { position } : {}) }));
      }
    }
    reply({ events: [...events.values()], children: [...children.values()], busy, bottom: viewport.bottom,
      end: !busy && Boolean(list.querySelector('[data-testid="empty-state"]')),
      signature: viewport.signature, anchors: viewport.anchors });
    return false;
  });
})();
