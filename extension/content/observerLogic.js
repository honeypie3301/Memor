/**
 * Pure DOM state-classification, readable-text extraction, and metadata helpers for X, Bluesky, and YouTube.
 * Designed to avoid single fragile selectors and verify real UI state transitions.
 */

const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'PATH', 'BUTTON']);
const BLOCK_TEXT_TAGS = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE']);

export function extractReadableText(root) {
  if (!root) return '';
  const children = root.childNodes;
  if (!children || children.length === 0) {
    return String(root.textContent || '').replace(/\s+/g, ' ').trim();
  }

  let out = '';
  const ensureSpace = () => {
    if (out && !/\s$/.test(out)) out += ' ';
  };

  const walk = (node) => {
    if (!node) return;
    if (node.nodeType === 3) {
      out += node.nodeValue || '';
      return;
    }
    if (node.nodeType === 1) {
      const tag = (node.tagName || '').toUpperCase();
      if (SKIP_TEXT_TAGS.has(tag)) return;
      if (tag === 'IMG') {
        const alt = typeof node.getAttribute === 'function' ? node.getAttribute('alt') : '';
        if (alt) out += alt;
        return;
      }
      if (tag === 'BR') {
        ensureSpace();
        return;
      }
      const ariaHidden = typeof node.getAttribute === 'function' ? node.getAttribute('aria-hidden') : null;
      if (ariaHidden === 'true') return;

      const isBlock = BLOCK_TEXT_TAGS.has(tag);
      if (isBlock) ensureSpace();

      const list = node.childNodes;
      if (list && list.length > 0) {
        for (let i = 0; i < list.length; i++) {
          walk(list[i]);
        }
      } else if (node.textContent) {
        out += node.textContent;
      }

      if (isBlock) ensureSpace();
    }
  };

  walk(root);
  return out.replace(/\s+/g, ' ').trim();
}

