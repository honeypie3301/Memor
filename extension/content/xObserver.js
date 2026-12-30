(() => {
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
    if (/^like\b/.test(ariaLabel)) {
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
    if (/^bookmark\b/.test(ariaLabel)) {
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

  const pendingTransitions = new WeakMap();
  const diagnostics = {
    tweetContainersSeen: 0,
    actionButtonsClassified: 0,
    unclassifiedButtonClicks: 0,
    confirmedTransitions: 0,
    lastSignalAt: null,
  };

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
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const info = parseStatusUrl(href);
      if (info.postId) {
        postId = info.postId;
        postUrl = info.postUrl;
        postAuthorHandle = info.handle;
        break;
      }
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

  function buildEventPayload(eventType, control, beforeState, afterState) {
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
      dedupeKey: `live:${adapter.id}:${eventType}:${targetKey}:${nowIso}`,
      rawMeta: JSON.stringify({
        platform: adapter.id,
        beforeSignal: beforeState.signal,
        afterSignal: afterState.signal,
        pageUrl: window.location.href,
      }),
    };
  }

  function watchControlTransition(control, beforeState, adapter) {
    if (pendingTransitions.has(control)) return;

    const verifyAndEmit = () => {
      const afterSignals = readSignals(control);
      const afterState = afterSignals ? adapter.classifyControlState(afterSignals) : null;
      const eventType = resolveTransitionEventType(beforeState, afterState);
      if (!eventType) return false;

      diagnostics.confirmedTransitions++;
      diagnostics.lastSignalAt = new Date().toISOString();
      const payload = buildEventPayload(eventType, control, beforeState, afterState);
      chrome.runtime.sendMessage({ type: 'XAL_RECORD_EVENT', event: payload }).catch(() => {});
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
    }, 1400);

    const cleanup = () => {
      observer.disconnect();
      window.clearTimeout(timeoutId);
      pendingTransitions.delete(control);
    };

    pendingTransitions.set(control, cleanup);
    const scope = control.closest(adapter.scopeSelector) || control;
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

  document.addEventListener('pointerdown', handlePreAction, true);
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        handlePreAction(e);
      }
    },
    true
  );

  window.setInterval(() => {
    const adapter = resolvePlatformObserver();
    chrome.runtime
      .sendMessage({
        type: 'XAL_DIAGNOSTICS',
        diagnostics: {
          ...diagnostics,
          platform: adapter.id,
          registeredPlatforms: PLATFORM_OBSERVERS.map((p) => p.id),
          browser: detectBrowserName(navigator.userAgent),
          url: window.location.origin,
          reportedAt: new Date().toISOString(),
        },
      })
      .catch(() => {});
  }, 30000);
})();
