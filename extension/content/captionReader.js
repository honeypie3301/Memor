(() => {
  const runtime = chrome.runtime;
  if (!runtime?.id || globalThis.memorCaptionReader === runtime.id) return;
  globalThis.memorCaptionReader = runtime.id;
  const { captionPlatform, instagramPostCaption } = globalThis.memorPersonalPlatforms;
  const instagramCode = (url) => /^\/(?:p|reels?|tv)\/([\w-]+)\/?$/.exec(url.pathname)?.[1];
  const postPaths = {
    instagram: (url) => Boolean(instagramCode(url)),
    facebook: (url) => /\/(?:posts|reel|videos)\//.test(url.pathname) ||
      (['/story.php', '/permalink.php', '/photo.php'].includes(url.pathname) && url.searchParams.size > 0),
    bsky: (url) => /^\/profile\/[^/]+\/post\/[^/]+\/?$/.test(url.pathname),
    youtube: (url) => (url.pathname === '/watch' && url.searchParams.has('v')) || /^\/shorts\/[^/]+\/?$/.test(url.pathname),
    reddit: (url) => /^\/(?:r\/[^/]+\/)?comments\/[\w]+(?:\/[^/]+)?\/?$/i.test(url.pathname),
    pinterest: (url) => /^\/pin\/\d+\/?$/.test(url.pathname),
  };
  const normalize = (path) => path.replace(/\/$/, '');
  const extract = (doc, platform) => {
    if (platform === 'instagram') {
      const caption = doc.querySelector('article [data-testid="post-caption"], article [data-ad-rendering-role="caption"], article h1');
      if (caption?.textContent?.trim()) return caption.textContent.trim();
    }
    const selectors = {
      bsky: '[data-testid="postText"]',
      reddit: 'shreddit-post [slot="text-body"], .sitetable .expando .usertext-body',
      facebook: '[data-ad-rendering-role="story_message"]',
    };
    const direct = selectors[platform] && doc.querySelector(selectors[platform])?.textContent?.trim();
    if (direct) return direct;
    const description = doc.querySelector('meta[property="og:description"], meta[name="description"]')?.content?.trim();
    if (!description || /(?:^log in|^sign (?:in|up)|log into facebook|^instagram\b|^you.?re offline)/i.test(description)) return null;
    if (platform === 'instagram') {
      return /\bon\s+[^:\n]+:\s*["“]([\s\S]+)["”]\.?$/i.exec(description)?.[1]?.trim() || null;
    }
    return description;
  };

  async function read(value, expectedCode) {
    let url = new URL(value);
    const platform = captionPlatform(url.href);
    if (expectedCode !== undefined && (platform !== 'instagram' || instagramCode(url) !== expectedCode)) return {};
    if (platform === 'instagram' && captionPlatform(location.href) === platform && url.origin !== location.origin) {
      url = new URL(url.pathname, location.origin);
    }
    if (!postPaths[platform]?.(url) || url.origin !== location.origin) return {};
    const current = new URL(location.href);
    const onPost = platform === 'instagram' ? instagramCode(current) === instagramCode(url) :
      normalize(current.pathname) === normalize(url.pathname) &&
      (url.search === current.search || ['bsky', 'pinterest', 'reddit'].includes(platform));
    if (onPost) {
      const caption = extract(document, platform) || (platform === 'instagram' &&
        instagramPostCaption(document.documentElement?.outerHTML || '', instagramCode(url)));
      if (caption) return { caption: caption.slice(0, 2200) };
    }
    const response = await fetch(url, { credentials: 'same-origin', signal: AbortSignal.timeout(5500) });
    if ([401, 403, 429].includes(response.status)) return { blocked: response.status };
    const final = new URL(response.url);
    if (!response.ok || final.origin !== url.origin || !postPaths[platform](final) ||
        (platform === 'instagram' ? instagramCode(final) !== instagramCode(url) :
          normalize(final.pathname) !== normalize(url.pathname) || (['facebook', 'youtube'].includes(platform) && url.search !== final.search))) return {};
    const html = await response.text();
    if (html.length > 7_000_000) return {};
    const structured = platform === 'instagram' && instagramPostCaption(html, instagramCode(url));
    if (structured) return { caption: structured };
    const doc = new DOMParser().parseFromString(html.replace(/<(?:audio|video|source|iframe|img|link)\b[^>]*>/gi, ''), 'text/html');
    const caption = extract(doc, platform);
    return caption ? { caption: caption.slice(0, 2200) } : {};
  }

  runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== runtime.id || message?.type !== 'XAL_READ_PLATFORM_CAPTION') return false;
    void read(message.url, message.instagramCode).then(reply).catch(() => reply({}));
    return true;
  });
})();
