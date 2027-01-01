(() => {
  if (globalThis.memorRedditObserver === chrome.runtime.id && chrome.runtime.id) return;
  globalThis.memorRedditObserver = chrome.runtime.id;
  const { emit, itemEvent, waitFor } = globalThis.memorSocialCapture;
  const COMMENTS = 'shreddit-profile-comment, shreddit-comment, .thing.comment[data-fullname]';
  const ENTITY = `shreddit-post, ${COMMENTS}, .thing.link[data-fullname]`;
  const HISTORY_ROWS = `shreddit-feed :is(${ENTITY}), main :is(${ENTITY}), #siteTable :is(${ENTITY})`;
  const USER = /^[a-z0-9_-]{1,32}$/i;
  const ID = /^t[13]_[a-z0-9]+$/i;
  let menuTarget;
  let commentTimer;
  let sessionAccount = null;
  let checkingAccount = false;
  const votesSelector = '[vote-state], [data-vote-state]';

  function account() {
    for (const selector of [
      'shreddit-app[logged-in-username]', 'shreddit-app[username]', 'shreddit-async-loader[bundlename="user_drawer"]',
      '#header .user a[href*="/user/"]', '#expand-user-drawer-button a[href*="/user/"]',
      'shreddit-user-drawer [slot="profile-link"]', '#user-drawer a[href^="/user/"]',
      'shreddit-user-drawer a[href^="/user/"]', '#expand-user-drawer-button img[alt^="u/"]',
    ]) {
      const node = document.querySelector(selector);
      const value = node?.getAttribute('logged-in-username') || node?.getAttribute('username') ||
        node?.getAttribute('user-name') || node?.getAttribute('data-username') ||
        /^(?:\/user\/|\/u\/|u\/)([^/?#]+)/i.exec(node?.getAttribute('href') || node?.getAttribute('alt') || '')?.[1];
      if (USER.test(value || '')) return value;
    }
    return sessionAccount;
  }

  // Read only this browser session’s identity when the account menu is lazy-loaded.
  function checkAccount() {
    if (account() || checkingAccount || typeof fetch !== 'function') return;
    checkingAccount = true;
    fetch('/api/me.json', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(5000) })
      .then((response) => response.ok ? response.json() : null)
      .then((data) => {
        const current = data?.data?.name;
        if (USER.test(current || '')) sessionAccount = current;
      }).catch(() => {}).finally(() => { checkingAccount = false; });
  }
  checkAccount();

  function ownRoute() {
    const match = /^\/(?:user|u)\/([^/?#]+)(?:\/(saved|upvoted|downvoted|comments))?\/?$/i.exec(location.pathname);
    const who = account();
    if (!match || !who || !['me', who.toLowerCase()].includes(match[1].toLowerCase())) return null;
    return { account: who, view: match[2]?.toLowerCase() || 'overview' };
  }

  function itemId(node) {
    const kind = node?.matches?.(COMMENTS) ? 't1' : 't3';
    for (const name of ['thingid', 'data-fullname', kind === 't1' ? 'comment-id' : 'post-id', 'id']) {
      const value = node?.getAttribute(name)?.toLowerCase();
      if (ID.test(value || '') && value.startsWith(kind)) return value;
      if (/^[a-z0-9]+$/i.test(value || '') && name === (kind === 't1' ? 'comment-id' : 'post-id')) return `${kind}_${value}`;
    }
    return null;
  }

  function redditAuthor(value) {
    const username = value?.trim().replace(/^(?:https?:\/\/(?:www\.|old\.|new\.)?reddit\.com)?\/?(?:user|u)\//i, '')
      .replace(/^@/, '').replace(/\/$/, '');
    return USER.test(username || '') ? username : null;
  }

  function discussionUrl(path) {
    if (!path) return null;
    try {
      const url = new URL(path, location.origin);
      if (!['www.reddit.com', 'old.reddit.com', 'reddit.com', 'new.reddit.com'].includes(url.hostname)) return null;
      const match = /^\/(?:[^/]+\/[^/]+\/)?comments\/([a-z0-9]+)(?:\/[^/]+\/([a-z0-9]+))?(?:\/|$)/i.exec(url.pathname);
      return match ? { post: match[1].toLowerCase(), comment: match[2]?.toLowerCase(), path: url.pathname } : null;
    } catch {
      return null;
    }
  }

  function itemOf(node) {
    const id = itemId(node);
    if (!id) return null;
    const comment = id.startsWith('t1_');
    const shortId = id.slice(3);
    const paths = ['permalink', 'data-permalink', 'comment-permalink', 'post-permalink', 'data-url']
      .map((name) => node.getAttribute(name));
    for (const link of node.querySelectorAll?.('a[href*="/comments/"]') || []) {
      if (link.closest(ENTITY) === node) paths.push(link.getAttribute('href'));
    }
    const discussions = paths.map(discussionUrl).filter(Boolean);
    const match = discussions.find((path) => comment ? path.comment === shortId : path.post === shortId && !path.comment);
    const parentId = node.getAttribute('post-id') || node.getAttribute('link-id') ||
      node.getAttribute('data-link-id') || node.getAttribute('post-fullname');
    const postId = (/^(?:t3_)?([a-z0-9]+)$/i.exec(parentId || '')?.[1]) ||
      discussions[0]?.post || discussionUrl(location.pathname)?.post;
    if (comment && !match && !postId) return null;
    const url = 'https://www.reddit.com' + (match?.path ||
      (comment ? `/comments/${postId}/_/${shortId}/` : `/comments/${shortId}/`));
    const text = (comment ? node.querySelector('[slot="comment"], [slot="comment-content"], [id$="-content"], .usertext-body')?.textContent
      : node.getAttribute('post-title') || node.querySelector('[slot="title"], a.title, [data-testid="post-title"]')?.textContent)?.trim();
    const author = node.querySelector('a.author, [slot="authorName"], a[data-testid="comment_author_link"]');
    return {
      id, url, text, kind: comment ? 'comment' : 'post',
      author: redditAuthor(node.getAttribute('author') || node.getAttribute('data-author') ||
        author?.getAttribute('href') || author?.textContent),
      date: comment ? node.getAttribute('created') || node.querySelector('time[datetime]')?.getAttribute('datetime') : null,
    };
  }

  function entity(id) {
    return [...document.querySelectorAll(ENTITY)].find((node) => itemId(node) === id);
  }

  function voteOf(row) {
    if (!row) return null;
    const own = [...(row.querySelectorAll?.(votesSelector) || [])].find((node) => node.closest(ENTITY) === row);
    const state = (row.getAttribute('vote-state') || row.getAttribute('data-vote-state') ||
      own?.getAttribute('vote-state') || own?.getAttribute('data-vote-state'))?.toLowerCase();
    if (['up', 'upvote', 'upvoted', '1'].includes(state)) return 1;
    if (['down', 'downvote', 'downvoted', '-1'].includes(state)) return -1;
    if (['none', 'neutral', 'unvoted', '0'].includes(state)) return 0;
    const scope = row.shadowRoot || row;
    const up = scope.querySelector('[vote-type="up"], button[aria-label="Upvote" i], .arrow.up, .arrow.upmod');
    const down = scope.querySelector('[vote-type="down"], button[aria-label="Downvote" i], .arrow.down, .arrow.downmod');
    const active = (node, css) => node?.classList.contains(css) || node?.getAttribute('aria-pressed') === 'true' ||
      node?.shadowRoot?.querySelector('[aria-pressed="true"]') || node?.querySelector('[aria-pressed="true"]');
    if (active(up, 'upmod')) return 1;
    if (active(down, 'downmod')) return -1;
    return up && down && (up.getAttribute('aria-pressed') === 'false' ||
      down.getAttribute('aria-pressed') === 'false' || up.classList.contains('arrow')) ? 0 : null;
  }

  const pendingVotes = new Map();
  function captureVote(row, direction, item, who) {
    const previous = voteOf(row);
    if (previous === null) return;
    const expected = previous === direction ? 0 : direction;
    const key = item.id;
    const turn = {};
    pendingVotes.set(key, turn);
    waitFor(() => pendingVotes.get(key) !== turn || voteOf(entity(key) || (row.isConnected ? row : null)) === expected)
      .then((confirmed) => {
        if (pendingVotes.get(key) !== turn) return;
        pendingVotes.delete(key);
        if (!confirmed || account()?.toLowerCase() !== who.toLowerCase()) return;
        if (previous === 1) emit('unlike', who, { ...item, date: null });
        if (previous === -1) emit('undislike', who, { ...item, date: null });
        if (expected === 1) emit('like', who, { ...item, date: null });
        if (expected === -1) emit('dislike', who, { ...item, date: null });
      });
  }

  function saveState(row) {
    const overflow = row?.querySelector('shreddit-overflow-menu[saved], shreddit-post-overflow-menu[saved]');
    const marked = row?.getAttribute('saved') ?? overflow?.getAttribute('saved');
    if (marked === 'true' || marked === '') return true;
    if (marked === 'false') return false;
    const button = row?.querySelector('.save-button a, [data-testid="save-button"]');
    const label = button?.textContent?.trim().toLowerCase();
    return label === 'unsave' ? true : label === 'save' ? false : null;
  }

  function toasts() {
    return new Map([...document.querySelectorAll('shreddit-toast, faceplate-toast, [role="status"], [role="alert"]')]
      .map((node) => [node, (node.textContent || '') + ' ' + (node.shadowRoot?.textContent || '')]));
  }

  const pendingSaves = new Map();
  function captureSave(row, item, who, expected) {
    const before = toasts();
    const turn = {};
    pendingSaves.set(item.id, turn);
    waitFor(() => {
      if (pendingSaves.get(item.id) !== turn) return true;
      if (saveState(entity(item.id) || row) === expected) return true;
      if (pendingSaves.size !== 1) return false;
      const pattern = expected ? /(?:post|comment) saved|saved to your/i : /(?:post|comment) unsaved|removed from (?:your )?saved/i;
      return [...toasts()].some(([node, text]) => before.get(node) !== text && pattern.test(text));
    }).then((confirmed) => {
      if (pendingSaves.get(item.id) !== turn) return;
      pendingSaves.delete(item.id);
      if (confirmed && account()?.toLowerCase() === who.toLowerCase()) {
        emit(expected ? 'bookmark' : 'unbookmark', who, { ...item, date: null });
      }
    });
  }

  function watchCommentSubmit(path, who, knownForm) {
    const composer = knownForm || path.find((node) => node?.matches?.(
      'shreddit-composer, shreddit-comment-composer, shreddit-comment-composer-host, form.usertext, comment-composer'));
    if (!composer || !who) return;
    const field = composer.querySelector('textarea, [contenteditable="true"]') ||
      composer.shadowRoot?.querySelector('textarea, [contenteditable="true"]');
    const drafted = (field?.value || field?.textContent || '').trim();
    const postKey = /\/comments\/([^/]+)/i.exec(location.pathname)?.[1];
    if (!postKey) return;
    if (commentTimer?.postKey === postKey && commentTimer.drafted === drafted &&
        Date.now() - commentTimer.at < 350) return;
    const prior = new Set([...document.querySelectorAll(COMMENTS)].map(itemId));
    const turn = { postKey, drafted, at: Date.now() };
    commentTimer = turn;
    waitFor(() => {
      if (commentTimer !== turn || account()?.toLowerCase() !== who.toLowerCase() ||
          /\/comments\/([^/]+)/i.exec(location.pathname)?.[1] !== postKey) return { canceled: true };
      return [...document.querySelectorAll(COMMENTS)]
        .map(itemOf).find((item) => {
          if (!item || prior.has(item.id) || item.author?.toLowerCase() !== who.toLowerCase() || !item.text) return false;
          const created = Date.parse(item.date || '');
          return (Number.isFinite(created) && created >= turn.at - 5000) || Boolean(drafted && drafted === item.text);
        });
    }, 8000).then((item) => {
      if (item && !item.canceled) emit('comment', who, item);
    });
  }

  document.addEventListener('click', (event) => {
    if (!chrome.runtime?.id) return;
    const path = event.composedPath();
    const who = account();
    if (!who) return;
    const row = path.find((node) => node?.matches?.(ENTITY));
    const item = itemOf(row);
    const control = path.find((node) => node?.matches?.('button, [role="button"], [role="menuitem"], a, [vote-type], [data-click-id="upvote"], [data-click-id="downvote"], .arrow')) ||
      globalThis.memorControlHints?.remember(event);
    if (!control) return;
    const label = (control.getAttribute('aria-label') || control.getAttribute('title') ||
      globalThis.memorControlHints?.label(control) || control.textContent || '').trim();
    const voteNode = path.find((node) => node?.hasAttribute?.('vote-type') || node?.hasAttribute?.('data-click-id'));
    const vote = voteNode?.getAttribute('vote-type') || voteNode?.getAttribute('data-click-id');
    const direction = ['up', 'upvote'].includes(vote) || /^upvote\b/i.test(label) || control.matches('.arrow.up, .arrow.upmod') ? 1
      : ['down', 'downvote'].includes(vote) || /^downvote\b/i.test(label) || control.matches('.arrow.down, .arrow.downmod') ? -1 : 0;
    if (item && direction) {
      captureVote(row, direction, item, who);
      return;
    }
    if (item && (/more|overflow|options|actions/i.test(label) || path.some((node) => node?.matches?.('shreddit-post-overflow-menu, shreddit-comment-overflow-menu')))) {
      menuTarget = { row, item, at: Date.now(), account: who };
    }
    const save = /^(?:save|save post|save comment|unsave|unsave post|unsave comment)$/i.exec(label);
    if (save) {
      const fallback = menuTarget?.account === who && Date.now() - menuTarget.at < 20000 ? menuTarget : null;
      const selected = item ? { item, row } : fallback;
      if (selected) captureSave(selected.row, selected.item, who, /^save/i.test(label));
      menuTarget = null;
    }
    if (/^(?:comment|reply|post comment|send)$/i.test(label)) watchCommentSubmit(path, who);
  }, true);
  document.addEventListener('submit', (event) => watchCommentSubmit(event.composedPath(), account()), true);

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (message?.type === 'XAL_AUTO_HISTORY_ACCOUNT') {
      reply({ account: account(), loading: checkingAccount });
      return false;
    }
    if (['XAL_REDDIT_SCAN', 'XAL_AUTO_HISTORY_PAGE'].includes(message?.type)) {
      if (message.url && location.href !== message.url) {
        reply({ loading: true });
        return false;
      }
      if (!account() && checkingAccount) {
        reply({ loading: true });
        return false;
      }
      const route = ownRoute();
      if (!route || route.view === 'overview') {
        reply({ error: 'Open Saved, Upvoted, Downvoted, or Comments on your signed-in Reddit profile.' });
        return false;
      }
      if ((message.account && route.account.toLowerCase() !== message.account.toLowerCase()) ||
          (message.view && route.view !== message.view)) {
        reply({ error: 'Waiting for the signed-in Reddit history page.', loading: true });
        return false;
      }
      const next = document.querySelector('#siteTable .next-button a, shreddit-feed a[rel="next"], a[rel="next"]')?.href || null;
      const scope = document.querySelector('shreddit-feed, #siteTable, [data-testid="profile-feed"]');
      const viewport = globalThis.memorHistoryViewport?.(HISTORY_ROWS, itemId);
      const empty = !next && Boolean(document.querySelector(
        'shreddit-feed [data-testid="empty-state"], shreddit-empty-state, #siteTable > #noresults, #siteTable > .noresults'));
      if (message.scroll) {
        const moved = !next && viewport?.signature === message.signature && !viewport.end && !viewport.busy && viewport.scroll();
        reply({ moved });
        return false;
      }
      const events = [];
      const eventType = { saved: 'bookmark', upvoted: 'like', downvoted: 'dislike', comments: 'comment' }[route.view];
      const seen = new Set();
      let unreadable = 0;
      for (const node of document.querySelectorAll(HISTORY_ROWS)) {
        if (node.closest('aside, [aria-label="Related posts"]')) continue;
        if (route.view === 'comments' && !node.matches(COMMENTS)) continue;
        if (node.parentElement?.closest(ENTITY) && !node.matches('shreddit-profile-comment')) continue;
        const item = itemOf(node);
        if (!item) { unreadable += 1; continue; }
        if (seen.has(item.id)) continue;
        if (route.view === 'comments' && item.author && item.author.toLowerCase() !== route.account.toLowerCase()) continue;
        if (route.view === 'comments' && !item.author && !node.matches('shreddit-profile-comment, #siteTable .thing.comment')) {
          unreadable += 1;
          continue;
        }
        if (route.view === 'comments' && !item.author) item.author = route.account;
        const e = itemEvent(eventType, route.account, route.view === 'comments' ? item : { ...item, date: null }, true);
        if (e) events.push(e);
        seen.add(item.id);
      }
      reply({ events, next, view: route.view, account: route.account,
        signature: viewport?.signature, busy: viewport?.busy, bottom: viewport?.bottom, anchors: viewport?.anchors,
        unreadable,
        end: Boolean(empty || viewport?.end || (!next && location.hostname === 'old.reddit.com' && scope && events.length)),
        loadedOnly: !next && location.hostname !== 'old.reddit.com' });
    }
    return false;
  });
})();
