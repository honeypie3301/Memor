/**
 * Pure X DOM state-classification and metadata-extraction helpers.
 * Designed to avoid single fragile selectors and verify real UI state transitions.
 */

export function classifyControlState(signals) {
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

export function resolveTransitionEventType(beforeState, afterState) {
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

export function parseStatusUrl(href) {
  if (!href || typeof href !== 'string') return { postId: null, postUrl: null, handle: null };
  const match = /https?:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/i.exec(href)
    || /^\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/i.exec(href);
  if (!match) return { postId: null, postUrl: null, handle: null };
  const handle = match[1];
  const postId = match[2];
  return {
    postId,
    handle: handle.toLowerCase() === 'i' ? null : handle,
    postUrl: `https://x.com/${handle}/status/${postId}`,
  };
}

export function detectBrowserName(userAgent) {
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
