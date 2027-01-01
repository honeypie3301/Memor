(() => {
  const hosts = {
    instagram: /^(?:www\.)?instagram\.com$/,
    pinterest: /^(?:(?:www|[a-z]{2})\.)?pinterest\.com$/,
    imdb: /^(?:www\.)?imdb\.com$/,
    spotify: /^open\.spotify\.com$/,
  };

  function platformOf(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
      return Object.keys(hosts).find((platform) => hosts[platform].test(url.hostname)) || null;
    } catch {
      return null;
    }
  }

  const imdbAccount = /^(?:ur\d+|p\.[a-z0-9]{10,64})$/i;

  function imdbProfileId(pathname) {
    const id = /^\/user\/([^/]+)(?:\/|$)/i.exec(pathname)?.[1];
    return id && imdbAccount.test(id) ? id : null;
  }

  const instagramUsername = /^(?!\.)[a-z0-9_](?:[a-z0-9_.]{0,28}[a-z0-9_])?$/i;

  function instagramViewer(scripts) {
    const matches = new Map();
    for (const text of scripts) {
      if (!text || text.length > 2_000_000 || !text.includes('"PolarisViewer"')) continue;
      let source;
      try { source = JSON.parse(text); } catch { continue; }
      const work = [source];
      for (let seen = 0; work.length && seen < 25_000; seen++) {
        const node = work.pop();
        if (!node || typeof node !== 'object') continue;
        let entry = Array.isArray(node) && node[0] === 'PolarisViewer' ? node[2] : node.PolarisViewer;
        if (Array.isArray(entry) && entry.length === 1) [entry] = entry;
        if (entry && typeof entry === 'object') {
          const data = entry.data;
          const id = typeof entry.id === 'string' ? entry.id : data?.id;
          const username = data?.username;
          if (typeof id === 'string' && /^[1-9]\d{0,23}$/.test(id) &&
              typeof username === 'string' && instagramUsername.test(username) &&
              (!data.id || String(data.id) === id)) matches.set(`${id}:${username.toLowerCase()}`, username);
        }
        work.push(...Object.values(node).filter((value) => value && typeof value === 'object').slice(0, 500));
      }
    }
    return matches.size === 1 ? matches.values().next().value : null;
  }

  function instagramHistoryUrl(view, username) {
    const base = 'https://www.instagram.com';
    if (['likes', 'comments'].includes(view)) return `${base}/your_activity/interactions/${view}/`;
    if (!instagramUsername.test(username || '')) return null;
    const user = encodeURIComponent(username);
    if (view === 'saved-all') return `${base}/${user}/saved/all-posts/`;
    return ['saved', 'following', 'reposts'].includes(view) ? `${base}/${user}/${view}/` : null;
  }

  const historyScopes = {
    x: { likes: 'Likes', bookmarks: 'Bookmarks', following: 'Following' },
    reddit: { saved: 'Saved', upvoted: 'Upvoted', downvoted: 'Downvoted', comments: 'Comments' },
    instagram: { likes: 'Likes', saved: 'Saved posts and collections', reposts: 'Reposts', comments: 'Comments', following: 'Following' },
    pinterest: { boards: 'Saved pins and boards', following: 'Following' },
    imdb: { ratings: 'Ratings', watchlist: 'Watchlist', reviews: 'Reviews', lists: 'Lists', interests: 'Interests' },
    spotify: { playlists: 'Playlists and tracks' },
  };

  function instagramPostCaption(html, code) {
    if (!html || html.length > 6_000_000) return null;
    for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (!attrs.includes('application/json') || !body.includes(code)) continue;
      let parsed;
      try { parsed = JSON.parse(body); } catch { continue; }
      const pending = [parsed];
      for (let seen = 0; pending.length && seen < 30000; seen++) {
        const node = pending.pop();
        if (!node || typeof node !== 'object') continue;
        if (node.code === code || node.shortcode === code) {
          const caption = node.caption?.text || node.caption_text || node.edge_media_to_caption?.edges?.[0]?.node?.text ||
            (typeof node.caption === 'string' ? node.caption : null);
          if (typeof caption === 'string' && caption.trim()) return caption.trim().slice(0, 2200);
        }
        for (const value of Object.values(node)) if (value && typeof value === 'object') pending.push(value);
      }
    }
    return null;
  }

  function captionPlatform(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
      if (['x.com', 'twitter.com'].includes(url.hostname)) return 'x';
      if (['www.facebook.com', 'web.facebook.com'].includes(url.hostname)) return 'facebook';
      if (url.hostname === 'bsky.app') return 'bsky';
      if (url.hostname === 'www.youtube.com') return 'youtube';
      if (['www.reddit.com', 'old.reddit.com', 'reddit.com'].includes(url.hostname)) return 'reddit';
      const platform = platformOf(url.href);
      return ['instagram', 'pinterest'].includes(platform) ? platform : null;
    } catch { return null; }
  }

  globalThis.memorPersonalPlatforms = { platformOf, imdbProfileId, imdbAccount, instagramUsername, instagramHistoryUrl,
    instagramViewer, instagramPostCaption, historyScopes, captionPlatform };
})();