export function stripTranslationChrome(text) {
  if (!text) return '';
  return String(text)
    .replace(
      /^[\s∅⊘•·]*(?:auto[- ]translated|translated from [\p{L}\s()/-]{2,40})\s*(?:[•·|]\s*)?(?:show original|view original|see original|rate this translation|translated by grok)\s*/iu,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function isChromeOnlyCaptionText(text) {
  const t = String(text || '').trim();
  if (!t) return true;
  if (
    /^(?:[\s∅⊘•·]*(?:translated from [\p{L}\s()/-]{2,40}|auto[- ]translated(?:\s+from\s+[\p{L}\s()/-]{2,40})?|translated by grok)(?:\s*(?:show original|view original|see original|rate this translation))?)$/iu.test(
      t
    )
  ) {
    return true;
  }
  return /^(?:show original|view original|see original|translate post|see translation|rate this translation|show more|show less|read more|replying to\b.*|edited|pinned|ad|promoted|\d+[smhd]|\d+:\d+(?:\s*(?:am|pm))?|@[\w.]{1,40}|[\d,.]+[kmb]?)$/iu.test(
    t
  );
}

export function isMissingOrPlaceholderXCaption(text) {
  if (text === null || text === undefined) return true;
  const cleaned = stripTranslationChrome(String(text));
  if (!cleaned) return true;
  const lower = cleaned.toLowerCase();
  if (
    lower === 'no post text captured.' ||
    lower === 'no post text recorded in source.'
  ) {
    return true;
  }
  if (
    /^\[media\](?:\s*(?:@[a-z0-9_]{1,30}|image|photo|video|gif|embedded video|avatar|profile picture|画像|写真|動画))?$/i.test(
      cleaned
    )
  ) {
    return true;
  }
  return /^(?:[\s∅⊘•·]*(?:translated from [\p{L}\s()/-]{2,40}|auto[- ]translated(?:\s+from\s+[\p{L}\s()/-]{2,40})?|translated by grok)(?:\s*(?:show original|view original|see original|rate this translation))?|show original|view original|see original|translate post|see translation|rate this translation)$/iu.test(
    cleaned
  );
}

export function normalizeXPostUrl(postId, postUrl, authorHandle) {
  const fromUrl = parseStatusUrl(postUrl || '');
  const id =
    (typeof postId === 'string' && /^\d+$/.test(postId.trim()) ? postId.trim() : null) ||
    fromUrl.postId;
  if (id) {
    const rawHandle =
      fromUrl.handle ||
      (typeof authorHandle === 'string' ? authorHandle.trim().replace(/^@/, '') : '') ||
      '';
    if (rawHandle && rawHandle.toLowerCase() !== 'i' && rawHandle.toLowerCase() !== 'intent') {
      return `https://x.com/${rawHandle}/status/${id}`;
    }
    return `https://x.com/i/status/${id}`;
  }
  if (typeof postUrl === 'string' && /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i.test(postUrl.trim())) {
    return postUrl
      .trim()
      .replace(/^http:\/\//i, 'https://')
      .replace(/^https:\/\/(?:www\.)?twitter\.com\//i, 'https://x.com/')
      .replace(/\/(?:photo|video)\/\d+.*$/i, '')
      .split('?')[0]
      .split('#')[0];
  }
  return null;
}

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

export function classifyBskyControlState(signals) {
  const testId = (signals.dataTestId || '').toLowerCase();
  const ariaLabel = (signals.ariaLabel || '').toLowerCase();
  const ariaPressed = signals.ariaPressed;
  const text = (signals.textContent || '').toLowerCase().trim();

  if (testId === 'likebtn' || /\b(like|unlike)\b/.test(ariaLabel)) {
    if (testId === 'likebtn' || /\blike\b/.test(ariaLabel) || /\bunlike\b/.test(ariaLabel)) {
      const active =
        ariaPressed === 'true' ||
        /\bunlike\b|\bremove like\b/.test(ariaLabel) ||
        /\bliked\b/.test(ariaLabel);
      return { category: 'like', active, signal: active ? 'bsky:unlike' : 'bsky:like' };
    }
  }

  if (testId === 'bookmarkbtn' || /\bbookmark\b/.test(ariaLabel)) {
    const active =
      ariaPressed === 'true' ||
      /\bremove bookmark\b|\bbookmarked\b|\bsaved\b/.test(ariaLabel);
    return { category: 'bookmark', active, signal: active ? 'bsky:unbookmark' : 'bsky:bookmark' };
  }

  if (
    testId === 'followbtn' ||
    /^(follow|following|unfollow)\b/.test(text) ||
    /\b(follow|following)\b/.test(ariaLabel)
  ) {
    const active =
      ariaPressed === 'true' ||
      text.startsWith('following') ||
      /\b(unfollow|following)\b/.test(ariaLabel);
    return { category: 'follow', active, signal: active ? 'bsky:following' : 'bsky:follow' };
  }

  return null;
}

export function classifyYouTubeControlState(signals) {
  const testId = (signals.dataTestId || '').toLowerCase();
  const ariaLabel = (signals.ariaLabel || '').toLowerCase();
  const ariaPressed = signals.ariaPressed;
  const text = (signals.textContent || '').toLowerCase().trim();

  // Check Dislike BEFORE Like so "dislike this video" never matches like
  if (
    testId.includes('dislike') ||
    /\b(dislike|undislike|remove dislike|disliked)\b/.test(ariaLabel)
  ) {
    const active =
      ariaPressed === 'true' ||
      /\b(remove dislike|undislike|disliked)\b/.test(ariaLabel);
    return { category: 'dislike', active, signal: active ? 'yt:disliked' : 'yt:dislike' };
  }

  if (
    /\blike this (video|comment|reply|short)\b/.test(ariaLabel) ||
    /\bremove like\b/.test(ariaLabel) ||
    /\bunlike\b/.test(ariaLabel) ||
    (/\blike\b/.test(ariaLabel) && !/\bdislike\b/.test(ariaLabel) && ariaPressed !== '')
  ) {
    const active = ariaPressed === 'true' || /\b(remove like|unlike|liked)\b/.test(ariaLabel);
    return { category: 'like', active, signal: active ? 'yt:liked' : 'yt:like' };
  }

  if (/\bsave to playlist\b|\bsave video\b|\bremove from\b/.test(ariaLabel)) {
    const active = ariaPressed === 'true' || /\bremove\b|\bsaved\b/.test(ariaLabel);
    return { category: 'bookmark', active, signal: active ? 'yt:saved' : 'yt:save' };
  }

  if (
    /\bsubscribe\b/.test(ariaLabel) ||
    /\bunsubscribe\b/.test(ariaLabel) ||
    text === 'subscribe' ||
    text === 'subscribed' ||
    text === 'unsubscribe'
  ) {
    const active =
      ariaPressed === 'true' ||
      text === 'subscribed' ||
      text === 'unsubscribe' ||
      /\bunsubscribe\b|\bcurrent state is subscribed\b/.test(ariaLabel);
    return { category: 'follow', active, signal: active ? 'yt:subscribed' : 'yt:subscribe' };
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
  if (afterState.category === 'dislike') {
    return afterState.active ? 'dislike' : 'undislike';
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

export function parseXDocumentCaption(title, ogDescription) {
  const meta = String(ogDescription || '').replace(/\s+/g, ' ').trim();
  if (meta && !/^(log in|sign up|explore|home|x \(formerly twitter\)|see what’s happening)/i.test(meta)) {
    return meta;
  }
  const raw = String(title || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  const cleaned = raw.replace(/\s*\/\s*(?:X|Twitter)$/i, '').trim();
  const quotedMatch = /(?:on X|on Twitter):\s*["“]([\s\S]+)["”]$/i.exec(cleaned);
  if (quotedMatch && quotedMatch[1]) {
    const inner = quotedMatch[1].replace(/\s+https?:\/\/t\.co\/\S+$/i, '').trim();
    if (inner) return inner;
  }
  return '';
}

export function parseBskyPostUrl(href) {
  if (!href || typeof href !== 'string') return { postId: null, postUrl: null, handle: null };
  const match =
    /(?:https?:\/\/bsky\.app)?\/profile\/([^/]+)\/post\/([A-Za-z0-9]+)/i.exec(href);
  if (!match) return { postId: null, postUrl: null, handle: null };
  return {
    handle: match[1],
    postId: match[2],
    postUrl: `https://bsky.app/profile/${match[1]}/post/${match[2]}`,
  };
}

export function parseYouTubeUrl(href) {
  if (!href || typeof href !== 'string') return { postId: null, postUrl: null };
  try {
    const url = new URL(href, 'https://www.youtube.com');
    const v = url.searchParams.get('v');
    if (v) {
      const lc = url.searchParams.get('lc');
      return {
        postId: lc ? `${v}#${lc}` : v,
        postUrl: lc
          ? `https://www.youtube.com/watch?v=${v}&lc=${lc}`
          : `https://www.youtube.com/watch?v=${v}`,
      };
    }
    const shorts = /^\/shorts\/([A-Za-z0-9_-]+)/.exec(url.pathname);
    if (shorts) {
      return { postId: shorts[1], postUrl: `https://www.youtube.com/shorts/${shorts[1]}` };
    }
  } catch {
    return { postId: null, postUrl: null };
  }
  return { postId: null, postUrl: null };
}

export function isSupportedPlatformUrl(url) {
  if (typeof url !== 'string') return false;
  return (
    url.startsWith('https://x.com/') ||
    url.startsWith('https://twitter.com/') ||
    url.startsWith('https://bsky.app/') ||
    url.startsWith('https://www.youtube.com/')
  );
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
