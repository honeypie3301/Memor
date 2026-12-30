(() => {
  const runtimeId = typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime.id || 'mock' : 'none';
  if (window.__memorSightRuntimeId === runtimeId) {
    return;
  }
  window.__memorSightRuntimeId = runtimeId;

  function classifyControlState(signals) {
    const testId = (signals.dataTestId || '').toLowerCase();
    const ariaLabel = (signals.ariaLabel || '').toLowerCase();
    const text = (signals.textContent || '').toLowerCase().trim();
    const ariaPressed = signals.ariaPressed;

    // Like / Unlike
    if (testId === 'unlike') {
      return { category: 'like', active: true, signal: 'testid:unlike' };
    }
    if (testId === 'like') {
      if (ariaPressed === 'true' || /\bliked\b|\bunlike\b/.test(ariaLabel)) {
        return { category: 'like', active: true, signal: 'testid:like+aria' };
      }
      return { category: 'like', active: false, signal: 'testid:like' };
    }
    if (/\bunlike\b/.test(ariaLabel) || /\bliked\b/.test(ariaLabel)) {
      return { category: 'like', active: true, signal: 'aria:liked' };
    }
    if (/(?:^|\.\s*)like\b|\blike$/.test(ariaLabel)) {
      return { category: 'like', active: false, signal: 'aria:like' };
    }

    // Bookmark / Remove Bookmark
    if (testId === 'removebookmark') {
      return { category: 'bookmark', active: true, signal: 'testid:removeBookmark' };
    }
    if (testId === 'bookmark') {
      if (ariaPressed === 'true' || /\bremove bookmark\b|\bbookmarked\b/.test(ariaLabel)) {
        return { category: 'bookmark', active: true, signal: 'testid:bookmark+aria' };
      }
      return { category: 'bookmark', active: false, signal: 'testid:bookmark' };
    }
    if (/\bremove bookmark\b|\bbookmarked\b/.test(ariaLabel)) {
      return { category: 'bookmark', active: true, signal: 'aria:bookmarked' };
    }
    if (/(?:^|\.\s*)bookmark\b|\bbookmark$/.test(ariaLabel)) {
      return { category: 'bookmark', active: false, signal: 'aria:bookmark' };
    }

    // Follow / Unfollow
    if (testId.endsWith('-unfollow') || testId === 'unfollow') {
      return { category: 'follow', active: true, signal: 'testid:unfollow' };
    }
    if (testId.endsWith('-follow') || testId === 'follow') {
      if (ariaPressed === 'true' || /\bfollowing\b|\bunfollow\b/.test(ariaLabel) || text === 'following') {
        return { category: 'follow', active: true, signal: 'testid:follow+state' };
      }
      return { category: 'follow', active: false, signal: 'testid:follow' };
    }
    if (/^(following|unfollow)\b/.test(ariaLabel) || text === 'following' || text === 'unfollow') {
      return { category: 'follow', active: true, signal: 'label:following' };
    }
    if (/^follow\b/.test(ariaLabel) || text === 'follow' || text === 'follow back') {
      return { category: 'follow', active: false, signal: 'label:follow' };
    }

    return null;
  }

  function resolveTransitionEventType(beforeState, afterState) {
    if (!beforeState || !afterState) return null;
    if (beforeState.category !== afterState.category) return null;
    if (beforeState.active === afterState.active) return null;

    if (afterState.category === 'like') {
      return afterState.active ? 'like' : 'unlike';
    }
    if (afterState.category === 'bookmark') {
      return afterState.active ? 'bookmark' : 'unbookmark';
    }
    if (afterState.category === 'follow') {
      return afterState.active ? 'follow' : 'unfollow';
    }
    return null;
  }

  function parseStatusUrl(href) {
    if (!href || typeof href !== 'string') return { postId: null, postUrl: null, handle: null };
    const match =
      /https?:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/i.exec(href) ||
      /^\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/i.exec(href);
    if (!match) return { postId: null, postUrl: null, handle: null };
    const handle = match[1];
    const postId = match[2];
    return {
      postId,
      handle: handle.toLowerCase() === 'i' ? null : handle,
      postUrl: `https://x.com/${handle}/status/${postId}`,
    };
  }

  function detectBrowserName(userAgent) {
    const ua = (userAgent || '').toLowerCase();
    if (ua.includes('opr/') || ua.includes('opera')) {
      if (ua.includes('gx') || ua.includes('opera gx')) return 'opera_gx';
      return 'opera';
    }
    if (ua.includes('edg/')) return 'edge';
    if (ua.includes('firefox/')) return 'firefox';
    if (ua.includes('chrome/')) return 'chrome';
    return 'chromium';
  }

  const EXACT_TESTID_SELECTOR =
    '[data-testid="like"], [data-testid="unlike"], [data-testid="bookmark"], [data-testid="removeBookmark"], [data-testid$="-follow"], [data-testid$="-unfollow"], [data-testid="follow"], [data-testid="unfollow"]';

  const CATEGORY_SELECTORS = {
    like: '[data-testid="unlike"], [data-testid="like"]',
    bookmark: '[data-testid="removeBookmark"], [data-testid="bookmark"]',
    follow: '[data-testid$="-unfollow"], [data-testid$="-follow"], [data-testid="unfollow"], [data-testid="follow"]',
  };

  const pendingTransitions = new WeakMap();
  const scannedLikedPostIds = new Set();
  const diagnostics = {
    tweetContainersSeen: 0,
    actionButtonsClassified: 0,
    unclassifiedButtonClicks: 0,
    confirmedTransitions: 0,
    lastSignalAt: null,
  };

  function sendMessageWithRetry(msg, retry = true) {
    if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') {
      return Promise.resolve(null);
    }
    return chrome.runtime.sendMessage(msg).catch((err) => {
      if (!retry) return null;
      const message = String(err?.message || err || '');
      if (message.includes('context invalidated')) return null;
      return new Promise((resolve) => {
        window.setTimeout(() => {
          if (typeof chrome.runtime?.sendMessage !== 'function') {
            resolve(null);
            return;
          }
          chrome.runtime.sendMessage(msg).then(resolve).catch(() => resolve(null));
        }, 250);
      });
    });
  }

  function readSignals(el) {
    if (!el || !(el instanceof Element)) return null;
    return {
      dataTestId: el.getAttribute('data-testid') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      ariaPressed: el.getAttribute('aria-pressed') || '',
      textContent: el.textContent || '',
    };
  }

  function findActionControl(target) {
    if (!target || !(target instanceof Element)) return null;
    const exact = typeof target.closest === 'function' ? target.closest(EXACT_TESTID_SELECTOR) : null;
    if (exact) return exact;
    return target.closest('button, [role="button"]');
  }

  function readLoggedInAccount() {
    const switcher = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]');
    if (!switcher) return { accountUsername: null, accountDisplayName: null };
    const text = (switcher.textContent || '').trim();
    const handleMatch = /@([A-Za-z0-9_]{1,30})/.exec(text);
    const accountUsername = handleMatch ? handleMatch[1] : null;
    const accountDisplayName = accountUsername
      ? text.replace(`@${accountUsername}`, '').trim() || null
      : null;
    return { accountUsername, accountDisplayName };
  }

  function extractPostMetadata(control) {
    const article = control.closest('article[data-testid="tweet"], article');
    if (!article) {
      const urlInfo = parseStatusUrl(window.location.pathname);
      return {
        postId: urlInfo.postId,
        postUrl: urlInfo.postUrl,
        postText: null,
        postAuthorHandle: urlInfo.handle,
        postAuthorName: null,
      };
    }

    diagnostics.tweetContainersSeen++;

    let postId = null;
    let postUrl = null;
    let postAuthorHandle = null;

    const links = article.querySelectorAll('a[href*="/status/"]');
    let fallbackInfo = null;
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const info = parseStatusUrl(href);
      if (!info.postId) continue;
      if (typeof a.querySelector === 'function' && a.querySelector('time')) {
        postId = info.postId;
        postUrl = info.postUrl;
        postAuthorHandle = info.handle;
        break;
      }
      if (!fallbackInfo) {
        fallbackInfo = info;
      }
    }
    if (!postId && fallbackInfo) {
      postId = fallbackInfo.postId;
      postUrl = fallbackInfo.postUrl;
      postAuthorHandle = fallbackInfo.handle;
    }

    const textEl = article.querySelector('[data-testid="tweetText"]');
    const postText = textEl ? (textEl.textContent || '').trim() || null : null;

    let postAuthorName = null;
    const userNameEl = article.querySelector('[data-testid="User-Name"]');
    if (userNameEl) {
      const raw = (userNameEl.textContent || '').trim();
      const handleMatch = /@([A-Za-z0-9_]{1,30})/.exec(raw);
      if (handleMatch && !postAuthorHandle) {
        postAuthorHandle = handleMatch[1];
      }
      const firstSpan = userNameEl.querySelector('span');
      if (firstSpan) {
        postAuthorName = (firstSpan.textContent || '').trim() || null;
      }
    }

    return { postId, postUrl, postText, postAuthorHandle, postAuthorName };
  }

  function extractFollowTarget(control) {
    const signals = readSignals(control);
    const aria = signals?.ariaLabel || '';
    const handleMatch = /@([A-Za-z0-9_]{1,30})/.exec(aria);
    let targetUsername = handleMatch ? handleMatch[1] : null;
    let targetDisplayName = null;

    const cell = control.closest('[data-testid="UserCell"]');
    if (cell) {
      const cellText = (cell.textContent || '').trim();
      if (!targetUsername) {
        const m = /@([A-Za-z0-9_]{1,30})/.exec(cellText);
        if (m) targetUsername = m[1];
      }
      const nameLink = cell.querySelector('a[href^="/"] span');
      if (nameLink) targetDisplayName = (nameLink.textContent || '').trim() || null;
    }

    if (!targetUsername && /^\/([A-Za-z0-9_]{1,30})(?:\/|$)/.test(window.location.pathname)) {
      const p = /^\/([A-Za-z0-9_]{1,30})/.exec(window.location.pathname);
      if (
        p &&
        !['home', 'explore', 'notifications', 'messages', 'i', 'settings', 'search'].includes(
          p[1].toLowerCase()
        )
      ) {
        targetUsername = p[1];
      }
    }

    const headerTitle = document.querySelector('[data-testid="UserName"]');
    if (!targetDisplayName && headerTitle) {
      const firstSpan = headerTitle.querySelector('span');
      if (firstSpan) targetDisplayName = (firstSpan.textContent || '').trim() || null;
    }

    return {
      targetUsername,
      targetDisplayName,
      targetUrl: targetUsername ? `https://x.com/${targetUsername}` : null,
    };
  }

  const PLATFORM_OBSERVERS = [
    {
      id: 'x',
      label: 'X',
      hosts: ['x.com', 'twitter.com'],
      scopeSelector: 'article[data-testid="tweet"], [data-testid="UserCell"], main',
      classifyControlState,
      readLoggedInAccount,
      extractPostMetadata,
      extractFollowTarget,
    },
  ];

  function resolvePlatformObserver() {
    const host = (window.location?.hostname || '').toLowerCase();
    return (
      PLATFORM_OBSERVERS.find((adapter) =>
        adapter.hosts.some((h) => host === h || host.endsWith(`.${h}`))
      ) || PLATFORM_OBSERVERS[0]
    );
  }

  function buildEventPayload(eventType, control, beforeState, afterState, customDedupeKey) {
    const adapter = resolvePlatformObserver();
    const nowIso = new Date().toISOString();
    const { accountUsername, accountDisplayName } = adapter.readLoggedInAccount();
    const isFollow = eventType === 'follow' || eventType === 'unfollow';
    const postMeta = isFollow
      ? { postId: null, postUrl: null, postText: null, postAuthorHandle: null, postAuthorName: null }
      : adapter.extractPostMetadata(control);
    const followMeta = isFollow
      ? adapter.extractFollowTarget(control)
      : { targetUsername: null, targetDisplayName: null, targetUrl: null };

    const id =
      typeof crypto?.randomUUID === 'function'
        ? `evt_${crypto.randomUUID()}`
        : `evt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

    const targetKey = isFollow
      ? (followMeta.targetUsername || 'unknown').toLowerCase()
      : postMeta.postId || 'unknown';

    return {
      id,
      platform: adapter.id,
      eventType,
      sourceOrigin: 'live_extension',
      accountUsername,
      accountDisplayName,
      postId: postMeta.postId,
      postUrl: postMeta.postUrl,
      postText: postMeta.postText,
      postAuthorHandle: postMeta.postAuthorHandle,
      postAuthorName: postMeta.postAuthorName,
      targetUsername: followMeta.targetUsername,
      targetDisplayName: followMeta.targetDisplayName,
      targetUrl: followMeta.targetUrl,
      activityAt: nowIso,
      capturedAt: nowIso,
      sourceBrowser: detectBrowserName(navigator.userAgent),
      dedupeKey: customDedupeKey || `live:${adapter.id}:${eventType}:${targetKey}:${nowIso}`,
      rawMeta: JSON.stringify({
        platform: adapter.id,
        beforeSignal: beforeState.signal,
        afterSignal: afterState.signal,
        pageUrl: window.location.href,
      }),
    };
  }

  function resolveLiveControl(control, groupContainer, scope, category) {
    if (control.isConnected !== false) {
      return control;
    }
    const selector = CATEGORY_SELECTORS[category];
    if (!selector) return control;
    const container =
      (groupContainer && groupContainer.isConnected !== false ? groupContainer : null) ||
      (scope && scope.isConnected !== false ? scope : null);
    if (container && typeof container.querySelector === 'function') {
      return container.querySelector(selector) || control;
    }
    return control;
  }

  function watchControlTransition(control, beforeState, adapter) {
    if (pendingTransitions.has(control)) return;

    const scope = control.closest(adapter.scopeSelector) || control;
    const groupContainer = typeof control.closest === 'function' ? control.closest('[role="group"]') : null;

    const verifyAndEmit = () => {
      const currentControl = resolveLiveControl(control, groupContainer, scope, beforeState.category);
      const afterSignals = readSignals(currentControl);
      const afterState = afterSignals ? adapter.classifyControlState(afterSignals) : null;
      const eventType = resolveTransitionEventType(beforeState, afterState);
      if (!eventType) return false;

      diagnostics.confirmedTransitions++;
      diagnostics.lastSignalAt = new Date().toISOString();
      const payload = buildEventPayload(eventType, currentControl, beforeState, afterState);
      if (eventType === 'like' && payload.postId) {
        scannedLikedPostIds.add(payload.postId);
      }
      sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
      return true;
    };

    const observer = new MutationObserver(() => {
      if (verifyAndEmit()) {
        cleanup();
      }
    });

    const timeoutId = window.setTimeout(() => {
      verifyAndEmit();
      cleanup();
    }, 2500);

    const cleanup = () => {
      observer.disconnect();
      window.clearTimeout(timeoutId);
      pendingTransitions.delete(control);
    };

    pendingTransitions.set(control, cleanup);
    observer.observe(scope, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function handlePreAction(event) {
    const control = findActionControl(event.target);
    if (!control) return;
    if (pendingTransitions.has(control)) return;
    const adapter = resolvePlatformObserver();
    const signals = readSignals(control);
    const state = signals ? adapter.classifyControlState(signals) : null;
    if (!state) {
      if (control.closest('article[data-testid="tweet"]')) {
        diagnostics.unclassifiedButtonClicks++;
      }
      return;
    }
    diagnostics.actionButtonsClassified++;
    watchControlTransition(control, state, adapter);
  }

  function scanVisibleLikedPosts() {
    if (typeof document.querySelectorAll !== 'function') return { found: 0 };
    const adapter = resolvePlatformObserver();
    const unlikeBtns = document.querySelectorAll('article[data-testid="tweet"] [data-testid="unlike"]');
    const events = [];
    for (const btn of unlikeBtns) {
      const postMeta = adapter.extractPostMetadata(btn);
      if (!postMeta.postId || scannedLikedPostIds.has(postMeta.postId)) continue;
      scannedLikedPostIds.add(postMeta.postId);
      diagnostics.confirmedTransitions++;
      diagnostics.lastSignalAt = new Date().toISOString();
      events.push(
        buildEventPayload(
          'like',
          btn,
          { signal: 'scan:unlike' },
          { signal: 'testid:unlike' },
          `sync:${adapter.id}:like:post:${postMeta.postId}`
        )
      );
    }
    if (events.length > 0) {
      sendMessageWithRetry({ type: 'XAL_RECORD_BATCH', events });
    }
    return { found: events.length };
  }

  function isOwnLikesPage() {
    const path = (window.location?.pathname || '').toLowerCase();
    const match = /^\/([a-z0-9_]{1,30})\/likes(?:$|\/)/i.exec(path);
    if (!match) return false;
    const { accountUsername } = readLoggedInAccount();
    if (!accountUsername) return true;
    return accountUsername.toLowerCase() === match[1];
  }

  let likesScanTimer = null;
  function scheduleLikesPageScan() {
    if (!isOwnLikesPage()) return;
    if (likesScanTimer) return;
    likesScanTimer = window.setTimeout(() => {
      likesScanTimer = null;
      scanVisibleLikedPosts();
    }, 900);
  }

  function emitDiagnosticsHello(type = 'XAL_DIAGNOSTICS') {
    const adapter = resolvePlatformObserver();
    sendMessageWithRetry({
      type,
      diagnostics: {
        ...diagnostics,
        platform: adapter.id,
        registeredPlatforms: PLATFORM_OBSERVERS.map((p) => p.id),
        browser: detectBrowserName(navigator.userAgent),
        url: window.location.origin,
        reportedAt: new Date().toISOString(),
      },
    });
  }

  document.addEventListener('pointerdown', handlePreAction, true);
  document.addEventListener('click', handlePreAction, true);
  document.addEventListener(
    'keydown',
    (e) => {
      const target = e.target;
      const isEditable =
        target &&
        typeof target.closest === 'function' &&
        Boolean(target.closest('input, textarea, [contenteditable="true"]'));
      if (!isEditable && (e.key === 'l' || e.key === 'L')) {
        const focusedArticle = document.activeElement?.closest?.('article[data-testid="tweet"], article');
        const likeBtn = focusedArticle?.querySelector?.('[data-testid="like"], [data-testid="unlike"]');
        if (likeBtn) {
          handlePreAction({ target: likeBtn });
        }
        return;
      }
      if (e.key === 'Enter' || e.key === ' ') {
        handlePreAction(e);
      }
    },
    true
  );

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('scroll', scheduleLikesPageScan, { passive: true });
    window.addEventListener('popstate', () => {
      emitDiagnosticsHello('XAL_HELLO');
      scheduleLikesPageScan();
    });
  }

  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        emitDiagnosticsHello('XAL_HELLO');
        scheduleLikesPageScan();
      }
    });
  }

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === 'XAL_SCAN_LIKES') {
        const res = scanVisibleLikedPosts();
        sendResponse(res);
        return false;
      }
      if (message?.type === 'XAL_PING') {
        sendResponse({ ok: true, url: window.location.href });
        return false;
      }
      return false;
    });
  }

  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.id === 'string') {
    window.setTimeout(() => emitDiagnosticsHello('XAL_HELLO'), 120);
  }
  scheduleLikesPageScan();

  window.setInterval(() => {
    emitDiagnosticsHello('XAL_DIAGNOSTICS');
  }, 30000);
})();
