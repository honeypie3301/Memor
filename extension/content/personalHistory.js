(() => {
  // Platform maintenance: test each account menu and history view in the signed-in
  // browser, including regional hosts, legacy/grid layouts, and empty or loading
  // states. Add a fixture for each distinct layout and verify its events reach the
  // desktop timeline. Keep unrecognized layouts distinct from empty histories.
  const { platformOf, imdbProfileId, instagramHistoryUrl, instagramViewer, instagramPostCaption } = globalThis.memorPersonalPlatforms;
  const platform = platformOf(location.href);
  const runtime = chrome.runtime;
  if (!platform || !runtime?.id || globalThis.memorPersonalHistory === runtime.id) return;
  globalThis.memorPersonalHistory = runtime.id;

  const path = (url) => url.pathname.replace(/\/$/, '');
  const instagramPost = /^\/(?:p|reels?|tv)\/([\w-]+)$/;
  const instagramTile = 'img[src*="ig_cache_key"]';
  const instagramTileControl = '[role="button"], [data-bloks-name="bk.components.Flexbox"]';
  let savedSignalsPath;
  let savedFeedComplete = false;
  const savedSignals = new Map();
  const instagramCaptions = new Map();
  if (platform === 'instagram') {
    document.addEventListener('memor:instagram-caption', (message) => {
      try {
        const { code, caption } = JSON.parse(message.detail);
        if (!/^[\w-]{3,32}$/.test(code) || typeof caption !== 'string' || !caption.trim()) return;
        instagramCaptions.set(code, caption.trim().slice(0, 2200));
        if (instagramCaptions.size > 500) instagramCaptions.delete(instagramCaptions.keys().next().value);
      } catch { /* Ignore unrelated page events. */ }
    });
    document.addEventListener('memor:instagram-saved', (message) => {
      try {
        const payload = JSON.parse(message.detail);
        if (payload.path !== location.pathname || !/^\/[\w.-]+\/saved\/all-posts\/?$/i.test(payload.path) ||
            !Array.isArray(payload.items)) return;
        if (savedSignalsPath !== payload.path) savedSignals.clear();
        savedSignalsPath = payload.path;
        savedFeedComplete = payload.complete === true;
        for (const item of payload.items) {
          if (typeof item?.code === 'string' && /^[\w-]{3,32}$/.test(item.code)) savedSignals.set(item.code, item);
        }
      } catch { /* The page message did not contain saved history. */ }
    });
    if (typeof CustomEvent === 'function') document.dispatchEvent(new CustomEvent('memor:instagram-saved-request'));
  }
  const accountSelectors = {
    instagram: 'nav a[href]:has(img[alt*="profile" i]), [role="navigation"] a[href]:has(img[alt*="profile picture" i])',
    pinterest: 'a[data-test-id="header-profile"], [data-test-id="header-profile"] a[href], header [data-test-id="user-avatar"] a[href], nav a[aria-label^="Profile" i], nav a:has([data-test-id="header-profile"])',
    imdb: '#imdbHeader a[href^="/user/"], [data-testid="nav-user-menu"] a[href^="/user/"], #navUserMenu a[href^="/user/"]',
  };
  const profile = platform === 'pinterest' ? /^\/([\w.-]+)(?:\/_saved)?\/?$/ : /^\/([\w.-]+)\/?$/;
  let imdbProfileRequest;
  let lastImdbProofAttempt = -Infinity;
  let verifiedImdbAccount;
  let verifiedInstagramAccount;
  let instagramProof;
  let lastInstagramProof = -Infinity;
  const reserved = new Set(['home', 'explore', 'accounts', 'settings', 'ideas', 'search', 'pin', 'reels', 'direct']);
  function account(openMenu = false) {
    const candidates = [...document.querySelectorAll(accountSelectors[platform])];
    if (platform === 'instagram') candidates.push(...[...document.querySelectorAll('nav a[href], [role="navigation"] a[href]')]
      .filter((node) => /^profile$/i.test(node.innerText?.trim() || node.getAttribute('aria-label') || '')));
    for (const node of candidates) {
      const url = siteLink(node);
      if (!url) continue;
      const id = platform === 'imdb' ? imdbProfileId(url.pathname) : profile.exec(url.pathname)?.[1];
      if (id && !reserved.has(id)) return id;
    }
    if (openMenu && platform === 'imdb') {
      const menu = document.querySelector('#imdbHeader [aria-controls][aria-expanded="false"][data-testid*="account"], #imdbHeader label[for="navUserMenu-toggle"]');
      menu?.click();
    }
    return verifiedInstagramAccount || verifiedImdbAccount || null;
  }

  async function currentAccount() {
    const who = account(true);
    if (who) return who;
    if (platform === 'instagram') {
      const identity = instagramViewer([...document.querySelectorAll('script[type="application/json"][data-sjs]')].map((node) => node.textContent));
      if (identity) return (verifiedInstagramAccount = identity);
      if (!instagramProof && Date.now() - lastInstagramProof >= 15_000) {
        lastInstagramProof = Date.now();
        instagramProof = (async () => {
          const response = await fetch('/accounts/edit/', {
            credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(2900),
          }).catch(() => null);
          if (!response?.ok || platformOf(response.url) !== 'instagram' ||
              !/^\/accounts\/edit\/?$/.test(new URL(response.url).pathname)) return null;
          const html = await response.text();
          if (html.length > 6_000_000) return null;
          const payloads = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
            .filter(([, attrs]) => /\btype=["']application\/json["']/i.test(attrs) && /\bdata-sjs\b/i.test(attrs))
            .map(([, , text]) => text);
          return (verifiedInstagramAccount = instagramViewer(payloads));
        })().catch(() => null).finally(() => { instagramProof = null; });
      }
      return instagramProof;
    }
    if (platform !== 'imdb') return null;
    if (!imdbProfileRequest && Date.now() - lastImdbProofAttempt >= 1500) {
      lastImdbProofAttempt = Date.now();
      imdbProfileRequest = (async () => {
        // Both aliases are resolved by IMDb for the signed-in session. A public page's path is not identity proof.
        for (const alias of ['/profile/', '/list/ratings/']) {
          const response = await fetch(alias, {
            credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(2200),
          }).catch(() => null);
          if (!response?.ok || !response.redirected || platformOf(response.url) !== 'imdb') continue;
          const id = imdbProfileId(new URL(response.url).pathname);
          if (id) return (verifiedImdbAccount = id);
        }
        return account();
      })().finally(() => { imdbProfileRequest = null; });
    }
    return imdbProfileRequest;
  }

  function siteLink(anchor) {
    if (typeof anchor.href !== 'string' || !anchor.href) return null;
    try {
      const url = new URL(anchor.href, location.origin);
      return platformOf(url.href) === platform ? url : null;
    } catch { return null; }
  }

  const slot = {
    instagram: {
      likes: [instagramPost, 'like'],
      comments: [instagramPost, 'comment'],
      saved: [instagramPost, 'bookmark'],
      'saved-all': [instagramPost, 'bookmark'],
      reposts: [instagramPost, 'repost'],
    },
    pinterest: { boards: [/^\/pin\/(\d+)$/, 'bookmark'] },
    imdb: {
      ratings: [/^\/title\/(tt\d+)$/, 'rating'],
      watchlist: [/^\/title\/(tt\d+)$/, 'bookmark'],
      reviews: [/^\/review\/(rw\d+)$/, 'review'],
      interests: [/^\/interest\/(in\d+)$/, 'interest'],
      lists: [/^\/list\/(ls\d+)$/, 'collection'],
    },
  };
  const cards = '[data-testid="list-item"], [data-testid="review-card-parent"], .ipc-metadata-list-summary-item, .lister-item, [data-test-id="pin"], [role="listitem"], li, article';

  function instagramCode(mediaId) {
    if (typeof mediaId !== 'string' || !/^[1-9]\d{7,23}$/.test(mediaId)) return null;
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    let code = '';
    for (let value = BigInt(mediaId); value; value >>= 6n) {
      code = alphabet[Number(value & 63n)] + code;
    }
    return code;
  }

  function instagramCaption(root, code) {
    const cached = instagramCaptions.get(code) || savedSignals.get(code)?.caption;
    if (typeof cached === 'string' && cached.trim()) return cached.trim().slice(0, 2200);
    const caption = root?.querySelector('[data-testid="post-caption"], [data-testid="caption"], [aria-label="Caption" i] [dir="auto"], [data-ad-rendering-role="caption"]');
    const onPost = instagramPost.exec(path(location))?.[1] === code;
    const authorCaption = [...(root?.querySelectorAll?.('span[dir="auto"]') || [])].find((node) => {
      const author = node.querySelector('a[href^="/"]');
      const text = node.textContent?.trim();
      return author && author.parentElement === node && author.textContent?.trim() &&
        text && text.startsWith(author.textContent.trim()) && text.length > author.textContent.trim().length &&
        !node.closest('header, [role="list"], ul, [aria-label*="comment" i]');
    });
    const author = authorCaption?.querySelector('a[href^="/"]')?.textContent?.trim();
    const text = caption?.textContent || (authorCaption && author && authorCaption.textContent?.trim().slice(author.length)) ||
      (onPost ? root?.querySelector('h1')?.textContent : null);
    if (text?.trim()) return text.trim().slice(0, 2200);
    return onPost && document.documentElement?.outerHTML
      ? instagramPostCaption(document.documentElement.outerHTML, code) : null;
  }

  // The Likes grid can render buttons with CDN thumbnails instead of post anchors.
  function instagramTileCode(image) {
    try {
      const thumbnail = new URL(image.currentSrc || image.src);
      if (!/(?:^|\.)(?:cdninstagram\.com|fbcdn\.net)$/i.test(thumbnail.hostname)) return null;
      const key = thumbnail.searchParams.get('ig_cache_key')?.split('.')[0];
      if (!key || !/^[A-Za-z0-9_+=/-]{1,128}$/.test(key)) return null;
      const decoded = atob(key.replace(/-/g, '+').replace(/_/g, '/'));
      const mediaId = /^([1-9]\d{18})(?:_|$)/.exec(decoded)?.[1];
      return instagramCode(mediaId);
    } catch {
      return null;
    }
  }

  function record(who, view, group, id, url, text, metadata = {}) {
    const label = group ? `${group.parent ? group.parent + ' / ' : ''}${group.name}` : null;
    const type = metadata.type;
    const scope = group?.url || (view === 'saved-all' ? 'saved' : view);
    const key = `history:${platform}:${who?.toLowerCase() || 'unknown'}:${type}:${id}:${scope}:${metadata.rating || ''}`;
    return {
      id: key, dedupeKey: key, platform, eventType: type, sourceOrigin: 'live_extension',
      accountUsername: who, postId: id, postUrl: url, postText: text || null,
      targetUsername: type === 'follow' ? id : null, targetDisplayName: label,
      targetUrl: type === 'follow' ? url : null, activityAt: null, capturedAt: new Date().toISOString(),
      rawMeta: JSON.stringify({ capturedFrom: 'catch_up', view, group, ...metadata }),
    };
  }

  const liveControls = {
    instagram: [
      { on: /^(?:unlike|liked)(?: this (?:post|reel))?$/i, off: /^like(?: this (?:post|reel))?$/i,
        hook: /^(?:post-)?like-button$/i, route: instagramPost, add: 'like', remove: 'unlike' },
      { on: /^(?:unsave(?: this)?(?: post| reel)?|remove from saved|saved)$/i, off: /^(?:save(?: this)?(?: post| reel)?|save to collection)$/i,
        hook: /^(?:post-)?(?:save|bookmark)-button$/i, route: instagramPost, add: 'bookmark', remove: 'unbookmark' },
      { on: /^(?:reposted|remove repost|undo repost|unrepost)$/i, off: /^repost(?: this)?(?: post| reel)?$/i,
        hook: /^(?:post-)?repost-button$/i, route: instagramPost, add: 'repost', remove: 'unrepost' },
    ],
    pinterest: [
      { on: /^(?:unsave(?: pin)?|saved(?: to .+)?|remove from (?:board|saved))$/i, off: /^save(?: pin| to .+)?$/i,
        hook: /^(?:board-dropdown-save-button|pin-action-bar-save-button|save-button)$/i,
        route: /^\/pin\/(\d+)$/, add: 'bookmark', remove: 'unbookmark' },
      { on: /^(?:following|unfollow)(?: @?[\w.-]+)?$/i, off: /^follow(?: @?[\w.-]+)?$/i,
        hook: /^(?:profile-follow-button|user-follow-button|follow-button)$/i,
        route: /^\/([\w.-]+)(?:\/_profile|\/_saved)?$/, add: 'follow', remove: 'unfollow' },
    ],
    imdb: [
      { on: /^(?:added to|remove from) (?:your )?watchlist$/i, off: /^(?:add to (?:your )?watchlist|\+ watchlist)$/i,
        hook: /^(?:tm-box-wl-button|watchlist-button)$/i, route: /^\/title\/(tt\d+)$/, add: 'bookmark', remove: 'unbookmark' },
    ],
  };
  const clickable = 'button, [role="button"], [role="menuitem"]';
  const liveStats = { clicks: 0, recognized: 0, queued: 0, latest: '' };
  const pendingActions = new Map();
  const sentActions = new Map();
  const instagramClicks = new Map();
  let recentInstagramClick;
  let shareIntent;

  function queueLive(entry, family) {
    const key = `${family}:${entry.postId}`;
    const previous = sentActions.get(key);
    if (previous?.type === entry.eventType && Date.now() - previous.at < 5500) return;
    const receipt = { type: entry.eventType, at: Date.now() };
    sentActions.set(key, receipt);
    if (sentActions.size > 500) sentActions.delete(sentActions.keys().next().value);
    entry.id = entry.dedupeKey = 'live:' + platform + ':' + crypto.randomUUID();
    entry.activityAt = entry.capturedAt;
    runtime.sendMessage({ type: 'XAL_RECORD_EVENT', event: entry }).then((response) => {
      if (response?.queued === true) {
        liveStats.queued += 1;
        liveStats.latest = 'The browser queued the action.';
      } else throw new Error('No queue acknowledgement');
    }).catch(() => {
      if (sentActions.get(key) === receipt) sentActions.delete(key);
      liveStats.latest = 'The action was confirmed, but the queue did not acknowledge it.';
    });
  }

  if (platform === 'instagram') document.addEventListener('memor:instagram-action-confirmed', (event) => {
    if (!runtime.id) return;
    let signal;
    try { signal = JSON.parse(event.detail); } catch { return; }
    const code = instagramCode(signal?.mediaId);
    const intent = (signal?.action === 'share' && shareIntent) || instagramClicks.get(code) || recentInstagramClick;
    if (!intent || Date.now() > (intent.expires || intent.at + 12_000)) return;
    const who = account();
    if ((who && intent.who && who !== intent.who) || !code ||
        !['like', 'unlike', 'save', 'unsave', 'repost', 'unrepost', 'share'].includes(signal?.action)) return;
    if (intent.code && intent.code !== code) return;
    if (signal.action === 'share' && intent !== shareIntent && intent.code !== code) return;
    const actorId = typeof signal.actorId === 'string' && /^\d{1,24}$/.test(signal.actorId) ? signal.actorId : null;
    if (!who && !actorId && intent.code !== code) {
      liveStats.latest = 'Instagram confirmed a change, but Sight could not tie it to this post or account.';
      return;
    }
    liveStats.recognized += 1;
    const type = { save: 'bookmark', unsave: 'unbookmark' }[signal.action] || signal.action;
    const family = signal.action.endsWith('save') ? 'bookmark' : signal.action.endsWith('like') ? 'like' :
      signal.action.endsWith('repost') ? 'repost' : 'share';
    const caption = typeof signal.caption === 'string' && signal.caption.trim()
      ? signal.caption.trim().slice(0, 2200) : instagramCaption(intent.article, code);
    if (family === 'share') shareIntent = null;
    queueLive(record(who, 'live', null, code, `${location.origin}/p/${code}/`, caption,
      { type, capturedFrom: 'live', confirmation: 'site_response', actorId,
        ...(typeof signal.collectionId === 'string' && /^\d{1,24}$/.test(signal.collectionId)
          ? { collectionIds: [signal.collectionId] } : {}) }), family);
  });

  function pinterestConfirmation(active) {
    const expected = active ? /^(?:pin )?saved(?: to .+)?$/i : /^(?:pin )?removed from .+$|^pin unsaved$/i;
    return [...document.querySelectorAll('[data-test-id*="toast"], [role="status"], [role="alert"]')]
      .flatMap((node) => (node.innerText || node.textContent || '').split('\n'))
      .map((text) => text.trim()).filter((text) => expected.test(text));
  }

  function instagramNotices(pattern) {
    return [...document.querySelectorAll('[role="alert"], [role="status"], [aria-live="polite"], [aria-live="assertive"]')]
      .flatMap((node) => (node.innerText || node.textContent || '').split('\n'))
      .map((text) => text.trim()).filter((text) => pattern.test(text));
  }

  function controlLabels(node) {
    const icon = node.querySelector?.(node.matches?.('svg') ? 'title' : 'svg[aria-label], svg title');
    return [node.getAttribute('aria-label'), node.getAttribute('title'), icon?.getAttribute('aria-label'),
      icon?.matches?.('title') ? icon.textContent : null, node.innerText]
      .filter(Boolean).map((label) => label.trim().replace(/\s+/g, ' '));
  }

  function instagramControl(clickPath) {
    const icon = clickPath.find((node) => node?.matches?.('svg[aria-label], svg:has(title)'));
    if (!icon) return null;
    return icon.closest('button, [role="button"], [tabindex="0"]') || icon;
  }

  function watchInstagramShare(control) {
    const labels = controlLabels(control);
    const hint = globalThis.memorControlHints?.label(control);
    if (hint) labels.push(hint);
    const dialog = control.closest('[role="dialog"], [aria-modal="true"]');
    if (labels.some((label) => /^share(?: this)?(?: post| reel)?$/i.test(label) || (!dialog && /^send to$/i.test(label))) &&
        recentInstagramClick && (!dialog || recentInstagramClick.code)) {
      shareIntent = { ...recentInstagramClick, expires: Date.now() + 60_000 };
      return;
    }
    if (!labels.some((label) => /^send(?: to .+)?$/i.test(label)) || !shareIntent?.code ||
        Date.now() > shareIntent.expires || !dialog) return;
    const intent = shareIntent;
    const pattern = /^(?:message sent|sent successfully|post shared|reel shared|sent)$/i;
    const prior = new Set(instagramNotices(pattern));
    const deadline = Date.now() + 6000;
    function confirmShare() {
      if (!runtime.id || shareIntent !== intent || (intent.who && account() && account() !== intent.who)) return;
      const sentButton = control.isConnected && controlLabels(control).some((label) => /^sent(?: to .+)?$/i.test(label));
      if (sentButton || instagramNotices(pattern).some((notice) => !prior.has(notice))) {
        shareIntent = null;
        queueLive(record(intent.who, 'live', null, intent.code, `${location.origin}/p/${intent.code}/`,
          instagramCaption(intent.article, intent.code),
          { type: 'share', capturedFrom: 'live', confirmation: 'site_notice' }), 'share');
      } else if (Date.now() < deadline) setTimeout(confirmShare, 150);
    }
    setTimeout(confirmShare, 100);
  }

  function controlState(node, spec) {
    const labels = controlLabels(node);
    const hint = globalThis.memorControlHints?.label(node);
    if (hint && !labels.some((label) => spec.on.test(label) || spec.off.test(label))) labels.push(hint);
    const on = labels.some((label) => spec.on.test(label));
    const off = labels.some((label) => spec.off.test(label));
    const knownHook = [node.getAttribute('data-testid'), node.getAttribute('data-test-id'),
      node.closest('[data-testid="tm-box-wl-button"]')?.getAttribute('data-testid')]
      .some((hook) => hook && spec.hook.test(hook));
    if (!on && !off && !knownHook) return null;
    const pressed = node.getAttribute('aria-pressed') || node.getAttribute('aria-checked');
    if (pressed === 'true' || pressed === 'false') return pressed === 'true';
    return on === off ? null : on;
  }

  document.addEventListener('click', (event) => {
    if (!event.isTrusted || !runtime.id) return;
    const clickPath = event.composedPath();
    const hovered = globalThis.memorControlHints?.remember(event);
    const control = clickPath.find((node) => node?.matches?.(clickable)) ||
      (platform === 'instagram' && instagramControl(clickPath)) || hovered;
    if (platform === 'instagram' && (control || clickPath.some((node) => node?.matches?.('article, main, [role="main"], [role="dialog"]')))) {
      const article = clickPath.find((node) => node?.matches?.('article')) ||
        control?.closest('[role="article"], [role="dialog"], main section');
      const permalink = article?.querySelector('time')?.closest('a[href]');
      const post = permalink && siteLink(permalink);
      const candidates = new Set([...(article?.querySelectorAll?.('a[href]') || [])]
        .map((anchor) => siteLink(anchor)).filter(Boolean).map((url) => instagramPost.exec(path(url))?.[1]).filter(Boolean));
      const code = instagramPost.exec(path(post || location))?.[1] || (candidates.size === 1 ? [...candidates][0] : null);
      const prior = !code && recentInstagramClick?.path === location.pathname &&
        Date.now() - recentInstagramClick.at < 60_000 &&
        control?.closest('[role="menu"], [role="dialog"], [aria-modal="true"]') ? recentInstagramClick : null;
      recentInstagramClick = {
        at: Date.now(), who: account(), code: code || prior?.code, article: (code && article) || prior?.article || article,
        path: location.pathname,
      };
      if (recentInstagramClick.code) {
        instagramClicks.set(recentInstagramClick.code, recentInstagramClick);
        if (instagramClicks.size > 30) instagramClicks.delete(instagramClicks.keys().next().value);
      }
    }
    if (!control) return;
    if (platform === 'instagram') watchInstagramShare(control);
    liveStats.clicks += 1;
    const viewPath = path(location);
    const spec = liveControls[platform].find((candidate) => controlState(control, candidate) !== null);
    if (!spec || (spec.add !== 'follow' && control.closest('nav, header, aside'))) return;
    liveStats.recognized += 1;
    const who = account();
    if (!who && platform !== 'instagram') { liveStats.latest = 'Sign-in could not be verified for the clicked control.'; return; }
    const root = control.closest(spec.add === 'follow'
      ? '[data-test-id="profile-header"], [data-test-id="user-profile-header"], header'
      : 'article, .ipc-metadata-list-summary-item, [data-test-id="pin"], [data-test-id="pin-closeup"]') ||
      (platform === 'instagram' && recentInstagramClick?.article) || control;
    const nestedList = control.closest('li, [role="listitem"]');
    if (platform === 'instagram' && nestedList && root !== control && root.contains(nestedList)) return;
    const { route, add, remove } = spec;
    const targets = [...(root.querySelectorAll?.('a[href]') || [])].map(siteLink).filter(Boolean);
    const identities = new Map(targets.flatMap((url) => {
      const match = route.exec(path(url));
      return match ? [[match[1], url]] : [];
    }));
    const current = route.exec(viewPath);
    const recentPost = platform === 'instagram' && recentInstagramClick?.code;
    const match = current && (spec.add === 'follow' || !identities.size || identities.has(current[1]))
      ? [current[1], location] : identities.size === 1 ? identities.entries().next().value : null;
    const resolved = match || (recentPost && [recentInstagramClick.code, new URL(`/p/${recentInstagramClick.code}/`, location.origin)]);
    if (!resolved || (spec.add === 'follow' && (!current || reserved.has(resolved[0]) || resolved[0].toLowerCase() === who.toLowerCase()))) {
      liveStats.latest = 'The clicked control had no unambiguous post, title, or profile.';
      return;
    }
    const [id, target] = resolved;
    const wasActive = controlState(control, spec);
    const noticePattern = spec.add === 'bookmark' ? (wasActive ? /^(?:post )?unsaved|^removed from (?:saved|collection)/i : /^(?:post )?saved(?: to .+)?$/i)
      : spec.add === 'repost' ? (wasActive ? /^(?:repost removed|removed (?:your )?repost|you removed your repost)[.!]?$/i :
        /^(?:reposted(?: to your profile)?|(?:you )?reposted (?:this (?:post|reel)))[.!]?$/i) : null;
    const readNotices = platform === 'pinterest' && spec.add === 'bookmark' ? () => pinterestConfirmation(!wasActive) :
      platform === 'instagram' && noticePattern ? () => instagramNotices(noticePattern) : null;
    const beforeNotice = readNotices && new Set(readNotices());
    const key = `${spec.add}:${id}`;
    const attempt = {};
    pendingActions.set(key, attempt);
    const deadline = Date.now() + 5500;
    let changedAt = 0;
    liveStats.latest = 'Waiting for the clicked control to change state.';
    function confirm() {
      if (pendingActions.get(key) !== attempt) return;
      const signedIn = account()?.toLowerCase();
      if (!runtime.id || viewPath !== path(location) || (who && signedIn !== who.toLowerCase())) {
        pendingActions.delete(key);
        return;
      }
      const replacement = control.isConnected ? [control] : [...root.querySelectorAll(platform === 'instagram'
        ? `${clickable}, svg[aria-label]:not(button *, [role="button"] *)` : clickable)]
        .filter((node) => controlState(node, spec) !== null);
      const state = replacement.length === 1 ? controlState(replacement[0], spec) : null;
      if (state !== null && state !== wasActive) {
        changedAt ||= Date.now();
      } else {
        changedAt = 0;
      }
      const newNotice = beforeNotice && pendingActions.size === 1 &&
        readNotices().some((text) => !beforeNotice.has(text));
      if (newNotice || (changedAt && Date.now() - changedAt >= 125)) {
        pendingActions.delete(key);
        const type = wasActive ? remove : add;
        const text = platform === 'instagram' ? instagramCaption(root, id) : root.querySelector('h1')?.innerText || document.title;
        const entry = record(who, 'live', null, id, target.origin + path(target) + '/',
          text, { type, capturedFrom: 'live' });
        if (spec.add === 'follow') {
          entry.targetUsername = id;
          entry.targetUrl = `${target.origin}/${id}/`;
        }
        queueLive(entry, spec.add);
      } else if (Date.now() < deadline) {
        setTimeout(confirm, 150);
      } else {
        pendingActions.delete(key);
        liveStats.latest = 'The clicked control did not show a confirmed change.';
      }
    }
    setTimeout(confirm, 100);
  }, true);

  function readRows(root, view, who, group) {
    const isRatings = platform === 'imdb' && view === 'ratings';
    const content = isRatings && root?.querySelector('[data-testid="list-page-mc-list-content"], [data-testid="ratings-list"]') || root;
    const links = [...(content?.querySelectorAll('a[href]') || [])];
    const events = new Map();
    const children = new Map();
    const own = who.toLowerCase();
    let unreadable = 0;
    const unreadableRatings = new Set();
    let tiles = 0;
    for (const anchor of links) {
      const url = siteLink(anchor);
      if (!url) continue;
      const pathname = path(url);
      const parts = pathname.split('/').slice(1);
      let text = anchor.innerText?.trim() || anchor.querySelector('img[alt]')?.alt;
      const child = (platform === 'instagram' && ['saved', 'saved-all'].includes(view) && parts[0]?.toLowerCase() === own &&
        parts[1] === 'saved' && (parts[2] === 'all-posts' || parts.slice(2).some((part) => /^\d+$/.test(part)))) ||
        (platform === 'pinterest' && parts[0]?.toLowerCase() === own && !parts[1]?.startsWith('_') &&
          ((view === 'boards' && parts.length === 2) || (group && parts.length === 3 && url.pathname.startsWith(new URL(group.url).pathname)))) ||
        (platform === 'imdb' && view === 'lists' && /^\/list\/ls\d+$/.test(pathname));
      if (child) {
        const canonical = url.origin + pathname + '/';
        const label = text || parts.at(-1);
        children.set(canonical, { url: canonical, label });
        const event = record(who, view, group, pathname, canonical, label, { type: 'collection' });
        events.set(event.id, event);
        continue;
      }
      const rules = view === 'following' ? [profile, 'follow'] : group
        ? (platform === 'imdb' ? [/^\/(?:title|name|video)\/((?:tt|nm|vi)\d+)$/, 'bookmark'] :
          (platform === 'instagram' ? slot.instagram.saved : slot.pinterest.boards))
        : slot[platform]?.[view];
      const match = rules?.[0].exec(pathname);
      if (!match || (view === 'following' && (match[1].toLowerCase() === own || reserved.has(match[1])))) continue;
      const type = rules[1];
      const imdbCard = platform === 'imdb' &&
        anchor.closest('.ipc-metadata-list-summary-item, .lister-item, [data-testid="list-item"], article');
      if (type === 'rating' && !imdbCard) continue;
      const item = imdbCard || anchor.closest(cards) || anchor;
      let mediaTitle;
      if (platform === 'imdb' && /^tt\d+$/.test(match[1])) {
        const heading = item.querySelector('h3.ipc-title__text, [data-testid="title-list-item-title"], .lister-item-header a, h3');
        const titleLink = heading && (heading.closest?.('a[href]') || heading.querySelector?.('a[href]'));
        const titleUrl = titleLink && siteLink(titleLink);
        if (titleUrl && path(titleUrl) !== pathname) continue;
        const name = heading?.textContent?.trim() || heading?.innerText?.trim() || text;
        const normalized = name?.replace(/^\d+[.)]\s+/, '').replace(/\s+poster$/i, '').trim();
        if (normalized && !/^tt\d+$|^https?:|^(?:poster|image|watch trailer|watchlist)$/i.test(normalized)) {
          mediaTitle = normalized;
        }
        text = mediaTitle;
      }
      const ratingNode = item.querySelector('[data-testid="ratingGroup--user-rating"] .ipc-rating-star--rating') ||
        item.querySelector('[data-testid="user-rating"], [data-testid="ratingGroup--user-rating"], .ipl-rating-star--other-user, [aria-label*="Your rating" i], [data-testid*="user-rating" i][aria-label]');
      const rating = Number(/\b(10|[1-9])\b/.exec(ratingNode?.innerText || ratingNode?.getAttribute?.('aria-label') || '')?.[1]);
      if (type === 'rating' && !rating) { unreadableRatings.add(match[1]); continue; }
      const body = type === 'comment' || type === 'review'
        ? item.querySelector('[data-testid="review-content"], .ipc-html-content-inner-div, [data-testid="comment-text"], .text')?.innerText : null;
      if ((type === 'comment' || type === 'review') && !body) { unreadable += 1; continue; }
      const id = type === 'comment' ? anchor.getAttribute('data-comment-id') || item.getAttribute('data-comment-id') || `${match[1]}:${body.trim()}` : match[1];
      if (platform === 'instagram' && ['like', 'bookmark', 'repost'].includes(type)) text = instagramCaption(item, id);
      const position = platform === 'imdb' && group
        ? Number(/^(\d+)\./.exec(item.querySelector('h3, .lister-item-index')?.innerText?.trim() || '')?.[1]) : null;
      const event = record(who, view, group, id, url.origin + pathname + '/', body?.trim() || (rating ? `${text || match[1]} · ${rating}/10` : text),
        { type, ...(rating ? { rating } : {}), ...(mediaTitle ? { mediaTitle } : {}), ...(position ? { position } : {}) });
      const previous = events.get(event.id);
      if (!previous || (mediaTitle && (!previous.postText || previous.postText.startsWith(match[1] + ' · ')))) events.set(event.id, event);
    }
    if (platform === 'instagram' && view === 'likes' && path(location) === '/your_activity/interactions/likes') {
      for (const image of root?.querySelectorAll(instagramTile) || []) {
        if (!image.closest(instagramTileControl) || image.closest('aside, nav, header, [role="dialog"]')) continue;
        tiles += 1;
        const enclosingLink = image.closest('a[href]');
        const linked = enclosingLink && siteLink(enclosingLink);
        const code = (linked && instagramPost.exec(path(linked))?.[1]) || instagramTileCode(image);
        if (!code) { unreadable += 1; continue; }
        const event = record(who, view, null, code, `${location.origin}/p/${code}/`, instagramCaption(image.closest('article'), code),
          { type: 'like', permalinkSource: linked ? 'post_link' : 'activity_thumbnail' });
        if (!events.has(event.id)) events.set(event.id, event);
      }
    }
    if (platform === 'instagram' && view === 'saved-all' && savedSignalsPath === location.pathname) {
      for (const { code, caption, collectionIds } of savedSignals.values()) {
        const ids = Array.isArray(collectionIds)
          ? collectionIds.filter((id) => typeof id === 'string' && /^\d{1,24}$/.test(id)).slice(0, 100) : [];
        const event = record(who, view, null, code, `${location.origin}/p/${code}/`,
          typeof caption === 'string' ? caption.slice(0, 2200) : null, { type: 'bookmark', collectionIds: ids });
        events.set(event.id, event);
      }
    }
    for (const event of events.values()) unreadableRatings.delete(event.postId);
    return { events: [...events.values()], children: [...children.values()], unreadable: unreadable + unreadableRatings.size, tiles };
  }

  function instagramAction(message, reply) {
    const accountHandle = account();
    const response = (outcome, detail) => ({ accountHandle, outcome, detail });
    const target = siteLink({ href: message.targetUrl });
    if (!accountHandle || accountHandle.toLowerCase() !== message.expectedAccount?.toLowerCase()) {
      reply(response('unavailable', 'The signed-in account could not be verified.'));
      return false;
    }
    if (document.querySelector('iframe[src*="captcha" i]') || /\/(?:challenge|checkpoint)\//.test(location.pathname)) {
      reply({ accountHandle, safetyIssue: 'verification_required', detail: 'Instagram needs account verification.' });
      return false;
    }
    if (!target || path(target) !== path(location) || !['like', 'follow'].includes(message.actionType)) {
      reply(response('unavailable', 'Instagram did not open the requested target.'));
      return false;
    }
    function controls() {
      const root = document.querySelector(message.actionType === 'follow' ? 'main header' : 'main article');
      if (!root) return [];
      if (message.actionType === 'follow' && ![...root.querySelectorAll('h1, h2')]
        .some((node) => node.innerText?.trim().toLowerCase() === path(target).slice(1).toLowerCase())) return [];
      if (message.actionType === 'like' && ![...root.querySelectorAll('a[href]')]
        .some((node) => {
          const link = siteLink(node);
          return link && path(link) === path(target);
        })) return [];
      return message.actionType === 'follow'
        ? [...root.querySelectorAll('button, [role="button"]')].flatMap((node) => {
          const label = node.innerText?.trim();
          return /^(Follow|Following|Requested)$/.test(label || '') ? [{ node, active: label !== 'Follow' }] : [];
        })
        : [...root.querySelectorAll('svg[aria-label="Like"], svg[aria-label="Unlike"]')].flatMap((icon) => {
          const node = icon.closest('button, [role="button"]');
          return node && !icon.closest('ul, [role="list"]') ? [{ node, active: icon.getAttribute('aria-label') === 'Unlike' }] : [];
        });
    }
    const initial = controls().filter(({ node }) => node.getClientRects().length > 0);
    if (initial.length !== 1) {
      reply(response('unavailable', 'Instagram did not expose one unambiguous control.'));
      return false;
    }
    if (initial[0].active || message.verifyOnly) {
      reply(response(initial[0].active ? 'already_applied' : 'ready'));
      return false;
    }
    initial[0].node.click();
    const deadline = Date.now() + 3200;
    function verify() {
      if (account()?.toLowerCase() === accountHandle.toLowerCase() && path(target) === path(location) &&
          controls().some(({ active }) => active)) {
        reply(response('completed'));
      } else if (Date.now() >= deadline) {
        reply(response('retry', 'Instagram did not confirm the change.'));
      } else {
        setTimeout(verify, 120);
      }
    }
    verify();
    return true;
  }

  let managedHistory = false;
  if (platform === 'imdb' && typeof MutationObserver === 'function') {
    const queuedRatings = new Set();
    let timer;
    async function queueCurrentRatings() {
      timer = null;
      if (!runtime.id || managedHistory || !/\/ratings\/?$/.test(location.pathname)) return;
      const author = imdbProfileId(location.pathname);
      const who = await currentAccount();
      if (!author || who !== author || imdbProfileId(location.pathname) !== author || managedHistory) return;
      const main = document.querySelector('main, [role="main"], #content');
      const events = readRows(main, 'ratings', who).events.filter((event) => !queuedRatings.has(event.id));
      if (!events.length) return;
      for (const event of events) queuedRatings.add(event.id);
      const reply = await runtime.sendMessage({ type: 'XAL_RECORD_BATCH', events }).catch(() => null);
      if (reply?.queued === events.length) {
        liveStats.queued += events.length;
        liveStats.latest = 'The browser queued ratings from your open history page.';
      } else {
        for (const event of events) queuedRatings.delete(event.id);
        liveStats.latest = 'The ratings reader found entries, but the queue did not acknowledge the batch.';
      }
    }
    function scheduleRatings() {
      if (!timer && !managedHistory && /\/ratings\/?$/.test(location.pathname)) {
        timer = setTimeout(() => void queueCurrentRatings().catch(() => {}), 750);
      }
    }
    new MutationObserver(scheduleRatings).observe(document.documentElement, { childList: true, subtree: true });
    scheduleRatings();
    if (/^\/title\/tt\d+\/?$/.test(location.pathname)) void currentAccount();
  }

  runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== runtime.id) return false;
    if (message.type === 'XAL_PERSONAL_HISTORY_DIAGNOSTICS') {
      reply({ platform, ...liveStats });
      return false;
    }
    if (message.type === 'XAL_AUTO_HISTORY_FINISH') {
      managedHistory = false;
      reply({ ok: true });
      return false;
    }
    if (message.type === 'XAL_AUTO_HISTORY_ACCOUNT' || message.type === 'XAL_REBUILD_READ_ACCOUNT') {
      void currentAccount().then((who) => {
        const interests = platform === 'imdb' && who && [...document.querySelectorAll('#imdbHeader a[href]')]
          .find((node) => /^your interests$/i.test(node.innerText?.trim() || ''));
        reply({ account: who, handle: who, interestsUrl: interests ? siteLink(interests)?.href : null });
      }).catch(() => reply({ account: null }));
      return true;
    }
    if (message.type === 'XAL_REBUILD_INSPECT_AND_APPLY' && platform === 'instagram' && message.platform === platform) {
      return instagramAction(message, reply);
    }
    if (message.type !== 'XAL_AUTO_HISTORY_PAGE' || message.platform !== platform) return false;
    managedHistory = true;
    if (/\/(?:checkpoint|challenge|signin|login)(?:\/|$)/i.test(location.pathname) ||
        document.querySelector('iframe[src*="captcha" i]')) {
      reply({ error: 'The site needs sign-in or verification.' });
      return false;
    }
    const who = account(true);
    if (!who || who.toLowerCase() !== message.account?.toLowerCase()) {
      if (!who && ['imdb', 'instagram'].includes(platform)) void currentAccount();
      reply(who ? { loading: true, accountMismatch: true } : { loading: true });
      return false;
    }
    const dialog = message.view === 'following' && document.querySelector('[role="dialog"]');
    let root = dialog || document.querySelector('main, [role="main"]') ||
      (platform === 'pinterest' && document.querySelector('[data-test-id="profile-page"], [data-test-id="board-page"], [data-test-id="user-following"]')) ||
      (platform === 'imdb' && document.querySelector('#content'));
    if (platform === 'pinterest' && message.view === 'boards' && path(location).toLowerCase() === `/${who.toLowerCase()}`) {
      const savedPath = `/${who.toLowerCase()}/_saved`;
      const link = [...(root?.querySelectorAll('a[href]') || [])].find((anchor) => {
        const url = siteLink(anchor);
        return url && path(url).toLowerCase() === savedPath && /^saved$/i.test(anchor.textContent?.trim());
      });
      if (link && !link.dataset.memorSavedOpened) {
        link.dataset.memorSavedOpened = 'true';
        link.click();
        reply({ loading: true, accountVerified: true });
        return false;
      }
      if (!root?.querySelector('[data-test-id="board-card"], [data-test-id="board-grid"], [aria-selected="true"][aria-label="Saved" i]')) {
        reply({ loading: true, accountVerified: true });
        return false;
      }
    }
    if (platform === 'instagram' && message.view === 'following' && !dialog) {
      const expected = path(new URL(instagramHistoryUrl('following', who))).toLowerCase();
      const link = [...(root?.querySelectorAll('header a[href]') || [])].find((anchor) => {
        const url = siteLink(anchor);
        return url && path(url).toLowerCase() === expected;
      });
      if (link && !link.dataset.memorFollowingOpened) {
        link.dataset.memorFollowingOpened = 'true';
        link.click();
      }
      reply({ loading: true, accountVerified: true });
      return false;
    }
    if (platform === 'imdb' && message.view === 'interests' && /^\/user\//.test(location.pathname)) {
      const heading = [...(root?.querySelectorAll('h1, h2, h3') || [])]
        .find((node) => /^(?:your|followed) interests$/i.test(node.innerText?.trim()));
      root = heading?.closest('section');
    }
    const activityImages = platform === 'instagram' && message.view === 'likes';
    const viewport = globalThis.memorHistoryViewport?.(dialog ? '[role="dialog"] a[href]' :
      activityImages ? `main ${instagramTile}, [role="main"] ${instagramTile}, main a[href*="/p/"], main a[href*="/reel/"]` :
        'main a[href], [role="main"] a[href], [data-test-id="profile-page"] a[href], [data-test-id="board-page"] a[href], [data-test-id="user-following"] a[href], #content a[href]',
    (node) => node.getAttribute('href') || (activityImages && instagramTileCode(node)));
    const savedPayload = message.view === 'saved-all' && savedSignalsPath === location.pathname;
    if ((!root && !savedPayload) || !viewport) { reply({ loading: true, accountVerified: true }); return false; }
    const localLoading = [...(root?.querySelectorAll('[role="progressbar"], [aria-busy="true"]') || [])].some((node) =>
      node.getClientRects().length > 0 && !node.closest('[aria-hidden="true"], nav, header, aside'));
    const busy = !(savedPayload && savedFeedComplete) &&
      (viewport.busy || (localLoading && (!activityImages || viewport.bottom || !viewport.rows)));
    let pager = globalThis.memorHistoryNavigation?.(root, { atBottom: viewport.bottom });
    if (!pager && platform === 'imdb') {
      // Older IMDb lists have a class-only Next link. Use this after semantic discovery.
      const link = root?.querySelector('a.lister-page-next[href], a[data-testid="pagination-next"][href]');
      const url = link && siteLink(link);
      if (url && path(url) === path(location) && url.search !== location.search &&
          link.getAttribute('aria-disabled') !== 'true') pager = { node: link, url: url.href };
    }
    const next = pager?.url || null;
    if (message.advance || message.scroll) {
      let moved = false;
      if (!busy && viewport.signature === message.signature) {
        if (message.advance && pager && !next) { pager.node.click(); moved = true; }
        else if (message.advance) { reply({ moved: false }); return false; }
        else moved = viewport.scroll();
      }
      reply({ moved });
      return false;
    }
    const rows = readRows(root, message.view, who, message.group);
    const range = platform === 'imdb' && message.view === 'ratings' &&
      /\b([\d,]+)\s*[-–]\s*([\d,]+)\s+of\s+[\d,]+\b/i.exec(root?.innerText || '');
    const expectedCount = range && (Number(range[2].replace(/,/g, '')) - Number(range[1].replace(/,/g, '')) + 1);
    const pageIndex = platform === 'imdb'
      ? Number(new URL(location.href).searchParams.get('page') ||
        root?.querySelector('[aria-current="page"]')?.textContent?.trim() ||
        /\bprevious\s+(\d+)\s+of\s+\d+\s+next\b/i.exec(root?.innerText || '')?.[1]) : null;
    const end = (savedPayload && savedFeedComplete) ||
      (!rows.events.length && Boolean(root?.querySelector('[data-testid="empty-state"], [data-test-id="empty-state"]')));
    reply({ ...rows, next, end, busy, bottom: viewport.bottom && !pager,
      expectedCount: expectedCount > 0 && expectedCount <= 250 ? expectedCount : null,
      pageIndex: pageIndex > 0 ? pageIndex : null,
      canAdvance: Boolean(pager && !next), append: pager?.append === true, anchors: viewport.anchors, signature: viewport.signature,
      pageKey: rows.events.length ? rows.events[0].id + '|' + rows.events.at(-1).id : null });
    return false;
  });
})();
