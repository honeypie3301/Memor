(() => {
  const OBSERVER_VERSION = '2026-12-31-discord-restoration';
  const runtimeId = typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime.id || 'mock' : 'none';
  const guardKey = `${runtimeId}:${OBSERVER_VERSION}`;
  if (window.__memorSightGuard === guardKey) {
    return;
  }
  if (typeof window.__memorSightCleanup === 'function') {
    try {
      window.__memorSightCleanup();
    } catch {
      // ignore stale cleanup error
    }
  }
  window.__memorSightGuard = guardKey;
  window.__memorSightRuntimeId = runtimeId;

  const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'PATH', 'BUTTON']);
  const BLOCK_TEXT_TAGS = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE']);
  const X_CHROME_ANCESTOR_SELECTOR =
    '[data-testid="User-Name"], [data-testid="UserCell"], [data-testid="socialContext"], [data-testid="caret"], [data-testid="app-text-transition-container"], [role="group"], nav, time, button, [role="button"], [data-testid="tweetPhoto"], [data-testid="videoPlayer"], [data-testid="reply"], [data-testid="retweet"], [data-testid="like"], [data-testid="unlike"], [data-testid="bookmark"], [data-testid="removeBookmark"]';

  function extractReadableText(root) {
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
    const walked = out.replace(/\s+/g, ' ').trim();
    if (walked) return walked;

    const rootTag = (root.tagName || '').toUpperCase();
    if (root.nodeType === 1 && !SKIP_TEXT_TAGS.has(rootTag)) {
      const inner = typeof root.innerText === 'string' ? root.innerText.replace(/\s+/g, ' ').trim() : '';
      if (inner) return inner;
      const rawText = typeof root.textContent === 'string' ? root.textContent.replace(/\s+/g, ' ').trim() : '';
      if (rawText) return rawText;
    }
    return '';
  }

  function stripTranslationChrome(text) {
    if (!text) return '';
    return String(text)
      .replace(
        /^[\s∅⊘•·]*(?:auto[- ]translated|translated from [\p{L}\s()/-]{2,40})\s*(?:[•·|]\s*)?(?:show original|view original|see original|rate this translation|translated by grok)\s*/iu,
        ''
      )
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isChromeOnlyCaptionText(text) {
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

  function isMissingOrPlaceholderXCaption(text) {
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

  function queryFirstNonEmptyText(container, selectors) {
    if (!container || typeof container.querySelectorAll !== 'function') {
      if (container && typeof container.querySelector === 'function') {
        for (const sel of selectors) {
          const el = container.querySelector(sel);
          const txt = stripTranslationChrome(extractReadableText(el));
          if (txt && !isChromeOnlyCaptionText(txt)) return txt;
        }
      }
      return '';
    }
    for (const sel of selectors) {
      const nodes = container.querySelectorAll(sel);
      if (nodes && nodes.length > 0) {
        for (const el of nodes) {
          const txt = stripTranslationChrome(extractReadableText(el));
          if (txt && !isChromeOnlyCaptionText(txt)) return txt;
        }
      } else if (typeof container.querySelector === 'function') {
        const el = container.querySelector(sel);
        const txt = stripTranslationChrome(extractReadableText(el));
        if (txt && !isChromeOnlyCaptionText(txt)) return txt;
      }
    }
    return '';
  }

  function resolveTransitionEventType(beforeState, afterState) {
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

  // ---- X (Twitter) helpers ----
  function classifyXControlState(signals) {
    const testId = (signals.dataTestId || '').toLowerCase();
    const ariaLabel = (signals.ariaLabel || '').toLowerCase();
    const text = (signals.textContent || '').toLowerCase().trim();
    const ariaPressed = signals.ariaPressed;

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

  function parseXStatusUrl(href) {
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

  function readXLoggedInAccount() {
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

  function parseXDocumentCaption(title, ogDescription) {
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

  function findXTweetContainer(control) {
    const direct =
      control.closest?.('article[data-testid="tweet"], article, [role="article"]') || null;
    if (direct) return direct;

    const modal =
      control.closest?.('[aria-modal="true"], [data-testid="Layer"], [role="dialog"]') ||
      (typeof document.querySelector === 'function'
        ? document.querySelector('[aria-modal="true"], [data-testid="Layer"], [role="dialog"]')
        : null);
    if (modal && typeof modal.querySelector === 'function') {
      const inModal = modal.querySelector('article[data-testid="tweet"], article, [role="article"]');
      if (inModal) return inModal;
    }

    const urlInfo = parseXStatusUrl(window.location.pathname || '');
    if (urlInfo.postId && typeof document.querySelectorAll === 'function') {
      const articles = document.querySelectorAll('article[data-testid="tweet"], article, [role="article"]');
      for (const art of articles) {
        if (typeof art.querySelector === 'function' && art.querySelector(`a[href*="/status/${urlInfo.postId}"]`)) {
          return art;
        }
      }
      if (articles.length > 0) {
        return articles[0];
      }
    }

    return modal || control.closest?.('[data-testid="cellInnerDiv"]') || null;
  }

  function isInsideQuoteTweet(el, container) {
    if (!el || typeof el.closest !== 'function') return false;
    const quoteLink = el.closest('[role="link"][tabindex="0"]');
    return Boolean(quoteLink && quoteLink !== container);
  }

  function pickCleanCaptionFromNodes(nodes, container, skipValues, skipChromeCheck = false) {
    if (!nodes || nodes.length === 0) return '';
    let quotedFallback = '';
    for (const el of nodes) {
      if (!el || el === container) continue;
      if (
        !skipChromeCheck &&
        typeof el.closest === 'function' &&
        el.closest(X_CHROME_ANCESTOR_SELECTOR)
      ) {
        continue;
      }
      const txt = stripTranslationChrome(extractReadableText(el));
      if (!txt || isChromeOnlyCaptionText(txt)) continue;
      if (skipValues && skipValues.has(txt.toLowerCase())) continue;
      if (isInsideQuoteTweet(el, container)) {
        if (!quotedFallback) quotedFallback = txt;
        continue;
      }
      return txt;
    }
    return quotedFallback;
  }

  function extractXContainerText(container, authorMeta) {
    if (!container) return { text: null, source: 'no-container', counts: {} };
    const skipValues = new Set();
    if (authorMeta?.postAuthorName) skipValues.add(authorMeta.postAuthorName.trim().toLowerCase());
    if (authorMeta?.postAuthorHandle) {
      const h = authorMeta.postAuthorHandle.trim().replace(/^@/, '').toLowerCase();
      skipValues.add(h);
      skipValues.add(`@${h}`);
    }

    const primarySelectors = [
      { sel: '[data-testid="tweetText"]', src: 'tweetText' },
      { sel: '[data-testid="noteTweet"]', src: 'noteTweet' },
      { sel: '[data-testid="twitter-article-title"]', src: 'articleTitle' },
      { sel: '[data-testid="twitterArticleRichTextView"]', src: 'articleBody' },
      { sel: '[data-testid="twitterArticleReadView"]', src: 'articleRead' },
      { sel: '[data-testid*="tweetText"]', src: 'tweetTextWild' },
      { sel: '[data-testid*="noteTweet"]', src: 'noteTweetWild' },
      { sel: '[data-testid="card.layoutLarge.detail"]', src: 'cardLarge' },
      { sel: '[data-testid="card.layoutSmall.detail"]', src: 'cardSmall' },
      { sel: '[data-testid="card.wrapper"]', src: 'cardWrapper' },
      { sel: '[data-testid="cardPoll"]', src: 'cardPoll' },
    ];

    const counts = {};
    if (typeof container.querySelectorAll === 'function') {
      for (const { sel, src } of primarySelectors) {
        const list = container.querySelectorAll(sel);
        if (src === 'tweetText') counts.tweetText = list?.length || 0;
        const nodes =
          list && list.length > 0
            ? list
            : typeof container.querySelector === 'function'
              ? [container.querySelector(sel)].filter(Boolean)
              : [];
        const found = pickCleanCaptionFromNodes(nodes, container, skipValues, true);
        if (found) return { text: found, source: src, counts };
      }

      const langDirNodes = container.querySelectorAll('[lang][dir="auto"], [dir="auto"][lang]');
      counts.langDir = langDirNodes?.length || 0;
      const langDirFound = pickCleanCaptionFromNodes(langDirNodes, container, skipValues, false);
      if (langDirFound) return { text: langDirFound, source: 'lang+dir', counts };

      const langNodes = container.querySelectorAll('[lang]');
      counts.lang = langNodes?.length || 0;
      const langFound = pickCleanCaptionFromNodes(langNodes, container, skipValues, false);
      if (langFound) return { text: langFound, source: 'lang', counts };

      const dirNodes = container.querySelectorAll('div[dir="auto"], span[dir="auto"], p[dir="auto"], [data-testid*="translat"]');
      counts.dirAuto = dirNodes?.length || 0;
      const dirFound = pickCleanCaptionFromNodes(dirNodes, container, skipValues, false);
      if (dirFound) return { text: dirFound, source: 'dirAuto', counts };

      const imgs = container.querySelectorAll('[data-testid="tweetPhoto"] img[alt], img[alt]');
      for (const img of imgs) {
        const alt = (img.getAttribute?.('alt') || '').trim();
        if (
          alt &&
          !/^(image|photo|video|gif|embedded video|avatar|profile picture|画像|写真|動画)$/i.test(alt)
        ) {
          return { text: `[Media] ${alt}`, source: 'mediaAlt', counts };
        }
      }
      return { text: null, source: 'none', counts };
    }

    const legacy = queryFirstNonEmptyText(
      container,
      primarySelectors.map((p) => p.sel)
    );
    return { text: legacy || null, source: legacy ? 'legacyQuery' : 'none', counts };
  }

  function extractXPostMetadataFromArticle(article, targetPostId = null) {
    if (!article) {
      const urlInfo = parseXStatusUrl(window.location.pathname);
      return {
        postId: targetPostId || urlInfo.postId,
        postUrl: urlInfo.postUrl,
        postText: null,
        postAuthorHandle: urlInfo.handle,
        postAuthorName: null,
        hasMedia: false,
        quotedPostUrl: null,
      };
    }

    diagnostics.tweetContainersSeen++;

    let postId = null;
    let postUrl = null;
    let postAuthorHandle = null;
    let quotedPostUrl = null;

    const links = typeof article.querySelectorAll === 'function' ? article.querySelectorAll('a[href*="/status/"]') : [];
    let fallbackInfo = null;
    const distinctStatusUrls = [];
    for (const a of links) {
      const href = a.getAttribute('href') || '';
      const info = parseXStatusUrl(href);
      if (!info.postId) continue;
      if (info.postUrl && !distinctStatusUrls.some((x) => x.postId === info.postId)) {
        distinctStatusUrls.push(info);
      }
      if (!postId && typeof a.querySelector === 'function' && a.querySelector('time')) {
        postId = info.postId;
        postUrl = info.postUrl;
        postAuthorHandle = info.handle;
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
    if (!postId) {
      const urlInfo = parseXStatusUrl(window.location.pathname);
      postId = targetPostId || urlInfo.postId;
      postUrl = urlInfo.postUrl;
      postAuthorHandle = urlInfo.handle;
    }

    const quotedMatch = distinctStatusUrls.find((item) => item.postId && item.postId !== postId);
    if (quotedMatch) {
      quotedPostUrl = quotedMatch.postUrl;
    }

    const hasMedia =
      typeof article.querySelector === 'function' &&
      Boolean(
        article.querySelector(
          '[data-testid="tweetPhoto"], [data-testid="videoPlayer"], video, [data-testid="card.wrapper"]'
        )
      );

    let postAuthorName = null;
    const userNameEl = typeof article.querySelector === 'function' ? article.querySelector('[data-testid="User-Name"]') : null;
    if (userNameEl) {
      const raw = extractReadableText(userNameEl);
      const handleMatch = /@([A-Za-z0-9_]{1,30})/.exec(raw);
      if (handleMatch && !postAuthorHandle) {
        postAuthorHandle = handleMatch[1];
      }
      const firstSpan = typeof userNameEl.querySelector === 'function' ? userNameEl.querySelector('span') : null;
      if (firstSpan) {
        postAuthorName = extractReadableText(firstSpan) || null;
      }
    }

    const authorMeta = { postAuthorName, postAuthorHandle };
    let textRes = extractXContainerText(article, authorMeta);
    const docUrlInfo = parseXStatusUrl(window.location.pathname);

    if (!textRes.text && article !== document && docUrlInfo.postId && docUrlInfo.postId === postId) {
      if (typeof document.querySelectorAll === 'function') {
        const candidates = document.querySelectorAll('article[data-testid="tweet"], article, [role="article"]');
        for (const cand of candidates) {
          if (cand === article) continue;
          if (cand.querySelector?.(`a[href*="/status/${postId}"]`)) {
            const candRes = extractXContainerText(cand, authorMeta);
            if (candRes.text) {
              textRes = { ...candRes, source: `docArticle:${candRes.source}` };
              break;
            }
          }
        }
      }
    }

    if (!textRes.text && docUrlInfo.postId && (!postId || docUrlInfo.postId === postId)) {
      const ogEl =
        typeof document.querySelector === 'function'
          ? document.querySelector('meta[property="og:description"], meta[name="description"]')
          : null;
      const ogDesc = ogEl?.getAttribute?.('content') || '';
      const fromDoc = parseXDocumentCaption(document.title || '', ogDesc);
      if (fromDoc) {
        textRes = {
          text: fromDoc,
          source: ogDesc ? 'metaOg' : 'documentTitle',
          counts: textRes.counts,
        };
      }
    }

    return {
      postId,
      postUrl,
      postText: textRes.text,
      postAuthorHandle,
      postAuthorName,
      hasMedia,
      quotedPostUrl,
      textDebug: {
        ver: OBSERVER_VERSION,
        src: textRes.source,
        tag: article.tagName || 'UNKNOWN',
        ...textRes.counts,
      },
    };
  }

  function extractXPostMetadata(control) {
    return extractXPostMetadataFromArticle(findXTweetContainer(control));
  }

  function extractXCaptionsForIds(requestedIds) {
    if (resolvePlatformObserver().id !== 'x') return { found: [] };
    if (typeof document.querySelectorAll !== 'function') return { found: [] };
    const wanted = new Set(
      (Array.isArray(requestedIds) ? requestedIds : [])
        .map((id) => String(id || '').trim())
        .filter(Boolean)
    );
    if (wanted.size === 0) return { found: [] };

    const articles = document.querySelectorAll('article[data-testid="tweet"], article, [role="article"]');
    const foundById = new Map();

    for (const art of articles) {
      const meta = extractXPostMetadataFromArticle(art);
      if (!meta?.postId || !wanted.has(meta.postId) || foundById.has(meta.postId)) continue;
      if (isMissingOrPlaceholderXCaption(meta.postText)) continue;
      foundById.set(meta.postId, {
        postId: meta.postId,
        postUrl: meta.postUrl,
        postText: stripTranslationChrome(meta.postText),
      });
    }

    const docInfo = parseXStatusUrl(window.location.pathname || '');
    if (docInfo.postId && wanted.has(docInfo.postId) && !foundById.has(docInfo.postId)) {
      const ogEl =
        typeof document.querySelector === 'function'
          ? document.querySelector('meta[property="og:description"], meta[name="description"]')
          : null;
      const ogDesc = ogEl?.getAttribute?.('content') || '';
      const fromDoc = stripTranslationChrome(parseXDocumentCaption(document.title || '', ogDesc));
      if (fromDoc && !isMissingOrPlaceholderXCaption(fromDoc)) {
        foundById.set(docInfo.postId, {
          postId: docInfo.postId,
          postUrl: docInfo.postUrl,
          postText: fromDoc,
        });
      }
    }

    return { found: Array.from(foundById.values()) };
  }

  function extractXCaptionForPost(targetPostId) {
    if (resolvePlatformObserver().id !== 'x') return { found: null };
    const id = String(targetPostId || '').trim() || parseXStatusUrl(window.location.pathname || '').postId;
    if (!id) return { found: null };

    if (typeof document.querySelectorAll === 'function') {
      const articles = document.querySelectorAll('article[data-testid="tweet"], article, [role="article"]');
      for (const art of articles) {
        const meta = extractXPostMetadataFromArticle(art, id);
        if (meta?.postId === id && !isMissingOrPlaceholderXCaption(meta.postText)) {
          return {
            found: {
              postId: meta.postId,
              postUrl: meta.postUrl,
              postText: stripTranslationChrome(meta.postText),
            },
          };
        }
      }
    }

    const docInfo = parseXStatusUrl(window.location.pathname || '');
    if (docInfo.postId && docInfo.postId === id) {
      const ogEl =
        typeof document.querySelector === 'function'
          ? document.querySelector('meta[property="og:description"], meta[name="description"]')
          : null;
      const ogDesc = ogEl?.getAttribute?.('content') || '';
      const fromDoc = stripTranslationChrome(parseXDocumentCaption(document.title || '', ogDesc));
      if (fromDoc && !isMissingOrPlaceholderXCaption(fromDoc)) {
        return {
          found: {
            postId: id,
            postUrl: docInfo.postUrl,
            postText: fromDoc,
          },
        };
      }
    }

    return { found: null };
  }

  function extractXFollowTarget(control) {
    const signals = readSignals(control);
    const aria = signals?.ariaLabel || '';
    const handleMatch = /@([A-Za-z0-9_]{1,30})/.exec(aria);
    let targetUsername = handleMatch ? handleMatch[1] : null;
    let targetDisplayName = null;

    const cell = control.closest?.('[data-testid="UserCell"]');
    if (cell) {
      const cellText = (cell.textContent || '').trim();
      if (!targetUsername) {
        const m = /@([A-Za-z0-9_]{1,30})/.exec(cellText);
        if (m) targetUsername = m[1];
      }
      const nameLink = cell.querySelector('a[href^="/"] span');
      if (nameLink) targetDisplayName = extractReadableText(nameLink) || null;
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
      if (firstSpan) targetDisplayName = extractReadableText(firstSpan) || null;
    }

    return {
      targetUsername,
      targetDisplayName,
      targetUrl: targetUsername ? `https://x.com/${targetUsername}` : null,
    };
  }

  // ---- Bluesky helpers ----
  function classifyBskyControlState(signals) {
    const testId = (signals.dataTestId || '').toLowerCase();
    const ariaLabel = (signals.ariaLabel || '').toLowerCase();
    const ariaPressed = signals.ariaPressed;
    const text = (signals.textContent || '').toLowerCase().trim();

    if (testId === 'likebtn' || (/\b(like|unlike)\b/.test(ariaLabel) && ariaPressed !== '')) {
      const active = ariaPressed === 'true' || /\bunlike\b|\bremove like\b|\bliked\b/.test(ariaLabel);
      return { category: 'like', active, signal: active ? 'bsky:unlike' : 'bsky:like' };
    }
    if (testId === 'bookmarkbtn' || /\bbookmark\b/.test(ariaLabel)) {
      const active = ariaPressed === 'true' || /\bremove bookmark\b|\bbookmarked\b|\bsaved\b/.test(ariaLabel);
      return { category: 'bookmark', active, signal: active ? 'bsky:unbookmark' : 'bsky:bookmark' };
    }
    if (testId === 'followbtn' || /^(follow|following|unfollow)\b/.test(text)) {
      const active =
        ariaPressed === 'true' ||
        text.startsWith('following') ||
        /\b(unfollow|following)\b/.test(ariaLabel);
      return { category: 'follow', active, signal: active ? 'bsky:following' : 'bsky:follow' };
    }
    return null;
  }

  function parseBskyPostUrl(href) {
    if (!href || typeof href !== 'string') return { postId: null, postUrl: null, handle: null };
    const match = /(?:https?:\/\/bsky\.app)?\/profile\/([^/]+)\/post\/([A-Za-z0-9]+)/i.exec(href);
    if (!match) return { postId: null, postUrl: null, handle: null };
    return {
      handle: match[1],
      postId: match[2],
      postUrl: `https://bsky.app/profile/${match[1]}/post/${match[2]}`,
    };
  }

  function extractBskyPostMetadata(control) {
    const container =
      control.closest?.('[data-testid^="feedItem"], [data-testid="postThreadItem"], article') || document;
    let postInfo = { postId: null, postUrl: null, handle: null };
    if (typeof container.querySelectorAll === 'function') {
      const links = container.querySelectorAll('a[href*="/post/"]');
      for (const a of links) {
        const parsed = parseBskyPostUrl(a.getAttribute('href') || '');
        if (parsed.postId) {
          postInfo = parsed;
          break;
        }
      }
    }
    if (!postInfo.postId) {
      postInfo = parseBskyPostUrl(window.location.pathname);
    }
    const postText =
      queryFirstNonEmptyText(container, [
        '[data-testid="postText"]',
        '[data-testid="postCard"]',
        '[lang][dir="auto"]',
        'div[dir="auto"]',
      ]) || null;
    const hasMedia =
      typeof container.querySelector === 'function' &&
      Boolean(container.querySelector('img[src*="cdn.bsky.app"], video'));
    return {
      postId: postInfo.postId,
      postUrl: postInfo.postUrl,
      postText,
      postAuthorHandle: postInfo.handle,
      postAuthorName: null,
      hasMedia,
      quotedPostUrl: null,
    };
  }

  function extractBskyFollowTarget(control) {
    const cell =
      control.closest?.('[data-testid^="profileView"], [data-testid="followBtn"], main') || document;
    const profileLink =
      typeof cell.querySelector === 'function' ? cell.querySelector('a[href*="/profile/"]') : null;
    const href = profileLink?.getAttribute('href') || window.location.pathname;
    const match = /\/profile\/([^/?#]+)/i.exec(href || '');
    const targetUsername = match ? match[1] : null;
    return {
      targetUsername,
      targetDisplayName: null,
      targetUrl: targetUsername ? `https://bsky.app/profile/${targetUsername}` : null,
    };
  }

  // ---- YouTube helpers ----
  function classifyYouTubeControlState(signals) {
    const testId = (signals.dataTestId || '').toLowerCase();
    const ariaLabel = (signals.ariaLabel || '').toLowerCase();
    const ariaPressed = signals.ariaPressed;
    const text = (signals.textContent || '').toLowerCase().trim();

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

  function parseYouTubeUrlInfo(href) {
    let postId = null;
    let postUrl = null;
    try {
      const url = new URL(href || window.location.href, 'https://www.youtube.com');
      const v = url.searchParams.get('v');
      if (v) {
        postId = v;
        postUrl = `https://www.youtube.com/watch?v=${v}`;
      } else {
        const shorts = /^\/shorts\/([A-Za-z0-9_-]+)/.exec(url.pathname);
        if (shorts) {
          postId = shorts[1];
          postUrl = `https://www.youtube.com/shorts/${shorts[1]}`;
        }
      }
    } catch {
      // ignore URL errors
    }
    return { postId, postUrl };
  }

  function extractYouTubeVideoSummary(control) {
    const activeReel =
      control?.closest?.('ytd-reel-video-renderer, reel-player-overlay-renderer') ||
      (typeof document.querySelector === 'function'
        ? document.querySelector('ytd-reel-video-renderer[is-active]')
        : null);
    const activeWatch =
      control?.closest?.('ytd-watch-metadata, ytd-watch-flexy') ||
      (typeof document.querySelector === 'function'
        ? document.querySelector('ytd-watch-flexy:not([hidden]) ytd-watch-metadata, ytd-watch-metadata, #above-the-fold')
        : null);

    let urlInfo = parseYouTubeUrlInfo(window.location.href);
    if (!urlInfo.postId && activeReel && typeof activeReel.querySelector === 'function') {
      const canonical = activeReel.querySelector('a[href*="/shorts/"], a[href*="watch?v="]');
      if (canonical) {
        urlInfo = parseYouTubeUrlInfo(canonical.getAttribute('href'));
      }
    }

    const titleFromReel = activeReel
      ? queryFirstNonEmptyText(activeReel, [
          'yt-shorts-video-title-view-model',
          '.ytShortsVideoTitleViewModelHost',
          'h2.title yt-formatted-string',
          'h2.title',
          'yt-formatted-string.ytd-reel-player-header-renderer',
        ])
      : '';

    const titleFromWatch = queryFirstNonEmptyText(activeWatch || document, [
      '#title h1 yt-formatted-string',
      'ytd-watch-metadata h1 yt-formatted-string',
      'h1.ytd-watch-metadata yt-formatted-string',
      'h1 yt-formatted-string',
      'h1.title',
    ]);

    let docTitleFallback = '';
    if (typeof document.title === 'string') {
      const stripped = document.title
        .replace(/^\(\d+\)\s*/, '')
        .replace(/\s*-\s*YouTube$/i, '')
        .trim();
      if (stripped && stripped.toLowerCase() !== 'youtube') {
        docTitleFallback = stripped;
      }
    }

    const videoTitle = titleFromReel || titleFromWatch || docTitleFallback || null;

    const scopeForChannel = activeReel || activeWatch || document;
    const channelEl =
      typeof scopeForChannel.querySelector === 'function'
        ? scopeForChannel.querySelector(
            'yt-reel-channel-bar-view-model a[href], ytd-reel-player-header-renderer a[href*="/@"], #owner #channel-name a, ytd-watch-metadata #channel-name a, ytd-channel-name a'
          ) ||
          (typeof document.querySelector === 'function'
            ? document.querySelector('#owner #channel-name a, ytd-channel-name a')
            : null)
        : null;
    const channelHref = channelEl?.getAttribute('href') || '';
    const handleMatch = /\/@([A-Za-z0-9_.-]+)/.exec(channelHref);
    const postAuthorName = extractReadableText(channelEl) || null;
    const postAuthorHandle = handleMatch
      ? handleMatch[1]
      : postAuthorName
        ? postAuthorName.replace(/\s+/g, '')
        : null;

    return {
      postId: urlInfo.postId,
      postUrl: urlInfo.postUrl,
      videoTitle,
      postAuthorHandle,
      postAuthorName,
    };
  }

  function extractYouTubeMetadata(control) {
    const video = extractYouTubeVideoSummary(control);
    const commentEl = control?.closest?.(
      'ytd-comment-view-model, ytd-comment-renderer, ytd-comment-thread-renderer'
    );

    if (commentEl && typeof commentEl.querySelector === 'function') {
      const commentText = queryFirstNonEmptyText(commentEl, ['#content-text', 'yt-attributed-string#content-text']);
      const authorEl = commentEl.querySelector('#author-text, #header-author a[href*="/@"], a[href*="/@"]');
      const authorHref = authorEl?.getAttribute('href') || '';
      const authorMatch = /\/@([A-Za-z0-9_.-]+)/.exec(authorHref);
      const authorDisplay = extractReadableText(authorEl) || null;
      const authorHandle = authorMatch
        ? authorMatch[1]
        : authorDisplay
          ? authorDisplay.replace(/^@/, '')
          : null;

      const commentLink = commentEl.querySelector('a[href*="lc="]');
      let commentUrl = video.postUrl;
      let commentPostId = video.postId;
      if (commentLink) {
        try {
          const parsed = new URL(commentLink.getAttribute('href') || '', 'https://www.youtube.com');
          const lc = parsed.searchParams.get('lc');
          const v = parsed.searchParams.get('v') || video.postId;
          if (lc && v) {
            commentPostId = `${v}#${lc}`;
            commentUrl = `https://www.youtube.com/watch?v=${v}&lc=${lc}`;
          }
        } catch {
          // ignore
        }
      }

      return {
        postId: commentPostId,
        postUrl: commentUrl,
        postText: commentText || video.videoTitle,
        postAuthorHandle: authorHandle || video.postAuthorHandle,
        postAuthorName: authorDisplay || video.postAuthorName,
        hasMedia: false,
        quotedPostUrl: null,
        targetKind: 'comment',
        videoTitle: video.videoTitle,
      };
    }

    return {
      postId: video.postId,
      postUrl: video.postUrl,
      postText: video.videoTitle,
      postAuthorHandle: video.postAuthorHandle,
      postAuthorName: video.postAuthorName,
      hasMedia: true,
      quotedPostUrl: null,
      targetKind: 'video',
      videoTitle: video.videoTitle,
    };
  }

  function extractYouTubeFollowTarget(control) {
    const localContainer =
      control?.closest?.(
        'ytd-channel-renderer, ytd-reel-video-renderer, ytd-watch-metadata, #owner, #channel-header, #page-header, main'
      ) || document;
    const channelEl =
      (typeof localContainer.querySelector === 'function'
        ? localContainer.querySelector(
            'yt-reel-channel-bar-view-model a[href], #owner #channel-name a, ytd-channel-name a, a#main-link[href*="/@"], a[href*="/@"]'
          )
        : null) ||
      (typeof document.querySelector === 'function'
        ? document.querySelector('#owner #channel-name a, ytd-channel-name a')
        : null);

    const rawHref = channelEl?.getAttribute('href') || '';
    const path = window.location?.pathname || '';
    const channelHref = rawHref || path;
    const handleMatch =
      /\/@([A-Za-z0-9_.-]+)/.exec(channelHref) ||
      /\/(?:channel|c|user)\/([^/?#]+)/.exec(channelHref);
    let targetUsername = handleMatch ? handleMatch[1] : null;

    let targetDisplayName = extractReadableText(channelEl) || null;
    if (!targetDisplayName && typeof document.querySelector === 'function') {
      targetDisplayName =
        queryFirstNonEmptyText(document, [
          'ytd-watch-metadata #channel-name yt-formatted-string',
          '#channel-header #channel-name yt-formatted-string',
          '#page-header h1 span',
        ]) || null;
    }

    if (!targetUsername) {
      const signals = readSignals(control);
      const aria = signals?.ariaLabel || '';
      const subMatch = /(?:subscribe to|unsubscribe from)\s+(.+?)\.?$/i.exec(aria);
      if (subMatch && subMatch[1]) {
        const cleaned = subMatch[1].replace(/\s*\(current state[^)]*\)/i, '').trim();
        targetDisplayName = targetDisplayName || cleaned;
        targetUsername = cleaned.replace(/^@/, '').replace(/\s+/g, '');
      }
    }

    if (!targetUsername && targetDisplayName) {
      targetUsername = targetDisplayName.replace(/^@/, '').replace(/\s+/g, '');
    }

    let targetUrl = null;
    if (rawHref) {
      try {
        targetUrl = new URL(rawHref, 'https://www.youtube.com').toString();
      } catch {
        targetUrl = null;
      }
    } else if (/^\/(?:@|channel\/|c\/|user\/)/.test(path)) {
      targetUrl = `https://www.youtube.com${path}`;
    } else if (targetUsername) {
      targetUrl = `https://www.youtube.com/@${targetUsername}`;
    }

    return {
      targetUsername,
      targetDisplayName,
      targetUrl,
    };
  }

  // ---- Facebook helpers ----
  const FB_HOSTS = new Set([
    'facebook.com',
    'www.facebook.com',
    'web.facebook.com',
    'm.facebook.com',
    'mbasic.facebook.com',
    'fb.com',
    'www.fb.com',
  ]);
  const FB_KEPT_QUERY_PARAMS = [
    'story_fbid',
    'fbid',
    'v',
    'id',
    'set',
    'comment_id',
    'reply_comment_id',
    'multi_permalinks',
  ];
  const FB_RESERVED_SEGMENTS = new Set([
    'watch',
    'reel',
    'reels',
    'photo',
    'photos',
    'videos',
    'permalink.php',
    'story.php',
    'profile.php',
    'groups',
    'pages',
    'events',
    'saved',
    'bookmarks',
    'friends',
    'following',
    'marketplace',
    'gaming',
    'stories',
    'share',
    'sharer.php',
    'allactivity',
    'hashtag',
    'search',
  ]);
  const FB_REACTION_NAMES = ['like', 'love', 'care', 'haha', 'wow', 'sad', 'angry'];
  let lastFacebookAnchor = null;

  function normalizeFacebookReactionLabel(raw) {
    if (!raw || typeof raw !== 'string') return null;
    const lower = raw.trim().toLowerCase();
    if (!lower) return null;
    for (const name of FB_REACTION_NAMES) {
      if (
        lower === name ||
        new RegExp(`\\b(?:remove\\s+)?${name}(?:d|\\s+reaction)?\\b`, 'i').test(lower)
      ) {
        return name;
      }
    }
    return null;
  }

  function parseFacebookUrl(href) {
    if (!href || typeof href !== 'string') {
      return { postId: null, postUrl: null, authorHandle: null, targetKind: null };
    }
    try {
      const parsed = new URL(href.trim(), 'https://www.facebook.com');
      const host = (parsed.hostname || '').toLowerCase();
      if (host === 'l.facebook.com' || host === 'lm.facebook.com') {
        return { postId: null, postUrl: null, authorHandle: null, targetKind: null };
      }
      if (!FB_HOSTS.has(host) && !host.endsWith('.facebook.com')) {
        return { postId: null, postUrl: null, authorHandle: null, targetKind: null };
      }

      const cleanParams = new URLSearchParams();
      for (const key of FB_KEPT_QUERY_PARAMS) {
        const val = parsed.searchParams.get(key);
        if (val) cleanParams.set(key, val);
      }
      const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
      const qs = cleanParams.toString();
      const postUrl = `https://www.facebook.com${pathname}${qs ? `?${qs}` : ''}`;

      const segments = pathname.split('/').filter(Boolean);
      let authorHandle = null;
      let postId = null;
      let targetKind = null;

      const storyFbid = parsed.searchParams.get('story_fbid');
      const fbid = parsed.searchParams.get('fbid');
      const watchV = parsed.searchParams.get('v');
      const commentId =
        parsed.searchParams.get('reply_comment_id') || parsed.searchParams.get('comment_id');

      if (storyFbid) {
        postId = storyFbid;
        targetKind = 'post';
      } else if (fbid) {
        postId = fbid;
        targetKind = pathname.includes('photo') ? 'photo' : 'post';
      } else if (watchV && (pathname === '/watch' || pathname === '/video.php')) {
        postId = watchV;
        targetKind = 'video';
      } else if (segments.length >= 2 && segments[0] === 'reel') {
        postId = segments[1];
        targetKind = 'reel';
      } else if (
        segments.length >= 4 &&
        segments[0] === 'groups' &&
        (segments[2] === 'posts' || segments[2] === 'permalink')
      ) {
        postId = segments[3];
        authorHandle = `groups/${segments[1]}`;
        targetKind = 'group_post';
      } else if (segments.length >= 3 && (segments[1] === 'posts' || segments[1] === 'videos')) {
        authorHandle = FB_RESERVED_SEGMENTS.has(segments[0].toLowerCase()) ? null : segments[0];
        postId = segments[2];
        targetKind = segments[1] === 'videos' ? 'video' : 'post';
      } else if (
        segments.length >= 3 &&
        segments[0] === 'share' &&
        (segments[1] === 'p' || segments[1] === 'r' || segments[1] === 'v')
      ) {
        postId = segments[2];
        targetKind = segments[1] === 'r' ? 'reel' : segments[1] === 'v' ? 'video' : 'post';
      } else if (segments.length >= 3 && segments[1] === 'photos') {
        authorHandle = FB_RESERVED_SEGMENTS.has(segments[0].toLowerCase()) ? null : segments[0];
        postId = segments[segments.length - 1];
        targetKind = 'photo';
      } else if (segments.length === 1 && !FB_RESERVED_SEGMENTS.has(segments[0].toLowerCase())) {
        authorHandle = segments[0];
        targetKind = 'page';
      } else if (pathname === '/profile.php' && parsed.searchParams.get('id')) {
        authorHandle = parsed.searchParams.get('id');
        targetKind = 'page';
      }

      if (commentId && postId) {
        postId = `${postId}#${commentId}`;
      }

      return { postId, postUrl, authorHandle, targetKind };
    } catch {
      return { postId: null, postUrl: null, authorHandle: null, targetKind: null };
    }
  }

  function classifyFacebookControlState(signals) {
    const ariaLabel = (signals.ariaLabel || '').toLowerCase().trim();
    const ariaPressed = signals.ariaPressed || '';
    const text = (signals.textContent || '').toLowerCase().trim();
    const testId = (signals.dataTestId || '').toLowerCase();

    if (
      /\bunsave\b|\bremove from saved\b/.test(ariaLabel) ||
      /\bunsave\b|\bremove from saved\b/.test(text) ||
      ((/\bsave\s+(?:post|video|reel|link|item|photo|to saved)\b|^save$/.test(ariaLabel) ||
        /\bsave\s+(?:post|video|reel|link|item|photo|to saved)\b|^save$/.test(text)) &&
        ariaPressed === 'true')
    ) {
      return { category: 'bookmark', active: true, signal: 'fb:saved' };
    }
    if (
      /\bsave\s+(?:post|video|reel|link|item|photo|to saved)\b|^save$/.test(ariaLabel) ||
      /\bsave\s+(?:post|video|reel|link|item|photo|to saved)\b|^save$/.test(text)
    ) {
      return { category: 'bookmark', active: false, signal: 'fb:save' };
    }

    if (/^(?:following|unfollow)\b/.test(ariaLabel) || /^(?:following|unfollow)\b/.test(text)) {
      return { category: 'follow', active: true, signal: 'fb:following' };
    }
    if (/^(?:follow|follow page)\b/.test(ariaLabel) || text === 'follow' || text === 'follow page') {
      return { category: 'follow', active: false, signal: 'fb:follow' };
    }

    if (
      /^(?:remove|undo|unreact|clear|cancel|delete)\s+(?:your\s+)?(?:like|love|care|haha|wow|sad|angry|reaction)\b/.test(
        ariaLabel
      ) ||
      /^(?:unlike|un-like|unreact)\b/.test(ariaLabel) ||
      (!ariaLabel && /^(?:unlike|un-like|unreact)\b/.test(text))
    ) {
      const reactionType = normalizeFacebookReactionLabel(ariaLabel) || 'like';
      return {
        category: 'like',
        active: true,
        reactionType,
        signal: `fb:remove_${reactionType}`,
      };
    }
    if (/^change\s+(?:.+\s+)?reaction\b/.test(ariaLabel)) {
      const reactionType =
        normalizeFacebookReactionLabel(ariaLabel) || normalizeFacebookReactionLabel(text) || 'like';
      return {
        category: 'like',
        active: true,
        reactionType,
        signal: `fb:change_${reactionType}`,
      };
    }
    if (/^(?:you\s+)?reacted\b/.test(ariaLabel)) {
      const reactionType =
        normalizeFacebookReactionLabel(ariaLabel) || normalizeFacebookReactionLabel(text) || 'like';
      return {
        category: 'like',
        active: true,
        reactionType,
        signal: `fb:reacted_${reactionType}`,
      };
    }

    const exactMatch =
      /^(?:react with\s+|like\s+(?:this\s+)?)?(like|love|care|haha|wow|sad|angry|liked|loved|cared)(?:\s+(?:this\s+)?(?:post|photo|video|reel|comment|reply|item|page|status|story))?$/i.exec(
        ariaLabel || text
      );
    const isNonActionSummary =
      /\b(?:likes?|reactions?)\s+by\b|\bpeople\s+who\b|\bwho\s+reacted\b|\bsee\s+who\b|\bview\s+likes\b/i.test(
        ariaLabel
      );
    const isGenericReact =
      /^react(?:\s+(?:to\s+(?:this\s+)?(?:post|photo|video|reel|comment|reply|status|story)|or\s+like))?$/i.test(
        ariaLabel
      );
    const isScopedLikeAria =
      !isNonActionSummary &&
      /^like(?:\s*[·•,:-]\s*.*|\s+(?:or\s+react|and\s+react|button|to\s+react).*|\s*\(\s*[\d,.kmb]+\s*\)|\s+[\d,.]+[kmb]?)?$/i.test(
        ariaLabel
      );
    const isLikeTextWithCount = !ariaLabel && /^like(?:\s+[\d,.]+[kmb]?)?$/i.test(text);
    const exactReaction = normalizeFacebookReactionLabel(exactMatch?.[1] || '');
    const textReaction = /^(?:love|care|haha|wow|sad|angry|liked|loved|cared)$/i.test(text)
      ? normalizeFacebookReactionLabel(text)
      : null;
    if (
      exactReaction ||
      isGenericReact ||
      isScopedLikeAria ||
      isLikeTextWithCount ||
      testId.includes('reaction') ||
      ariaLabel === 'like'
    ) {
      const reactionType =
        (textReaction && (ariaLabel === 'like' || !ariaLabel) ? textReaction : null) ||
        exactReaction ||
        normalizeFacebookReactionLabel(text) ||
        'like';
      const isLikedWord =
        /^(?:liked|loved|cared)\b/.test(ariaLabel) || /^(?:liked|loved|cared)\b/.test(text);
      const active =
        ariaPressed === 'true' ||
        isLikedWord ||
        Boolean(textReaction && reactionType !== 'like') ||
        (reactionType !== 'like' && text === reactionType);
      return {
        category: 'like',
        active,
        reactionType,
        signal: active ? `fb:reacted_${reactionType}` : `fb:${reactionType}`,
      };
    }

    return null;
  }

  function findFacebookExplicitPostContainer(el) {
    if (!el) return null;
    const direct =
      el.closest?.(
        '[role="article"], [data-pagelet^="FeedUnit"], [data-pagelet*="FeedUnit"], [aria-posinset]'
      ) || null;
    if (direct) return direct;

    let cur = el;
    let steps = 0;
    while (cur && steps < 64) {
      const parent = cur.parentElement;
      if (!parent || parent === document.body || parent === document.documentElement) {
        break;
      }
      if (typeof parent.getAttribute === 'function' && parent.getAttribute('role') === 'feed') {
        return cur;
      }
      cur = parent;
      steps += 1;
    }
    return null;
  }

  function findFacebookPostContainer(control) {
    const direct = findFacebookExplicitPostContainer(control);
    if (direct) return direct;
    if (
      lastFacebookAnchor?.container &&
      lastFacebookAnchor.container.isConnected !== false &&
      Date.now() - lastFacebookAnchor.ts < 15000
    ) {
      return lastFacebookAnchor.container;
    }
    return control?.closest?.('[aria-modal="true"], [role="dialog"], [role="main"], main') || document;
  }

  function extractFacebookPostMetadata(control) {
    const container = findFacebookPostContainer(control);
    let urlInfo = { postId: null, postUrl: null, authorHandle: null, targetKind: null };

    if (container && typeof container.querySelectorAll === 'function') {
      const links = container.querySelectorAll('a[href]');
      for (const a of links) {
        const href = a.getAttribute?.('href') || '';
        if (!href) continue;
        const parsed = parseFacebookUrl(href);
        if (parsed.postId && parsed.targetKind !== 'page') {
          urlInfo = parsed;
          break;
        }
      }
      if (!urlInfo.postId) {
        for (const a of links) {
          const href = a.getAttribute?.('href') || '';
          const parsed = parseFacebookUrl(href);
          if (parsed.postUrl && parsed.authorHandle) {
            urlInfo = parsed;
            break;
          }
        }
      }
    }

    if (!urlInfo.postId) {
      const docParsed = parseFacebookUrl(window.location?.href || '');
      if (docParsed.postId) {
        urlInfo = docParsed;
      } else if (!urlInfo.postUrl && docParsed.postUrl && docParsed.targetKind !== null) {
        urlInfo = docParsed;
      }
    }

    const postAuthorName =
      queryFirstNonEmptyText(container, [
        '[data-ad-rendering-role="profile_name"] a',
        'h2 a',
        'h3 a',
        'h4 a',
        'strong a',
      ]) || null;

    let postAuthorHandle = urlInfo.authorHandle;
    if (!postAuthorHandle && container && typeof container.querySelector === 'function') {
      const headerLink = container.querySelector(
        '[data-ad-rendering-role="profile_name"] a[href], h2 a[href], h3 a[href], h4 a[href], strong a[href]'
      );
      if (headerLink) {
        postAuthorHandle = parseFacebookUrl(headerLink.getAttribute('href') || '').authorHandle;
      }
    }

    const postText =
      queryFirstNonEmptyText(container, [
        '[data-ad-preview="message"]',
        '[data-ad-comet-preview="message"]',
        '[data-ad-rendering-role="story_message"]',
        'div[dir="auto"][style*="text-align"]',
        'div[dir="auto"]',
      ]) || null;

    const hasMedia =
      typeof container?.querySelector === 'function' &&
      Boolean(container.querySelector('img[src*="scontent"], video'));

    const signals = readSignals(control);
    const cls = signals ? classifyFacebookControlState(signals) : null;

    return {
      postId: urlInfo.postId,
      postUrl: urlInfo.postUrl,
      postText,
      postAuthorHandle,
      postAuthorName,
      hasMedia,
      quotedPostUrl: null,
      targetKind: urlInfo.targetKind || 'post',
      reactionType: cls?.reactionType || null,
    };
  }

  function extractFacebookFollowTarget(control) {
    const scope =
      control?.closest?.('[role="article"], [role="listitem"], main') || document;
    let targetUrl = null;
    let targetUsername = null;
    let targetDisplayName = null;

    if (scope && typeof scope.querySelectorAll === 'function') {
      const links = scope.querySelectorAll('a[href]');
      for (const a of links) {
        const href = a.getAttribute?.('href') || '';
        const parsed = parseFacebookUrl(href);
        if (parsed.authorHandle) {
          targetUsername = parsed.authorHandle;
          targetUrl = parsed.postUrl;
          const label = extractReadableText(a);
          if (label && !/^(follow|following|unfollow|like|share|comment)$/i.test(label)) {
            targetDisplayName = label;
          }
          break;
        }
      }
    }

    if (!targetDisplayName) {
      targetDisplayName =
        queryFirstNonEmptyText(scope, ['h1', 'h2 a', 'h3 a', 'strong a']) || null;
    }

    if (!targetUsername) {
      const locParsed = parseFacebookUrl(window.location?.href || '');
      if (locParsed.authorHandle) {
        targetUsername = locParsed.authorHandle;
        targetUrl = targetUrl || locParsed.postUrl;
      } else if (targetDisplayName) {
        targetUsername = targetDisplayName.replace(/\s+/g, '');
      }
    }

    if (!targetUrl && targetUsername) {
      targetUrl = /^\d{5,}$/.test(targetUsername)
        ? `https://www.facebook.com/profile.php?id=${targetUsername}`
        : `https://www.facebook.com/${targetUsername}`;
    }

    return {
      targetUsername,
      targetDisplayName,
      targetUrl,
    };
  }

  function readFacebookLoggedInAccount() {
    if (typeof document.querySelector !== 'function') {
      return { accountUsername: null, accountDisplayName: null };
    }
    const profileLink = document.querySelector(
      '[aria-label="Your profile"] a[href], a[aria-label*="your profile" i][href]'
    );
    if (!profileLink) {
      return { accountUsername: null, accountDisplayName: null };
    }
    const parsed = parseFacebookUrl(profileLink.getAttribute('href') || '');
    const displayName = extractReadableText(profileLink) || null;
    return {
      accountUsername: parsed.authorHandle || null,
      accountDisplayName: displayName,
    };
  }

  function updateFacebookAnchor(target) {
    if (resolvePlatformObserver().id !== 'facebook') return;
    if (!target || typeof target.closest !== 'function') return;
    const container = findFacebookExplicitPostContainer(target);
    if (!container) return;
    lastFacebookAnchor = {
      container,
      ts: Date.now(),
    };
  }

  const PLATFORM_OBSERVERS = [
    {
      id: 'x',
      label: 'X',
      hosts: ['x.com', 'twitter.com'],
      exactSelector:
        '[data-testid="like"], [data-testid="unlike"], [data-testid="bookmark"], [data-testid="removeBookmark"], [data-testid$="-follow"], [data-testid$="-unfollow"], [data-testid="follow"], [data-testid="unfollow"]',
      categorySelectors: {
        like: '[data-testid="unlike"], [data-testid="like"]',
        bookmark: '[data-testid="removeBookmark"], [data-testid="bookmark"]',
        follow: '[data-testid$="-unfollow"], [data-testid$="-follow"], [data-testid="unfollow"], [data-testid="follow"]',
      },
      scopeSelector: 'article[data-testid="tweet"], [data-testid="UserCell"], main',
      classifyControlState: classifyXControlState,
      readLoggedInAccount: readXLoggedInAccount,
      extractPostMetadata: extractXPostMetadata,
      extractFollowTarget: extractXFollowTarget,
      scanLikedSelector:
        '[data-testid="unlike"], [data-testid="like"], button[aria-label*="liked" i], button[aria-label*="unlike" i], [role="button"][aria-label*="liked" i], [role="button"][aria-label*="unlike" i]',
    },
    {
      id: 'bsky',
      label: 'Bluesky',
      hosts: ['bsky.app'],
      exactSelector: '[data-testid="likeBtn"], [data-testid="bookmarkBtn"], [data-testid="followBtn"]',
      categorySelectors: {
        like: '[data-testid="likeBtn"]',
        bookmark: '[data-testid="bookmarkBtn"]',
        follow: '[data-testid="followBtn"]',
      },
      scopeSelector: '[data-testid^="feedItem"], [data-testid="postThreadItem"], main',
      classifyControlState: classifyBskyControlState,
      readLoggedInAccount: () => ({ accountUsername: null, accountDisplayName: null }),
      extractPostMetadata: extractBskyPostMetadata,
      extractFollowTarget: extractBskyFollowTarget,
      scanLikedSelector: '[data-testid="likeBtn"][aria-pressed="true"]',
    },
    {
      id: 'youtube',
      label: 'YouTube',
      hosts: ['youtube.com', 'www.youtube.com'],
      exactSelector:
        'like-button-view-model button, dislike-button-view-model button, #like-button button, #dislike-button button, #subscribe-button button, yt-subscribe-button-view-model button, ytd-subscribe-button-renderer button',
      categorySelectors: {
        like: 'like-button-view-model button, #like-button button, button[aria-label*="like" i]:not([aria-label*="dislike" i])',
        dislike: 'dislike-button-view-model button, #dislike-button button, button[aria-label*="dislike" i]',
        bookmark: 'button[aria-label*="Save" i]',
        follow: '#subscribe-button button, yt-subscribe-button-view-model button, ytd-subscribe-button-renderer button',
      },
      scopeSelector:
        'ytd-comment-view-model, ytd-comment-renderer, ytd-watch-metadata, #above-the-fold, ytd-reel-player-overlay-renderer, ytd-reel-video-renderer, ytd-channel-renderer, #page-header, main',
      classifyControlState: classifyYouTubeControlState,
      readLoggedInAccount: () => ({ accountUsername: null, accountDisplayName: null }),
      extractPostMetadata: extractYouTubeMetadata,
      extractFollowTarget: extractYouTubeFollowTarget,
      scanLikedSelector: null,
    },
    {
      id: 'facebook',
      label: 'Facebook',
      hosts: ['www.facebook.com', 'web.facebook.com', 'facebook.com'],
      exactSelector:
        '[aria-label="Like"], [aria-label^="Like " i], [aria-label="Liked" i], [aria-label^="React" i], [aria-label^="Unlike" i], [aria-label^="Remove " i], [aria-label^="Undo " i], [aria-label^="Change " i][aria-label*="reaction" i], [aria-label*="reacted" i], [role="menuitem"], [aria-label*="Save" i], [aria-label*="Unsave" i], [aria-label*="Follow" i], [aria-label*="Following" i], [role="toolbar"] [role="button"]',
      categorySelectors: {
        like: '[aria-label="Like"], [aria-label^="Like " i], [aria-label="Liked" i], [aria-label^="React" i], [aria-label^="Unlike" i], [aria-label^="Remove " i], [aria-label^="Undo " i], [aria-label^="Change " i][aria-label*="reaction" i], [aria-label*="reacted" i], [aria-pressed="true"]',
        bookmark: '[aria-label*="Save" i], [aria-label*="Unsave" i], [role="menuitem"]',
        follow: '[aria-label*="Follow" i], [aria-label*="Following" i]',
      },
      scopeSelector: '[role="article"], [data-pagelet^="FeedUnit"], [data-pagelet*="FeedUnit"], [aria-posinset], [role="menu"], [role="dialog"], [role="main"], main',
      classifyControlState: classifyFacebookControlState,
      readLoggedInAccount: readFacebookLoggedInAccount,
      extractPostMetadata: extractFacebookPostMetadata,
      extractFollowTarget: extractFacebookFollowTarget,
      scanLikedSelector:
        '[aria-label^="Remove " i], [aria-label^="Undo " i], [aria-label^="Unlike" i], [aria-label^="Change " i][aria-label*="reaction" i], [aria-label*="reacted" i], [aria-pressed="true"]',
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

  let observerSuppressedUntil = 0;
  const pendingTransitions = new WeakMap();
  const pendingCommentBoxes = new WeakSet();
  const pendingFbFallbackControls = new WeakSet();
  const recentCommentSignatures = new Map();
  const recentLiveFacebookKeys = new Map();
  const recentLiveFacebookUnlikeKeys = new Map();
  const scannedCatchupKeys = new Set();
  let managedHistory = false;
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
    let ariaLabel = el.getAttribute('aria-label') || '';
    let ariaPressed = el.getAttribute('aria-pressed') || '';
    if (resolvePlatformObserver().id === 'facebook') {
      const fbContainerSelector =
        '[role="article"], [aria-posinset], [data-pagelet^="FeedUnit"], [data-pagelet*="FeedUnit"], [role="feed"], [role="main"], main, [role="dialog"]';
      const isPostContainer =
        typeof el.matches === 'function' &&
        el.matches('[role="article"], [aria-posinset], [data-pagelet^="FeedUnit"], [data-pagelet*="FeedUnit"], [role="feed"], [role="main"], main');
      if (!isPostContainer && typeof el.querySelector === 'function') {
        const nestedBtn = el.querySelector('[role="button"]');
        const nestedCount =
          nestedBtn && typeof el.querySelectorAll === 'function'
            ? el.querySelectorAll('[role="button"]').length
            : nestedBtn
              ? 1
              : 0;
        if (!nestedBtn || nestedBtn === el || nestedCount <= 2) {
          if (!ariaLabel) {
            const labelledChild = el.querySelector('[aria-label]');
            if (labelledChild) ariaLabel = labelledChild.getAttribute('aria-label') || '';
          } else if (/^(?:like|react)$/i.test(ariaLabel.trim())) {
            const activeChild = el.querySelector(
              '[aria-label^="Remove " i], [aria-label^="Undo " i], [aria-label^="Unlike" i], [aria-label^="Change " i][aria-label*="reaction" i], [aria-label*="reacted" i]'
            );
            if (activeChild) ariaLabel = activeChild.getAttribute('aria-label') || ariaLabel;
          }
          if (!ariaPressed) {
            const pressedChild = el.querySelector('[aria-pressed="true"], [aria-pressed]');
            if (pressedChild) ariaPressed = pressedChild.getAttribute('aria-pressed') || '';
          }
        } else if (!ariaPressed) {
          const pressedTrueChild = el.querySelector('[aria-pressed="true"]');
          if (pressedTrueChild) ariaPressed = 'true';
        }
      }
      if (!ariaLabel && typeof el.closest === 'function') {
        const labelAncestor = el.closest('[aria-label]');
        if (labelAncestor && !(typeof labelAncestor.matches === 'function' && labelAncestor.matches(fbContainerSelector))) {
          ariaLabel = labelAncestor.getAttribute('aria-label') || '';
        }
      }
      if (!ariaPressed && typeof el.closest === 'function') {
        const pressedAncestor = el.closest('[aria-pressed]');
        if (pressedAncestor && !(typeof pressedAncestor.matches === 'function' && pressedAncestor.matches(fbContainerSelector))) {
          ariaPressed = pressedAncestor.getAttribute('aria-pressed') || '';
        }
      }
    }
    return {
      dataTestId: el.getAttribute('data-testid') || '',
      ariaLabel: ariaLabel || globalThis.memorControlHints?.label(el) || '',
      ariaPressed,
      textContent: el.textContent || '',
    };
  }

  function findActionControl(target, adapter) {
    const rawTarget = target && target.nodeType === 3 ? target.parentElement : target;
    if (!rawTarget || !(rawTarget instanceof Element)) return null;
    if (adapter.id === 'facebook') {
      const btn =
        typeof rawTarget.closest === 'function'
          ? rawTarget.closest('button, [role="button"], [role="menuitem"]')
          : null;
      if (btn) {
        const btnSignals = readSignals(btn);
        if (btnSignals && adapter.classifyControlState(btnSignals)) {
          return btn;
        }
      }
      const exact = typeof rawTarget.closest === 'function' ? rawTarget.closest(adapter.exactSelector) : null;
      if (exact) {
        const exactSignals = readSignals(exact);
        if (exactSignals && adapter.classifyControlState(exactSignals)) {
          return exact;
        }
      }
      let cur = rawTarget;
      let steps = 0;
      while (cur && cur instanceof Element && steps < 5) {
        if (
          typeof cur.matches === 'function' &&
          cur.matches('[role="article"], [aria-posinset], [data-pagelet*="FeedUnit"], [role="feed"], [role="main"], main, [role="dialog"]')
        ) {
          break;
        }
        const curSignals = readSignals(cur);
        if (curSignals && adapter.classifyControlState(curSignals)) {
          return cur;
        }
        cur = cur.parentElement;
        steps += 1;
      }
      return exact || btn;
    }
    const exact = typeof rawTarget.closest === 'function' ? rawTarget.closest(adapter.exactSelector) : null;
    if (exact) return exact;
    return typeof rawTarget.closest === 'function' ? rawTarget.closest('button, [role="button"]') : null;
  }

  function createEventId() {
    return typeof crypto?.randomUUID === 'function'
      ? `evt_${crypto.randomUUID()}`
      : `evt_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function buildEventPayload(
    eventType,
    control,
    beforeState,
    afterState,
    customDedupeKey,
    preClickMeta
  ) {
    const adapter = resolvePlatformObserver();
    const nowIso = new Date().toISOString();
    const { accountUsername, accountDisplayName } = adapter.readLoggedInAccount();
    const isFollow = eventType === 'follow' || eventType === 'unfollow';
    const liveMeta = isFollow
      ? {
          postId: null,
          postUrl: null,
          postText: null,
          postAuthorHandle: null,
          postAuthorName: null,
          hasMedia: false,
          quotedPostUrl: null,
          targetKind: null,
          videoTitle: null,
          textDebug: null,
        }
      : adapter.extractPostMetadata(control);
    const postMeta = isFollow
      ? liveMeta
      : {
          ...liveMeta,
          postId: liveMeta.postId || preClickMeta?.postId || null,
          postUrl: liveMeta.postUrl || preClickMeta?.postUrl || null,
          postText: liveMeta.postText || preClickMeta?.postText || null,
          postAuthorHandle: liveMeta.postAuthorHandle || preClickMeta?.postAuthorHandle || null,
          postAuthorName: liveMeta.postAuthorName || preClickMeta?.postAuthorName || null,
          hasMedia: Boolean(liveMeta.hasMedia || preClickMeta?.hasMedia),
          quotedPostUrl: liveMeta.quotedPostUrl || preClickMeta?.quotedPostUrl || null,
          textDebug: liveMeta.postText
            ? liveMeta.textDebug
            : preClickMeta?.postText
              ? { ...(preClickMeta.textDebug || {}), src: `preClick:${preClickMeta.textDebug?.src || 'unknown'}` }
              : liveMeta.textDebug,
        };
    const followMeta = isFollow
      ? adapter.extractFollowTarget(control)
      : { targetUsername: null, targetDisplayName: null, targetUrl: null };

    const targetKey = isFollow
      ? (followMeta.targetUsername || 'unknown').toLowerCase()
      : postMeta.postId || 'unknown';

    const rawMetaObj = {
      platform: adapter.id,
      hasMedia: Boolean(postMeta.hasMedia),
      quotedPostUrl: postMeta.quotedPostUrl || null,
      beforeSignal: beforeState.signal,
      afterSignal: afterState.signal,
      pageUrl: window.location.href,
    };
    if (postMeta.targetKind) rawMetaObj.targetKind = postMeta.targetKind;
    if (postMeta.videoTitle) rawMetaObj.videoTitle = postMeta.videoTitle;
    if (postMeta.textDebug) rawMetaObj.textDebug = postMeta.textDebug;
    const effectiveReaction =
      (eventType === 'like' || eventType === 'unlike') && adapter.id === 'facebook'
        ? afterState?.reactionType || beforeState?.reactionType || postMeta.reactionType || 'like'
        : null;
    if (effectiveReaction) rawMetaObj.reactionType = effectiveReaction;

    return {
      id: createEventId(),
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
      rawMeta: JSON.stringify(rawMetaObj),
    };
  }

  function getFacebookPostDedupKey(postMeta) {
    if (!postMeta) return null;
    if (postMeta.postId) return `post:${postMeta.postId}`;
    if (postMeta.postUrl) return `url:${postMeta.postUrl.toLowerCase()}`;
    return null;
  }

  function wasRecentFacebookLiveEvent(eventType, postMeta) {
    const key = getFacebookPostDedupKey(postMeta);
    if (!key) return false;
    const map = eventType === 'unlike' ? recentLiveFacebookUnlikeKeys : recentLiveFacebookKeys;
    const prevTs = map.get(key);
    return Boolean(prevTs && Date.now() - prevTs < 4000);
  }

  function wasRecentFacebookLiveLike(postMeta) {
    return wasRecentFacebookLiveEvent('like', postMeta);
  }

  function markFacebookLiveEmitted(adapter, eventType, payload) {
    if (eventType === 'like' && payload.postId) {
      scannedCatchupKeys.add(`${adapter.id}:like:${payload.postId}`);
    } else if (eventType === 'bookmark' && payload.postId) {
      scannedCatchupKeys.add(`${adapter.id}:bookmark:${payload.postId}`);
    } else if (eventType === 'follow' && payload.targetUsername) {
      scannedCatchupKeys.add(`${adapter.id}:follow:${payload.targetUsername.toLowerCase()}`);
    }
    if (adapter.id === 'facebook') {
      const key = getFacebookPostDedupKey(payload);
      if (eventType === 'like') {
        if (payload.postUrl) {
          scannedCatchupKeys.add(`facebook:like:url:${payload.postUrl.toLowerCase()}`);
        }
        if (key) {
          recentLiveFacebookKeys.set(key, Date.now());
          recentLiveFacebookUnlikeKeys.delete(key);
        }
      } else if (eventType === 'unlike' && key) {
        recentLiveFacebookKeys.delete(key);
        recentLiveFacebookUnlikeKeys.set(key, Date.now());
        if (payload.postId) {
          scannedCatchupKeys.delete(`facebook:like:${payload.postId}`);
        }
        if (payload.postUrl) {
          scannedCatchupKeys.delete(`facebook:like:url:${payload.postUrl.toLowerCase()}`);
        }
      }
    }
  }

  function snapshotActiveFacebookControls(container, adapter) {
    const activeEls = new Set();
    const activePostKeys = new Set();
    if (!container || adapter.id !== 'facebook') {
      return { activeEls, activePostKeys };
    }
    const sel = adapter.categorySelectors?.like || adapter.scanLikedSelector;
    if (!sel) return { activeEls, activePostKeys };
    const list = typeof container.querySelectorAll === 'function' ? container.querySelectorAll(sel) : null;
    const items =
      list && list.length > 0
        ? Array.from(list)
        : typeof container.querySelector === 'function'
          ? [container.querySelector(sel)].filter(Boolean)
          : [];
    for (const el of items) {
      const sig = readSignals(el);
      const st = sig ? adapter.classifyControlState(sig) : null;
      if (st?.category === 'like' && st.active) {
        activeEls.add(el);
        const key = getFacebookPostDedupKey(adapter.extractPostMetadata(el));
        if (key) activePostKeys.add(key);
      }
    }
    return { activeEls, activePostKeys };
  }

  function findActiveFacebookReactionControl(container, adapter, skipEls = null, skipPostKeys = null, wantedPostKey = null) {
    if (!container) return null;
    const selector = adapter.categorySelectors?.like || adapter.scanLikedSelector;
    if (!selector) return null;
    const list =
      typeof container.querySelectorAll === 'function' ? container.querySelectorAll(selector) : null;
    const candidates =
      list && list.length > 0
        ? Array.from(list)
        : typeof container.querySelector === 'function'
          ? [container.querySelector(selector)].filter(Boolean)
          : [];
    for (const el of candidates) {
      if (skipEls && skipEls.has(el)) continue;
      const sig = readSignals(el);
      const st = sig ? adapter.classifyControlState(sig) : null;
      if (st?.category === 'like' && st.active) {
        if ((skipPostKeys && skipPostKeys.size > 0) || wantedPostKey) {
          const key = getFacebookPostDedupKey(adapter.extractPostMetadata(el));
          if (skipPostKeys && skipPostKeys.size > 0 && key && skipPostKeys.has(key)) continue;
          if (wantedPostKey && key && key !== wantedPostKey) continue;
        }
        return { el, state: st };
      }
    }
    return null;
  }

  function resolveLiveControl(control, containers, beforeState, adapter, skipEls = null) {
    if (control.isConnected !== false) {
      const sig = readSignals(control);
      const st = sig ? adapter.classifyControlState(sig) : null;
      if (!beforeState || resolveTransitionEventType(beforeState, st)) {
        return control;
      }
    }
    const selector = adapter.categorySelectors?.[beforeState.category];
    if (!selector) return control;

    let firstCandidate = null;
    for (const container of containers) {
      if (!container || container.isConnected === false) continue;
      const list =
        typeof container.querySelectorAll === 'function' ? container.querySelectorAll(selector) : null;
      const candidates =
        list && list.length > 0
          ? Array.from(list)
          : typeof container.querySelector === 'function'
            ? [container.querySelector(selector)].filter(Boolean)
            : [];
      for (const el of candidates) {
        if (skipEls && el !== control && skipEls.has(el)) continue;
        if (!firstCandidate) firstCandidate = el;
        const sig = readSignals(el);
        const st = sig ? adapter.classifyControlState(sig) : null;
        if (resolveTransitionEventType(beforeState, st)) {
          return el;
        }
      }
      if (
        adapter.id === 'facebook' &&
        beforeState.active &&
        typeof container.querySelectorAll === 'function' &&
        container !== document.body
      ) {
        const genericBtns = container.querySelectorAll('button, [role="button"]') || [];
        for (const el of genericBtns) {
          if (skipEls && el !== control && skipEls.has(el)) continue;
          const sig = readSignals(el);
          const st = sig ? adapter.classifyControlState(sig) : null;
          if (resolveTransitionEventType(beforeState, st)) {
            return el;
          }
        }
      }
    }
    return control.isConnected !== false ? control : firstCandidate || control;
  }

  function watchControlTransition(control, beforeState, adapter) {
    if (pendingTransitions.has(control)) return;

    const preClickMeta =
      beforeState.category === 'follow' ? null : adapter.extractPostMetadata(control);

    const directPostContainer =
      adapter.id === 'facebook' ? findFacebookExplicitPostContainer(control) : null;
    const validLastAnchor =
      adapter.id === 'facebook' &&
      lastFacebookAnchor?.container &&
      lastFacebookAnchor.container.isConnected !== false &&
      Date.now() - lastFacebookAnchor.ts < 15000
        ? lastFacebookAnchor.container
        : null;
    const anchorContainer = directPostContainer || validLastAnchor;

    const insideReactionDock =
      adapter.id === 'facebook' &&
      Boolean(
        control.closest?.(
          '[aria-label="Reactions" i], [aria-label*="reaction" i][role="toolbar"], [role="dialog"][aria-label*="reaction" i]'
        )
      );
    const isPortalToolbar =
      adapter.id === 'facebook' &&
      Boolean(control.closest?.('[role="toolbar"]')) &&
      (!directPostContainer || insideReactionDock);
    const outsideMainArea =
      adapter.id === 'facebook' &&
      !directPostContainer &&
      !control.closest?.('[role="main"], main');
    const isFbPortalTray =
      adapter.id === 'facebook' &&
      beforeState.category === 'like' &&
      !beforeState.active &&
      Boolean(anchorContainer) &&
      (insideReactionDock || isPortalToolbar || (outsideMainArea && Boolean(validLastAnchor)));

    const isFbPortalMenuSave =
      adapter.id === 'facebook' &&
      beforeState.category === 'bookmark' &&
      (control.getAttribute?.('role') === 'menuitem' || Boolean(control.closest?.('[role="menu"]')));

    const controlParent = control.parentElement || null;
    const controlSlot =
      control.closest?.('[role="group"], [data-visualcompletion="ignore-dynamic"]') ||
      controlParent;

    const scope =
      (isFbPortalTray && anchorContainer ? anchorContainer : null) ||
      directPostContainer ||
      control.closest(adapter.scopeSelector) ||
      (adapter.id === 'x' ? control.closest('[aria-modal="true"], [data-testid="Layer"], [role="dialog"]') : null) ||
      anchorContainer ||
      document.body ||
      control;
    const groupContainer = typeof control.closest === 'function' ? control.closest('[role="group"]') : null;

    const preSnapshot =
      adapter.id === 'facebook' && beforeState.category === 'like'
        ? snapshotActiveFacebookControls(
            directPostContainer || (isFbPortalTray ? anchorContainer : null) || scope,
            adapter
          )
        : { activeEls: null, activePostKeys: null };
    const prePostKey = getFacebookPostDedupKey(preClickMeta);
    let sawFacebookMutation = false;

    const verifyAndEmit = () => {
      if (isFbPortalTray) {
        const targetContainer = anchorContainer || scope;
        const activeMatch = findActiveFacebookReactionControl(
          targetContainer,
          adapter,
          preSnapshot.activeEls,
          preSnapshot.activePostKeys
        );
        if (activeMatch) {
          const finalAfter = {
            ...activeMatch.state,
            reactionType: beforeState.reactionType || activeMatch.state.reactionType || 'like',
            signal: `fb:portal_${beforeState.reactionType || activeMatch.state.reactionType || 'like'}`,
          };
          const payload = buildEventPayload(
            'like',
            activeMatch.el || control,
            { ...beforeState, active: false },
            finalAfter,
            undefined,
            preClickMeta
          );
          if (wasRecentFacebookLiveLike(payload)) return true;
          diagnostics.confirmedTransitions++;
          diagnostics.lastSignalAt = new Date().toISOString();
          markFacebookLiveEmitted(adapter, 'like', payload);
          sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
          return true;
        }
        if (insideReactionDock || outsideMainArea) {
          return false;
        }
      }

      if (isFbPortalMenuSave && control.isConnected === false) {
        const eventType = beforeState.active ? 'unbookmark' : 'bookmark';
        const afterState = {
          category: 'bookmark',
          active: !beforeState.active,
          signal: eventType === 'bookmark' ? 'fb:menu_saved' : 'fb:menu_unsaved',
        };
        diagnostics.confirmedTransitions++;
        diagnostics.lastSignalAt = new Date().toISOString();
        const payload = buildEventPayload(
          eventType,
          anchorContainer || control,
          beforeState,
          afterState,
          undefined,
          preClickMeta
        );
        markFacebookLiveEmitted(adapter, eventType, payload);
        sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
        return true;
      }

      const fallbackContainers =
        adapter.id === 'facebook'
          ? [controlSlot, controlParent, groupContainer, directPostContainer, scope]
          : [groupContainer, scope];
      const currentControl = resolveLiveControl(
        control,
        fallbackContainers,
        beforeState,
        adapter,
        scope === document.body && !beforeState.active ? preSnapshot.activeEls : null
      );
      const afterSignals = readSignals(currentControl);
      const afterState = afterSignals ? adapter.classifyControlState(afterSignals) : null;
      const eventType = resolveTransitionEventType(beforeState, afterState);

      if (!eventType && adapter.id === 'facebook' && beforeState.category === 'like' && !beforeState.active) {
        const sweepContainer = directPostContainer || anchorContainer || scope;
        const activeMatch = findActiveFacebookReactionControl(
          sweepContainer,
          adapter,
          preSnapshot.activeEls,
          preSnapshot.activePostKeys
        );
        if (activeMatch) {
          const payload = buildEventPayload(
            'like',
            activeMatch.el,
            beforeState,
            activeMatch.state,
            undefined,
            preClickMeta
          );
          if (wasRecentFacebookLiveLike(payload)) return true;
          diagnostics.confirmedTransitions++;
          diagnostics.lastSignalAt = new Date().toISOString();
          markFacebookLiveEmitted(adapter, 'like', payload);
          sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
          return true;
        }
      }

      if (!eventType && adapter.id === 'facebook' && beforeState.category === 'like' && beforeState.active) {
        const controlStillActive =
          control.isConnected !== false &&
          (() => {
            const sig = readSignals(control);
            const st = sig ? adapter.classifyControlState(sig) : null;
            return st?.category === 'like' && st.active;
          })();
        if (!controlStillActive && (sawFacebookMutation || control.isConnected === false)) {
          const slotScope =
            (controlSlot && controlSlot.isConnected !== false ? controlSlot : null) ||
            (groupContainer && groupContainer.isConnected !== false ? groupContainer : null) ||
            directPostContainer ||
            scope;
          const remainingActive =
            slotScope && slotScope !== document.body
              ? findActiveFacebookReactionControl(slotScope, adapter, null, null, prePostKey)
              : null;
          if (!remainingActive) {
            const inferredAfter = {
              category: 'like',
              active: false,
              reactionType: beforeState.reactionType || 'like',
              signal: 'fb:unliked_sweep',
            };
            const payload = buildEventPayload(
              'unlike',
              currentControl || directPostContainer || control,
              beforeState,
              inferredAfter,
              undefined,
              preClickMeta
            );
            if (wasRecentFacebookLiveEvent('unlike', payload)) return true;
            diagnostics.confirmedTransitions++;
            diagnostics.lastSignalAt = new Date().toISOString();
            markFacebookLiveEmitted(adapter, 'unlike', payload);
            sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
            return true;
          }
        }
      }

      if (!eventType) return false;

      const payload = buildEventPayload(
        eventType,
        currentControl,
        beforeState,
        afterState,
        undefined,
        preClickMeta
      );
      if (adapter.id === 'facebook' && (eventType === 'like' || eventType === 'unlike')) {
        if (wasRecentFacebookLiveEvent(eventType, payload)) {
          return true;
        }
      }
      diagnostics.confirmedTransitions++;
      diagnostics.lastSignalAt = new Date().toISOString();
      markFacebookLiveEmitted(adapter, eventType, payload);
      sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
      return true;
    };

    const observer = new MutationObserver(() => {
      sawFacebookMutation = true;
      if (verifyAndEmit()) {
        cleanup();
      }
    });

    const timeoutMs = adapter.id === 'facebook' ? 4000 : 2500;
    const timeoutId = window.setTimeout(() => {
      verifyAndEmit();
      cleanup();
    }, timeoutMs);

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

  function watchFacebookFallbackClick(target, adapter) {
    if (adapter.id !== 'facebook') return;
    if (!target || typeof target.closest !== 'function') return;
    const clickable = target.closest('button, [role="button"], [role="menuitem"], [tabindex="0"]');
    if (!clickable || pendingFbFallbackControls.has(clickable)) return;

    const sig = readSignals(clickable);
    const labelCheck = `${sig?.ariaLabel || ''} ${sig?.textContent || ''}`.toLowerCase();
    if (
      /\b(comment|share|send|see more|see less|hide|close|report|copy link|embed|mute|unmute|pause|play|fullscreen|write a comment|actions for)\b/i.test(
        labelCheck
      )
    ) {
      return;
    }

    const postContainer =
      findFacebookExplicitPostContainer(clickable) ||
      (lastFacebookAnchor?.container &&
      lastFacebookAnchor.container.isConnected !== false &&
      Date.now() - lastFacebookAnchor.ts < 15000
        ? lastFacebookAnchor.container
        : null) ||
      clickable.closest('[role="dialog"], [role="main"], main');
    if (!postContainer) return;

    const slotScope =
      clickable.closest?.('[role="group"], [data-visualcompletion="ignore-dynamic"]') ||
      clickable.parentElement ||
      postContainer;
    const preClickMeta = adapter.extractPostMetadata(clickable);
    const prePostKey = getFacebookPostDedupKey(preClickMeta);
    const preSnapshot = snapshotActiveFacebookControls(postContainer, adapter);
    const clickedActiveEl =
      Array.from(preSnapshot.activeEls).find(
        (el) => el === clickable || clickable.contains?.(el) || el.contains?.(clickable)
      ) || null;
    const clickedActiveSig = clickedActiveEl ? readSignals(clickedActiveEl) : null;
    const clickedActiveSt = clickedActiveSig ? adapter.classifyControlState(clickedActiveSig) : null;
    const clickedActiveReaction = clickedActiveSt?.reactionType || preClickMeta?.reactionType || 'like';
    pendingFbFallbackControls.add(clickable);
    let sawFallbackMutation = false;

    const checkSweep = () => {
      if (clickedActiveEl) {
        const stillActive =
          clickedActiveEl.isConnected !== false &&
          (() => {
            const s = readSignals(clickedActiveEl);
            const st = s ? adapter.classifyControlState(s) : null;
            return st?.category === 'like' && st.active;
          })();
        if (!stillActive && (sawFallbackMutation || clickedActiveEl.isConnected === false)) {
          const checkScope = slotScope && slotScope.isConnected !== false ? slotScope : postContainer;
          const replacementActive = findActiveFacebookReactionControl(
            checkScope,
            adapter,
            null,
            null,
            prePostKey
          );
          if (!replacementActive) {
            const reactionType = clickedActiveReaction;
            const payload = buildEventPayload(
              'unlike',
              postContainer,
              { category: 'like', active: true, reactionType, signal: 'fb:sweep_active' },
              { category: 'like', active: false, reactionType, signal: 'fb:sweep_unliked' },
              undefined,
              preClickMeta
            );
            if (wasRecentFacebookLiveEvent('unlike', payload)) return true;
            diagnostics.confirmedTransitions++;
            diagnostics.lastSignalAt = new Date().toISOString();
            markFacebookLiveEmitted(adapter, 'unlike', payload);
            sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
            return true;
          }
        }
        return false;
      }

      const activeMatch = findActiveFacebookReactionControl(
        postContainer,
        adapter,
        preSnapshot.activeEls,
        preSnapshot.activePostKeys
      );
      if (!activeMatch) return false;
      const payload = buildEventPayload(
        'like',
        activeMatch.el,
        { category: 'like', active: false, reactionType: activeMatch.state.reactionType, signal: 'fb:sweep_before' },
        activeMatch.state,
        undefined,
        preClickMeta
      );
      if (wasRecentFacebookLiveLike(payload)) return true;
      diagnostics.confirmedTransitions++;
      diagnostics.lastSignalAt = new Date().toISOString();
      markFacebookLiveEmitted(adapter, 'like', payload);
      sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
      return true;
    };

    const observer = new MutationObserver(() => {
      sawFallbackMutation = true;
      if (checkSweep()) {
        cleanup();
      }
    });

    const timeoutId = window.setTimeout(() => {
      checkSweep();
      cleanup();
    }, 3500);

    const cleanup = () => {
      observer.disconnect();
      window.clearTimeout(timeoutId);
      pendingFbFallbackControls.delete(clickable);
    };

    observer.observe(postContainer, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });
  }

  function hashSimple(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function tryWatchYouTubeCommentSubmit(target, isKeySubmit = false) {
    if (resolvePlatformObserver().id !== 'youtube') return false;
    if (!target || typeof target.closest !== 'function') return false;

    const submitControl = isKeySubmit
      ? null
      : target.closest('#submit-button button, #submit-button tp-yt-paper-button, ytd-button-renderer#submit-button button, button[aria-label="Comment"], button[aria-label="Reply"]');
    const editorEl = isKeySubmit
      ? target.closest('#contenteditable-root[contenteditable="true"], textarea')
      : null;

    if (!submitControl && !editorEl) return false;
    if (submitControl) {
      const disabled =
        submitControl.getAttribute('disabled') !== null ||
        submitControl.getAttribute('aria-disabled') === 'true';
      if (disabled) return false;
    }

    const commentBox =
      (submitControl || editorEl).closest('ytd-commentbox, yt-commentbox, ytd-comment-dialog-renderer') ||
      (submitControl || editorEl).parentElement;
    if (!commentBox || pendingCommentBoxes.has(commentBox)) return false;

    const inputNode =
      editorEl ||
      (typeof commentBox.querySelector === 'function'
        ? commentBox.querySelector('#contenteditable-root, textarea')
        : null);
    const commentText = extractReadableText(inputNode);
    if (!commentText) return false;

    const videoMeta = extractYouTubeVideoSummary(commentBox);
    const isReply = Boolean(commentBox.closest?.('ytd-comment-replies-renderer, #replies'));
    const sigKey = `${videoMeta.postId || 'page'}:${hashSimple(commentText)}`;
    const prevTs = recentCommentSignatures.get(sigKey);
    if (prevTs && Date.now() - prevTs < 5000) return true;

    pendingCommentBoxes.add(commentBox);
    const scope =
      commentBox.closest?.('ytd-comments, ytd-engagement-panel-section-list-renderer, #comments') ||
      commentBox;

    const confirmSubmission = () => {
      const stillConnected = inputNode && inputNode.isConnected !== false;
      const remaining = stillConnected ? extractReadableText(inputNode) : '';
      if (stillConnected && remaining.length > 0 && commentBox.isConnected !== false) {
        return false;
      }

      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      recentCommentSignatures.set(sigKey, now);
      diagnostics.confirmedTransitions++;
      diagnostics.lastSignalAt = nowIso;

      const payload = {
        id: createEventId(),
        platform: 'youtube',
        eventType: 'comment',
        sourceOrigin: 'live_extension',
        accountUsername: null,
        accountDisplayName: null,
        postId: videoMeta.postId,
        postUrl: videoMeta.postUrl,
        postText: commentText,
        postAuthorHandle: videoMeta.postAuthorHandle,
        postAuthorName: videoMeta.postAuthorName,
        targetUsername: null,
        targetDisplayName: null,
        targetUrl: null,
        activityAt: nowIso,
        capturedAt: nowIso,
        sourceBrowser: detectBrowserName(navigator.userAgent),
        dedupeKey: `live:youtube:comment:${videoMeta.postId || 'unknown'}:${hashSimple(commentText)}:${Math.floor(now / 2000)}`,
        rawMeta: JSON.stringify({
          platform: 'youtube',
          targetKind: 'comment',
          isReply,
          videoTitle: videoMeta.videoTitle,
          beforeSignal: 'yt:comment_submit',
          afterSignal: 'yt:commented',
          pageUrl: window.location.href,
        }),
      };

      sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
      return true;
    };

    const observer = new MutationObserver(() => {
      if (confirmSubmission()) {
        cleanup();
      }
    });

    const timeoutId = window.setTimeout(() => {
      confirmSubmission();
      cleanup();
    }, 3000);

    const cleanup = () => {
      observer.disconnect();
      window.clearTimeout(timeoutId);
      pendingCommentBoxes.delete(commentBox);
    };

    observer.observe(scope, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });
    return true;
  }

  function cleanEditableText(raw) {
    return String(raw || '')
      .replace(/[\u200B-\u200D\uFEFF\u2060]/g, '')
      .replace(/\u00A0/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function findFacebookCommentBoxAndInput(triggerEl, explicitEditor) {
    const FB_COMMENT_INPUT_SELECTOR =
      '[contenteditable="true"][role="textbox"], [contenteditable="plaintext-only"][role="textbox"], [contenteditable=""][role="textbox"], [data-lexical-editor="true"], [role="textbox"][aria-label*="comment" i], [role="textbox"][aria-label*="reply" i], [aria-label*="comment" i][contenteditable="true"], [aria-label*="reply" i][contenteditable="true"], [aria-label*="comment" i][contenteditable="plaintext-only"], [aria-label*="reply" i][contenteditable="plaintext-only"]';
    const FB_STOP_CONTAINER_SELECTOR =
      '[role="article"], [data-pagelet^="FeedUnit"], [data-pagelet*="FeedUnit"], [aria-posinset], [role="dialog"], [role="main"], main';
    const FB_COMPOSER_SUBMIT_SELECTOR =
      '#focused-state-composer-submit, [aria-label="Comment"][role="button"], [aria-label="Send"][role="button"], [aria-label="Reply"][role="button"], [aria-label="Post"][role="button"], button[aria-label="Comment"], button[aria-label="Send"], button[aria-label="Reply"]';

    const directForm =
      triggerEl.closest?.('form, [role="form"]') || null;
    if (directForm) {
      const foundInput =
        explicitEditor ||
        (typeof directForm.querySelector === 'function'
          ? directForm.querySelector(FB_COMMENT_INPUT_SELECTOR) ||
            directForm.querySelector('[contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]')
          : null);
      if (foundInput) {
        return { commentBox: directForm, inputNode: foundInput };
      }
    }

    let cur = triggerEl.parentElement || null;
    let steps = 0;
    while (cur && cur instanceof Element && steps < 7) {
      if (typeof cur.matches === 'function' && cur.matches(FB_STOP_CONTAINER_SELECTOR)) {
        break;
      }
      if (explicitEditor) {
        if (typeof cur.querySelector === 'function' && cur.querySelector(FB_COMPOSER_SUBMIT_SELECTOR)) {
          return { commentBox: cur, inputNode: explicitEditor };
        }
      } else if (typeof cur.querySelector === 'function') {
        const foundInput =
          cur.querySelector(FB_COMMENT_INPUT_SELECTOR) ||
          cur.querySelector('[contenteditable="true"][role="textbox"], [contenteditable="plaintext-only"][role="textbox"]');
        if (foundInput) {
          return { commentBox: cur, inputNode: foundInput };
        }
      }
      cur = cur.parentElement;
      steps += 1;
    }

    const isExplicitComposerSubmit = Boolean(triggerEl.closest?.('#focused-state-composer-submit'));
    const fallbackBox =
      (explicitEditor || isExplicitComposerSubmit
        ? triggerEl.closest?.('[role="article"], [aria-posinset], [role="dialog"]')
        : triggerEl.closest?.('[role="dialog"]')) ||
      triggerEl.parentElement ||
      triggerEl;
    const fallbackInput =
      explicitEditor ||
      (fallbackBox && typeof fallbackBox.querySelector === 'function'
        ? fallbackBox.querySelector(FB_COMMENT_INPUT_SELECTOR)
        : null);
    return { commentBox: fallbackBox, inputNode: fallbackInput };
  }

  function tryWatchFacebookCommentSubmit(target, isKeySubmit = false) {
    if (resolvePlatformObserver().id !== 'facebook') return false;
    if (!target || typeof target.closest !== 'function') return false;

    const FB_COMMENT_INPUT_SELECTOR =
      '[contenteditable="true"][role="textbox"], [contenteditable="plaintext-only"][role="textbox"], [contenteditable=""][role="textbox"], [data-lexical-editor="true"], [role="textbox"][aria-label*="comment" i], [role="textbox"][aria-label*="reply" i], [aria-label*="comment" i][contenteditable="true"], [aria-label*="reply" i][contenteditable="true"], [aria-label*="comment" i][contenteditable="plaintext-only"], [aria-label*="reply" i][contenteditable="plaintext-only"]';
    const FB_SUBMIT_SELECTOR =
      '#focused-state-composer-submit [role="button"], #focused-state-composer-submit button, #focused-state-composer-submit, [aria-label="Comment"][role="button"], [aria-label="Send"][role="button"], [aria-label="Reply"][role="button"], [aria-label="Post"][role="button"], [aria-label="Submit"][role="button"], button[aria-label="Comment"], button[aria-label="Send"], button[aria-label="Reply"], button[aria-label="Post"], button[aria-label="Submit"]';

    let submitControl = null;
    if (!isKeySubmit) {
      submitControl = target.closest(FB_SUBMIT_SELECTOR);
      if (!submitControl) {
        const labelledBtn = target.closest('[role="button"], button');
        const btnAria = String(
          labelledBtn?.getAttribute?.('aria-label') ||
            labelledBtn?.querySelector?.('[aria-label]')?.getAttribute?.('aria-label') ||
            ''
        )
          .trim()
          .toLowerCase();
        if (/^(?:comment|send|reply|post|submit)$/.test(btnAria)) {
          submitControl = labelledBtn;
        }
      }
    }

    let editorEl = null;
    if (isKeySubmit) {
      editorEl = target.closest(FB_COMMENT_INPUT_SELECTOR);
      if (!editorEl && target.isContentEditable) {
        let root = target;
        while (root.parentElement && root.parentElement.isContentEditable) {
          root = root.parentElement;
        }
        editorEl = root;
      }
      if (editorEl) {
        const edLabel = `${editorEl.getAttribute?.('aria-label') || ''} ${editorEl.getAttribute?.('aria-placeholder') || ''}`
          .trim()
          .toLowerCase();
        if (/what's on your mind|create (?:a )?post|write something/.test(edLabel)) {
          return false;
        }
        const isExplicitCommentField = /\b(?:comment|reply)\b/.test(edLabel);
        const inFormOrPost = Boolean(
          editorEl.closest?.('form, [role="form"]') || findFacebookExplicitPostContainer(editorEl)
        );
        if (!isExplicitCommentField && !inFormOrPost) {
          return false;
        }
      }
    }

    if (!submitControl && !editorEl) return false;
    if (submitControl) {
      const disabledNode =
        submitControl.getAttribute?.('disabled') !== null ||
        submitControl.getAttribute?.('aria-disabled') === 'true' ||
        submitControl.querySelector?.('[aria-disabled="true"]');
      if (disabledNode) return false;
    }

    const { commentBox, inputNode } = findFacebookCommentBoxAndInput(submitControl || editorEl, editorEl);
    if (!commentBox) return false;
    if (pendingCommentBoxes.has(commentBox)) return true;

    const commentText = cleanEditableText(extractReadableText(inputNode));
    if (!commentText) return false;

    const postMeta = extractFacebookPostMetadata(commentBox);
    const targetKey = postMeta.postId || postMeta.postUrl || 'post';
    const sigKey = `fb:${targetKey}:${hashSimple(commentText)}`;
    const prevTs = recentCommentSignatures.get(sigKey);
    if (prevTs && Date.now() - prevTs < 5000) return true;

    pendingCommentBoxes.add(commentBox);
    const scope =
      findFacebookExplicitPostContainer(commentBox) ||
      commentBox.closest?.('[role="article"], [aria-posinset], [role="dialog"], [role="main"], main') ||
      commentBox.parentElement ||
      commentBox;
    const { accountUsername, accountDisplayName } = readFacebookLoggedInAccount();

    const confirmSubmission = () => {
      const stillConnected = inputNode && inputNode.isConnected !== false;
      let remaining = stillConnected ? cleanEditableText(extractReadableText(inputNode)) : '';
      if (remaining) {
        const placeholder = String(inputNode.getAttribute?.('aria-placeholder') || '')
          .trim()
          .toLowerCase();
        const remLower = remaining.toLowerCase();
        if (
          (placeholder && remLower === placeholder) ||
          /^(?:write a (?:public )?(?:comment|reply)|comment as\b|reply to\b)/i.test(remaining)
        ) {
          remaining = '';
        }
      }
      if (stillConnected && remaining.length > 0 && commentBox.isConnected !== false) {
        return false;
      }

      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      recentCommentSignatures.set(sigKey, now);
      diagnostics.confirmedTransitions++;
      diagnostics.lastSignalAt = nowIso;

      const payload = {
        id: createEventId(),
        platform: 'facebook',
        eventType: 'comment',
        sourceOrigin: 'live_extension',
        accountUsername,
        accountDisplayName,
        postId: postMeta.postId,
        postUrl: postMeta.postUrl,
        postText: commentText,
        postAuthorHandle: postMeta.postAuthorHandle,
        postAuthorName: postMeta.postAuthorName,
        targetUsername: null,
        targetDisplayName: null,
        targetUrl: null,
        activityAt: nowIso,
        capturedAt: nowIso,
        sourceBrowser: detectBrowserName(navigator.userAgent),
        dedupeKey: `live:facebook:comment:${postMeta.postId || hashSimple(String(targetKey))}:${hashSimple(commentText)}:${Math.floor(now / 2000)}`,
        rawMeta: JSON.stringify({
          platform: 'facebook',
          targetKind: 'comment',
          beforeSignal: 'fb:comment_submit',
          afterSignal: 'fb:commented',
          pageUrl: window.location.href,
        }),
      };

      sendMessageWithRetry({ type: 'XAL_RECORD_EVENT', event: payload });
      return true;
    };

    const observer = new MutationObserver(() => {
      if (confirmSubmission()) {
        cleanup();
      }
    });

    const timeoutId = window.setTimeout(() => {
      confirmSubmission();
      cleanup();
    }, 4500);

    const cleanup = () => {
      observer.disconnect();
      window.clearTimeout(timeoutId);
      pendingCommentBoxes.delete(commentBox);
    };

    observer.observe(scope, {
      attributes: true,
      childList: true,
      subtree: true,
      characterData: true,
    });
    return true;
  }

  function handlePreAction(event) {
    if (Date.now() < observerSuppressedUntil) return;
    const target = event?.target?.nodeType === 3 ? event.target.parentElement : event?.target;
    if (!target) return;
    const adapter = resolvePlatformObserver();
    if (adapter.id === 'facebook') {
      updateFacebookAnchor(target);
      if (tryWatchFacebookCommentSubmit(target, false)) {
        return;
      }
    }
    if (adapter.id === 'youtube' && tryWatchYouTubeCommentSubmit(target, false)) {
      return;
    }
    const hinted = globalThis.memorControlHints?.remember(event);
    const control = findActionControl(target, adapter) || hinted;
    if (!control) {
      if (adapter.id === 'facebook') {
        watchFacebookFallbackClick(target, adapter);
      }
      return;
    }
    if (pendingTransitions.has(control)) return;
    const signals = readSignals(control);
    const state = signals ? adapter.classifyControlState(signals) : null;
    if (!state) {
      if (adapter.id === 'facebook') {
        watchFacebookFallbackClick(target, adapter);
      } else if (control.closest('article[data-testid="tweet"]')) {
        diagnostics.unclassifiedButtonClicks++;
      }
      return;
    }
    diagnostics.actionButtonsClassified++;
    watchControlTransition(control, state, adapter);
  }

  function detectCatchupPageKind() {
    const adapter = resolvePlatformObserver();
    const path = (window.location?.pathname || '').toLowerCase();
    if (adapter.id === 'facebook') {
      if (/^\/saved(?:$|\/)/i.test(path)) return 'saved';
      if (/^\/(?:following|pages)(?:$|\/)/i.test(path)) return 'following';
      if (/^\/allactivity(?:$|\/)/i.test(path) || /\/allactivity(?:$|\/)/i.test(path)) return 'activity';
      return null;
    }
    if (adapter.id !== 'x') return null;
    if (/^\/i\/bookmarks(?:$|\/)/i.test(path)) {
      return 'bookmarks';
    }
    const likesMatch = /^\/([a-z0-9_]{1,30})\/likes(?:$|\/)/i.exec(path);
    if (likesMatch) {
      const { accountUsername } = readXLoggedInAccount();
      if (!accountUsername || accountUsername.toLowerCase() === likesMatch[1]) {
        return 'likes';
      }
      return null;
    }
    const followingMatch = /^\/([a-z0-9_]{1,30})\/following(?:$|\/)/i.exec(path);
    if (followingMatch) {
      const { accountUsername } = readXLoggedInAccount();
      if (!accountUsername || accountUsername.toLowerCase() === followingMatch[1]) {
        return 'following';
      }
      return null;
    }
    return null;
  }

  function scanVisibleCatchupItems(options = {}) {
    const likesOnly = Boolean(options?.likesOnly);
    if (typeof document.querySelectorAll !== 'function') {
      return { found: 0, likes: 0, bookmarks: 0, follows: 0, pageKind: null };
    }
    const adapter = resolvePlatformObserver();
    const pageKind = detectCatchupPageKind();
    const events = [];
    let likes = 0;
    let bookmarks = 0;
    let follows = 0;

    if (adapter.scanLikedSelector && (!options.managed || pageKind === 'likes')) {
      const unlikeBtns = document.querySelectorAll(adapter.scanLikedSelector) || [];
      for (const btn of unlikeBtns) {
        if (adapter.id === 'x' && !btn.closest('article, [role="article"]')) continue;
        const signals = readSignals(btn);
        const state = signals ? adapter.classifyControlState(signals) : null;
        if (state?.category !== 'like' || !state.active) continue;
        const postMeta = adapter.extractPostMetadata(btn);
        const dedupeTarget =
          postMeta.postId ||
          (adapter.id === 'facebook' && postMeta.postUrl ? `url:${postMeta.postUrl.toLowerCase()}` : null);
        const cacheKey = `${adapter.id}:like:${dedupeTarget}`;
        if (!dedupeTarget || (!options.managed && scannedCatchupKeys.has(cacheKey))) continue;
        if (!options.managed) scannedCatchupKeys.add(cacheKey);
        diagnostics.confirmedTransitions++;
        diagnostics.lastSignalAt = new Date().toISOString();
        likes += 1;
        events.push(
          buildEventPayload(
            'like',
            btn,
            { signal: 'scan:unlike', reactionType: state.reactionType },
            { signal: `${adapter.id}:liked`, reactionType: state.reactionType },
            postMeta.postId
              ? `sync:${adapter.id}:like:post:${postMeta.postId}`
              : `sync:${adapter.id}:like:url:${hashSimple(postMeta.postUrl || '')}`
          )
        );
      }
    }

    if (!likesOnly && adapter.id === 'facebook') {
      const savedControls =
        document.querySelectorAll('[aria-label*="Unsave" i], [aria-label*="Remove from saved" i]') || [];
      for (const btn of savedControls) {
        const postMeta = extractFacebookPostMetadata(btn);
        const dedupeTarget =
          postMeta.postId || (postMeta.postUrl ? `url:${postMeta.postUrl.toLowerCase()}` : null);
        const cacheKey = `facebook:bookmark:${dedupeTarget}`;
        if (!dedupeTarget || (!options.managed && scannedCatchupKeys.has(cacheKey))) continue;
        if (!options.managed) scannedCatchupKeys.add(cacheKey);
        diagnostics.confirmedTransitions++;
        diagnostics.lastSignalAt = new Date().toISOString();
        bookmarks += 1;
        events.push(
          buildEventPayload(
            'bookmark',
            btn,
            { signal: 'scan:unsave' },
            { signal: 'fb:saved' },
            postMeta.postId
              ? `sync:facebook:bookmark:post:${postMeta.postId}`
              : `sync:facebook:bookmark:url:${hashSimple(postMeta.postUrl || '')}`
          )
        );
      }

      if (pageKind === 'saved') {
        const savedLinks = document.querySelectorAll('a[href*="/posts/"], a[href*="/reel/"], a[href*="/watch/"], a[href*="story_fbid="], a[href*="fbid="], a[href*="/photos/"]') || [];
        for (const a of savedLinks) {
          const parsed = parseFacebookUrl(a.getAttribute?.('href') || '');
          const dedupeTarget =
            parsed.postId || (parsed.postUrl ? `url:${parsed.postUrl.toLowerCase()}` : null);
          const cacheKey = `facebook:bookmark:${dedupeTarget}`;
          if (!dedupeTarget || (!options.managed && scannedCatchupKeys.has(cacheKey))) continue;
          if (!options.managed) scannedCatchupKeys.add(cacheKey);
          diagnostics.confirmedTransitions++;
          diagnostics.lastSignalAt = new Date().toISOString();
          bookmarks += 1;
          events.push(
            buildEventPayload(
              'bookmark',
              a,
              { signal: 'scan:saved_list' },
              { signal: 'fb:saved' },
              parsed.postId
                ? `sync:facebook:bookmark:post:${parsed.postId}`
                : `sync:facebook:bookmark:url:${hashSimple(parsed.postUrl || '')}`
            )
          );
        }
      }

      const followingControls =
        document.querySelectorAll('[aria-label^="Following" i], [aria-label^="Unfollow" i]') || [];
      for (const btn of followingControls) {
        const signals = readSignals(btn);
        const state = signals ? classifyFacebookControlState(signals) : null;
        if (state?.category !== 'follow' || !state.active) continue;
        const target = extractFacebookFollowTarget(btn);
        const handleLower = (target?.targetUsername || '').trim().toLowerCase();
        const cacheKey = `facebook:follow:${handleLower}`;
        if (!handleLower || (!options.managed && scannedCatchupKeys.has(cacheKey))) continue;
        if (!options.managed) scannedCatchupKeys.add(cacheKey);
        diagnostics.confirmedTransitions++;
        diagnostics.lastSignalAt = new Date().toISOString();
        follows += 1;
        events.push(
          buildEventPayload(
            'follow',
            btn,
            { signal: 'scan:unfollow' },
            { signal: 'fb:following' },
            `sync:facebook:follow:user:${handleLower}`
          )
        );
      }
    }

    if (!likesOnly && adapter.id === 'x') {
      const removeBookmarkBtns =
        document.querySelectorAll('article[data-testid="tweet"] [data-testid="removeBookmark"]') || [];
      for (const btn of options.managed && pageKind !== 'bookmarks' ? [] : removeBookmarkBtns) {
        const postMeta = adapter.extractPostMetadata(btn);
        const cacheKey = `x:bookmark:${postMeta.postId}`;
        if (!postMeta.postId || (!options.managed && scannedCatchupKeys.has(cacheKey))) continue;
        if (!options.managed) scannedCatchupKeys.add(cacheKey);
        diagnostics.confirmedTransitions++;
        diagnostics.lastSignalAt = new Date().toISOString();
        bookmarks += 1;
        events.push(
          buildEventPayload(
            'bookmark',
            btn,
            { signal: 'scan:removeBookmark' },
            { signal: 'x:bookmarked' },
            `sync:x:bookmark:post:${postMeta.postId}`
          )
        );
      }

      const followingBtns =
        document.querySelectorAll(
          '[data-testid="UserCell"] [data-testid$="-unfollow"], [data-testid="UserCell"] [data-testid="unfollow"]'
        ) || [];
      for (const btn of options.managed && pageKind !== 'following' ? [] : followingBtns) {
        const target = extractXFollowTarget(btn);
        const handleLower = (target?.targetUsername || '').trim().toLowerCase();
        const cacheKey = `x:follow:${handleLower}`;
        if (!handleLower || (!options.managed && scannedCatchupKeys.has(cacheKey))) continue;
        if (!options.managed) scannedCatchupKeys.add(cacheKey);
        diagnostics.confirmedTransitions++;
        diagnostics.lastSignalAt = new Date().toISOString();
        follows += 1;
        events.push(
          buildEventPayload(
            'follow',
            btn,
            { signal: 'scan:unfollow' },
            { signal: 'x:following' },
            `sync:x:follow:user:${handleLower}`
          )
        );
      }
    }

    if (!options.managed && events.length > 0) {
      sendMessageWithRetry({ type: 'XAL_RECORD_BATCH', events });
    }
    return { found: events.length, likes, bookmarks, follows, pageKind, ...(options.managed ? { events } : {}) };
  }

  function scanVisibleLikedPosts() {
    const res = scanVisibleCatchupItems({ likesOnly: true });
    return { found: res.found };
  }

  let catchupScanTimer = null;
  function scheduleCatchupPageScan() {
    if (managedHistory || !detectCatchupPageKind()) return;
    if (catchupScanTimer) return;
    catchupScanTimer = window.setTimeout(() => {
      catchupScanTimer = null;
      if (!managedHistory) scanVisibleCatchupItems();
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

  const onPointerOver = (e) => {
    if (resolvePlatformObserver().id === 'facebook') {
      updateFacebookAnchor(e.target);
    }
  };

  const onKeyDown = (e) => {
    const rawTarget = e.target;
    const target = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    const isEditable =
      Boolean(target?.isContentEditable) ||
      Boolean(
        target &&
          typeof target.closest === 'function' &&
          target.closest(
            'input, textarea, [contenteditable="true"], [contenteditable="plaintext-only"], [contenteditable=""], [role="textbox"], [data-lexical-editor="true"]'
          )
      );
    const platformId = resolvePlatformObserver().id;
    if (isEditable && (e.ctrlKey || e.metaKey) && e.key === 'Enter' && platformId === 'youtube') {
      tryWatchYouTubeCommentSubmit(target, true);
      return;
    }
    if (isEditable && !e.shiftKey && e.key === 'Enter' && platformId === 'facebook') {
      tryWatchFacebookCommentSubmit(target, true);
      return;
    }
    if (!isEditable && (e.key === 'l' || e.key === 'L') && platformId === 'x') {
      const focusedArticle = document.activeElement?.closest?.('article[data-testid="tweet"], article, [role="article"]');
      const likeBtn = focusedArticle?.querySelector?.('[data-testid="like"], [data-testid="unlike"]');
      if (likeBtn) {
        handlePreAction({ target: likeBtn });
      }
      return;
    }
    if (e.key === 'Enter' || e.key === ' ') {
      handlePreAction(e);
    }
  };

  document.addEventListener('pointerover', onPointerOver, true);
  document.addEventListener('pointerdown', handlePreAction, true);
  document.addEventListener('click', handlePreAction, true);
  document.addEventListener('keydown', onKeyDown, true);

  const onPopState = () => {
    emitDiagnosticsHello('XAL_HELLO');
    scheduleCatchupPageScan();
  };
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('scroll', scheduleCatchupPageScan, { passive: true });
    window.addEventListener('popstate', onPopState);
  }

  const onVisibilityChange = () => {
    if (!document.hidden) {
      emitDiagnosticsHello('XAL_HELLO');
      scheduleCatchupPageScan();
    }
  };
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  function normalizeRebuildHandle(raw) {
    return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
  }

  function readRebuildSignals(el) {
    if (!el || typeof el.getAttribute !== 'function') return null;
    return {
      dataTestId: el.getAttribute('data-testid') || '',
      ariaLabel: el.getAttribute('aria-label') || '',
      ariaPressed: el.getAttribute('aria-pressed') || '',
      textContent: el.textContent || '',
    };
  }

  function getLowerPageText(scope) {
    const el = scope || document.body || document.documentElement;
    if (!el) return '';
    return String(el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function detectXSafetyIssue() {
    const path = String(window.location?.pathname || '').toLowerCase();
    if (path.startsWith('/i/flow/login') || path === '/login' || path.startsWith('/login/')) {
      return 'logged_out';
    }
    if (
      typeof document.querySelector === 'function' &&
      document.querySelector('iframe[src*="arkose"], iframe[src*="captcha"], [data-testid="ArkoseEnforcement"]')
    ) {
      return 'verification_required';
    }

    const bodyText = getLowerPageText(document.body);
    if (!bodyText) return null;

    if (
      bodyText.includes('rate limit exceeded') ||
      bodyText.includes('too many requests') ||
      bodyText.includes('you have reached your daily limit') ||
      bodyText.includes('wait a few minutes before you try again')
    ) {
      return 'rate_limit';
    }
    if (
      bodyText.includes('this request looks like it might be automated') ||
      bodyText.includes('automated behavior') ||
      bodyText.includes('protect our users from spam')
    ) {
      return 'automated_warning';
    }
    if (
      bodyText.includes('caution: your account has been temporarily locked') ||
      bodyText.includes('your account has been locked') ||
      (path.startsWith('/account/') && bodyText.includes('your account is suspended'))
    ) {
      return 'account_locked';
    }
    if (
      bodyText.includes('verify your phone') ||
      bodyText.includes('confirm your email') ||
      bodyText.includes('unusual login activity') ||
      bodyText.includes('authenticate your account') ||
      bodyText.includes('verify you are human') ||
      bodyText.includes('are you a robot')
    ) {
      return 'verification_required';
    }
    if (bodyText.includes('you are unable to follow more people at this time')) {
      return 'ratio_limit';
    }
    const { accountUsername } = readXLoggedInAccount();
    if (
      !accountUsername &&
      bodyText.includes('sign in to x') &&
      bodyText.includes('create account') &&
      typeof document.querySelector === 'function' &&
      document.querySelector('a[href*="/login"], [data-testid="loginButton"]')
    ) {
      return 'logged_out';
    }
    return null;
  }

  function detectXUnavailableTarget(actionType) {
    const primary =
      (typeof document.querySelector === 'function' &&
        document.querySelector('[data-testid="primaryColumn"], main')) ||
      document.body;
    const text = getLowerPageText(primary);
    if (!text) return null;

    if (
      text.includes("hmm...this page doesn't exist") ||
      text.includes('hmm...this page doesn’t exist') ||
      text.includes("this page doesn't exist") ||
      text.includes('this page doesn’t exist')
    ) {
      return 'Page does not exist.';
    }
    if (actionType === 'follow') {
      if (text.includes("this account doesn't exist") || text.includes('this account doesn’t exist')) {
        return 'Account does not exist.';
      }
      if (text.includes('account suspended')) {
        return 'Account is suspended.';
      }
      return null;
    }
    if (text.includes('this post was deleted')) return 'Post was deleted.';
    if (text.includes('this post is unavailable')) return 'Post is unavailable.';
    if (text.includes('this post is from a suspended account')) return 'Post author account is suspended.';
    if (text.includes("you're unable to view this post") || text.includes('you’re unable to view this post')) {
      return 'Unable to view this post.';
    }
    if (text.includes('these posts are protected')) return 'Author posts are protected.';
    return null;
  }

  function isInsideRecommendationChrome(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest(
        '[data-testid="UserCell"], aside, [data-testid="sidebarColumn"], [aria-label*="Who to follow"]'
      )
    );
  }

  function findXRebuildControl(actionType, postId) {
    const primary =
      (typeof document.querySelector === 'function' &&
        document.querySelector('[data-testid="primaryColumn"], main')) ||
      document;

    if (actionType === 'follow') {
      const selector =
        '[data-testid$="-follow"], [data-testid$="-unfollow"], [data-testid="follow"], [data-testid="unfollow"]';
      const nodes =
        typeof primary.querySelectorAll === 'function' ? primary.querySelectorAll(selector) : [];
      for (const el of nodes) {
        if (isInsideRecommendationChrome(el)) continue;
        const signals = readRebuildSignals(el);
        const state = signals ? classifyXControlState(signals) : null;
        if (state && state.category === 'follow') {
          return { el, applied: Boolean(state.active), signal: state.signal };
        }
      }
      return null;
    }

    const wantedId = String(postId || '').trim();
    const articles =
      typeof primary.querySelectorAll === 'function'
        ? Array.from(primary.querySelectorAll('article[data-testid="tweet"], article, [role="article"]'))
        : [];
    let targetArticle = null;
    if (wantedId) {
      for (const art of articles) {
        if (typeof art.querySelector === 'function' && art.querySelector(`a[href*="/status/${wantedId}"]`)) {
          targetArticle = art;
          break;
        }
        const meta = extractXPostMetadataFromArticle(art, wantedId);
        if (meta?.postId === wantedId) {
          targetArticle = art;
          break;
        }
      }
    }
    if (!targetArticle && articles.length > 0) {
      const urlInfo = parseXStatusUrl(window.location?.pathname || '');
      if (!wantedId || urlInfo.postId === wantedId) {
        targetArticle = articles[0];
      }
    }
    if (!targetArticle || typeof targetArticle.querySelectorAll !== 'function') {
      return null;
    }

    const selector =
      actionType === 'bookmark'
        ? '[data-testid="bookmark"], [data-testid="removeBookmark"]'
        : '[data-testid="like"], [data-testid="unlike"]';
    const buttons = targetArticle.querySelectorAll(selector);
    for (const el of buttons) {
      const signals = readRebuildSignals(el);
      const state = signals ? classifyXControlState(signals) : null;
      if (state && state.category === actionType) {
        return { el, applied: Boolean(state.active), signal: state.signal };
      }
    }
    return null;
  }

  const rebuildWait = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms));

  async function readRestorationAccount(platform) {
    const adapter = resolvePlatformObserver();
    if (adapter.id !== platform) return { handle: null, safetyIssue: 'account_mismatch' };
    if (platform === 'x') return readXAccountForRebuild();
    const safetyIssue = otherRestorationSafety();
    if (safetyIssue) return { handle: null, safetyIssue };
    if (platform === 'bsky') {
      const profile = Array.from(document.querySelectorAll('a[href^="/profile/"]')).find((link) =>
        link.getAttribute('data-testid') === 'profileTab' ||
        /^(?:my )?profile$/i.test(link.getAttribute('aria-label') || '') ||
        (link.closest('nav') && /^profile$/i.test(link.textContent?.trim() || '')));
      const handle = /^\/profile\/([^/?#]+)/.exec(profile?.getAttribute('href') || '')?.[1];
      return { handle: handle || null };
    }
    if (platform === 'youtube') {
      const channelHandle = () => document.querySelector('ytd-active-account-header-renderer #channel-handle')?.textContent?.trim();
      let handle = channelHandle();
      const avatar = document.querySelector('ytd-masthead #avatar-btn');
      if (!handle && avatar) {
        avatar.click();
        for (let attempt = 0; attempt < 12 && !handle; attempt++) {
          await rebuildWait(150);
          handle = channelHandle();
        }
        avatar.click();
      }
      return { handle: handle || null };
    }
    return { handle: adapter.readLoggedInAccount().accountUsername };
  }

  function otherRestorationSafety() {
    if (document.querySelector('iframe[src*="captcha"], iframe[src*="challenge"], input[name="captcha"]')) {
      return 'verification_required';
    }
    if (/\/(?:login|checkpoint|signin)(?:\/|$)/i.test(window.location.pathname) ||
        window.location.hostname === 'accounts.google.com') return 'logged_out';
    const notice = Array.from(document.querySelectorAll('[role="alert"], [role="alertdialog"], [role="dialog"]'))
      .map((node) => node.textContent || '').join(' ');
    if (/too many requests|rate limit|temporarily blocked|try again later/i.test(notice)) return 'rate_limit';
    if (/verify (?:your identity|your account|you are human)|security check/i.test(notice)) return 'verification_required';
    return null;
  }

  function genericRestorationControl(adapter, message) {
    const { actionType, postId } = message;
    const selector = adapter.categorySelectors[actionType];
    if (!selector) return null;
    const scope = document.querySelector('main, [role="main"]') || document;
    for (const node of scope.querySelectorAll(selector)) {
      if (node.closest('aside, ytd-watch-next-secondary-results-renderer, ytd-comments, [aria-label="Suggested for you"]')) continue;
      const signals = readSignals(node);
      const state = signals && adapter.classifyControlState(signals);
      if (state?.category !== actionType) continue;
      if (adapter.id === 'bsky' && actionType !== 'follow') {
        const post = node.closest('[data-testid^="feedItem"], [data-testid="postThreadItem"], article');
        if (!post) continue;
        const anchor = Array.from(post.querySelectorAll('a[href*="/post/"]')).find((link) =>
          parseBskyPostUrl(link.getAttribute('href')).postId === postId);
        if (!anchor && (!post.matches('[data-testid="postThreadItem"]') ||
          parseBskyPostUrl(window.location.pathname).postId !== postId)) continue;
      }
      if (adapter.id === 'facebook' && actionType !== 'follow') {
        const meta = adapter.extractPostMetadata(node);
        if (postId ? meta.postId !== postId : meta.postUrl !== message.targetUrl) continue;
      }
      if (adapter.id === 'youtube' && actionType !== 'follow' && parseYouTubeUrlInfo().postId !== postId) continue;
      return { el: node, applied: state.active };
    }
    return null;
  }

  function findWatchLater() {
    const rows = document.querySelectorAll('ytd-playlist-add-to-option-renderer, [role="menuitemcheckbox"]');
    for (const row of rows) {
      if (!/^watch later$/i.test((row.querySelector('#label, #title')?.textContent || row.textContent || '').trim())) continue;
      const checkbox = row.matches('[role="menuitemcheckbox"]') ? row : row.querySelector('[role="checkbox"], tp-yt-paper-checkbox, input[type="checkbox"]');
      if (!checkbox) continue;
      return { el: checkbox, applied: checkbox.checked || checkbox.hasAttribute('checked') || checkbox.getAttribute('aria-checked') === 'true' };
    }
    return null;
  }

  async function genericRestoration(message) {
    const adapter = resolvePlatformObserver();
    const { platform, actionType, verifyOnly } = message;
    const { handle, safetyIssue } = await readRestorationAccount(platform);
    const result = { accountHandle: handle || null };
    if (safetyIssue || !handle) return { ...result, outcome: 'failed', safetyIssue: safetyIssue || 'logged_out' };
    if (normalizeRebuildHandle(handle) !== normalizeRebuildHandle(message.expectedAccount)) {
      return { ...result, outcome: 'failed', safetyIssue: 'account_mismatch' };
    }
    // Only activate a control after the browser has landed on the explicitly queued target.
    const actual = new URL(window.location.href);
    const target = new URL(message.targetUrl);
    if (actual.hostname !== target.hostname || actual.pathname.replace(/\/$/, '') !== target.pathname.replace(/\/$/, '') ||
        (target.searchParams.has('v') && target.searchParams.get('v') !== actual.searchParams.get('v')) ||
        (target.searchParams.has('id') && target.searchParams.get('id') !== actual.searchParams.get('id'))) {
      return { ...result, outcome: 'unavailable', detail: 'The platform redirected away from the saved target.' };
    }

    const watchLater = platform === 'youtube' && actionType === 'bookmark';
    const findControl = () => watchLater ? findWatchLater() : genericRestorationControl(adapter, message);
    let control = findControl();
    if (!control && watchLater) {
      const save = document.querySelector('#top-level-buttons-computed button[aria-label="Save" i], ytd-watch-metadata button[aria-label="Save to playlist" i]');
      save?.click();
    }
    if (!control && platform === 'facebook' && actionType === 'bookmark') {
      const posts = document.querySelectorAll('[role="article"], [data-pagelet^="FeedUnit"]');
      const post = Array.from(posts).find((node) => {
        const meta = adapter.extractPostMetadata(node);
        return message.postId ? meta.postId === message.postId : meta.postUrl === message.targetUrl;
      });
      post?.querySelector('[aria-label*="Actions for this post" i], [aria-label="More options" i]')?.click();
      for (let n = 0; n < 10 && !control; n++) {
        await rebuildWait(150);
        for (const node of document.querySelectorAll('[role="menu"] [role="menuitem"]')) {
          const label = node.textContent?.trim() || '';
          if (/^(?:save|unsave|remove from saved)\b/i.test(label)) {
            control = { el: node, applied: /^(?:unsave|remove from saved)\b/i.test(label) };
            break;
          }
        }
      }
    }
    for (let n = 0; n < 10 && !control; n++) {
      await rebuildWait(150);
      control = findControl();
    }
    if (!control) return { ...result, outcome: 'failed', detail: 'The exact target control could not be verified.' };
    if (control.applied || verifyOnly) return { ...result, outcome: control.applied ? 'already_applied' : 'not_applied' };
    observerSuppressedUntil = Date.now() + 7000;
    control.el.click();
    for (let n = 0; n < 20; n++) {
      await rebuildWait(200);
      const issue = otherRestorationSafety();
      if (issue) return { ...result, outcome: 'failed', safetyIssue: issue };
      if (findControl()?.applied) return { ...result, outcome: 'completed' };
      if (platform === 'facebook' && actionType === 'bookmark' && Array.from(document.querySelectorAll('[role="alert"], [role="status"]'))
        .some((node) => /(?:post|link|video) saved|saved to/i.test(node.textContent || ''))) return { ...result, outcome: 'completed' };
    }
    return { ...result, outcome: 'failed', detail: 'The changed state could not be verified.' };
  }

  function readXAccountForRebuild() {
    if (resolvePlatformObserver().id !== 'x') {
      return { handle: null, displayName: null, safetyIssue: null };
    }
    const safetyIssue = detectXSafetyIssue();
    const { accountUsername, accountDisplayName } = readXLoggedInAccount();
    return {
      handle: accountUsername || null,
      displayName: accountDisplayName || null,
      safetyIssue,
    };
  }

  async function handleRebuildInspectAndApply(msg) {
    if (resolvePlatformObserver().id !== 'x') {
      return { accountHandle: null, outcome: 'failed', detail: 'Active tab is not X.' };
    }

    const initialSafety = detectXSafetyIssue();
    const { accountUsername } = readXLoggedInAccount();
    const accountHandle = accountUsername || null;
    if (initialSafety) {
      return { accountHandle, outcome: 'failed', safetyIssue: initialSafety, detail: '' };
    }
    if (!accountHandle) {
      return { accountHandle: null, outcome: 'failed', safetyIssue: 'logged_out', detail: '' };
    }
    if (
      msg.expectedAccount &&
      normalizeRebuildHandle(accountHandle) !== normalizeRebuildHandle(msg.expectedAccount)
    ) {
      return {
        accountHandle,
        outcome: 'failed',
        safetyIssue: 'account_mismatch',
        detail: `Expected @${normalizeRebuildHandle(msg.expectedAccount)}, found @${normalizeRebuildHandle(accountHandle)}.`,
      };
    }

    const actionType = msg.actionType;
    const postId = msg.postId || null;
    let control = findXRebuildControl(actionType, postId);
    if (!control) {
      const unavailableReason = detectXUnavailableTarget(actionType);
      if (unavailableReason) {
        return { accountHandle, outcome: 'unavailable', detail: unavailableReason };
      }
      return {
        accountHandle,
        outcome: 'failed',
        detail: `Could not locate ${actionType} control on page.`,
      };
    }

    if (control.applied) {
      return { accountHandle, outcome: 'already_applied' };
    }
    if (msg.verifyOnly) {
      return { accountHandle, outcome: 'not_applied' };
    }

    observerSuppressedUntil = Date.now() + 5000;
    if (typeof control.el.click === 'function') {
      control.el.click();
    }

    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => window.setTimeout(resolve, 250));
      const postSafety = detectXSafetyIssue();
      if (postSafety) {
        return { accountHandle, outcome: 'failed', safetyIssue: postSafety, detail: '' };
      }
      control = findXRebuildControl(actionType, postId);
      if (control?.applied) {
        return { accountHandle, outcome: 'completed' };
      }
    }

    return {
      accountHandle,
      outcome: 'failed',
      detail: `${actionType} button state did not update within 4s.`,
    };
  }

  const onRuntimeMessage = (message, _sender, sendResponse) => {
    if (message?.type === 'XAL_SCAN_LIKES') {
      const res = scanVisibleLikedPosts();
      sendResponse(res);
      return false;
    }
    if (message?.type === 'XAL_AUTO_HISTORY_ACCOUNT' && resolvePlatformObserver().id === 'x') {
      sendResponse({ account: readXLoggedInAccount().accountUsername });
      return false;
    }
    if (message?.type === 'XAL_AUTO_HISTORY_FINISH') {
      managedHistory = false;
      sendResponse({ ok: true });
      return false;
    }
    if (message?.type === 'XAL_AUTO_HISTORY_PAGE' && resolvePlatformObserver().id === 'x') {
      managedHistory = true;
      const account = readXLoggedInAccount().accountUsername;
      const view = detectCatchupPageKind();
      const issue = detectXSafetyIssue();
      if (issue) {
        sendResponse({ error: 'X interrupted Catch-Up (' + issue + ').' });
        return false;
      }
      if (!account || account.toLowerCase() !== message.account?.toLowerCase() || view !== message.view) {
        sendResponse(account && account.toLowerCase() !== message.account?.toLowerCase()
          ? { error: 'The signed-in X account changed during Catch-Up.' } : { loading: true, accountVerified: Boolean(account) });
        return false;
      }
      const viewport = globalThis.memorHistoryViewport?.(view === 'following'
        ? '[data-testid="primaryColumn"] [data-testid="UserCell"]'
        : '[data-testid="primaryColumn"] article[data-testid="tweet"]');
      if (!viewport) {
        sendResponse(null);
        return false;
      }
      if (message.scroll) {
        const moved = viewport.signature === message.signature && !viewport.end && !viewport.busy && viewport.scroll();
        sendResponse({ moved });
        return false;
      }
      const result = scanVisibleCatchupItems({ managed: true });
      sendResponse({ events: result.events || [], signature: viewport.signature, end: viewport.end, busy: viewport.busy,
        anchors: viewport.anchors, bottom: viewport.bottom });
      return false;
    }
    if (message?.type === 'XAL_SCAN_CATCHUP') {
      const res = scanVisibleCatchupItems();
      sendResponse(res);
      return false;
    }
    if (message?.type === 'XAL_EXTRACT_CAPTIONS_FOR_IDS') {
      sendResponse(extractXCaptionsForIds(message.postIds));
      return false;
    }
    if (message?.type === 'XAL_EXTRACT_CAPTION_FOR_POST') {
      sendResponse(extractXCaptionForPost(message.postId));
      return false;
    }
    if (message?.type === 'XAL_REBUILD_READ_ACCOUNT') {
      if (!message.platform || message.platform === 'x') {
        sendResponse(readXAccountForRebuild());
        return false;
      }
      readRestorationAccount(message.platform).then(sendResponse).catch(() => sendResponse({ handle: null }));
      return true;
    }
    if (message?.type === 'XAL_REBUILD_INSPECT_AND_APPLY') {
      (message.platform && message.platform !== 'x' ? genericRestoration(message) : handleRebuildInspectAndApply(message))
        .then(sendResponse)
        .catch((err) =>
          sendResponse({
            accountHandle: null,
            outcome: 'failed',
            detail: err instanceof Error ? err.message : 'Rebuild observer error',
          })
        );
      return true;
    }
    if (message?.type === 'XAL_PING') {
      sendResponse({ ok: true, version: OBSERVER_VERSION, url: window.location.href });
      return false;
    }
    return false;
  };
  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage?.addListener) {
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
  }

  if (typeof chrome !== 'undefined' && typeof chrome.runtime?.id === 'string') {
    window.setTimeout(() => emitDiagnosticsHello('XAL_HELLO'), 120);
  }
  scheduleCatchupPageScan();

  const diagIntervalId = window.setInterval(() => {
    emitDiagnosticsHello('XAL_DIAGNOSTICS');
  }, 30000);

  window.__memorSightCleanup = () => {
    document.removeEventListener?.('pointerover', onPointerOver, true);
    document.removeEventListener?.('pointerdown', handlePreAction, true);
    document.removeEventListener?.('click', handlePreAction, true);
    document.removeEventListener?.('keydown', onKeyDown, true);
    window.removeEventListener?.('scroll', scheduleCatchupPageScan);
    window.removeEventListener?.('popstate', onPopState);
    document.removeEventListener?.('visibilitychange', onVisibilityChange);
    if (catchupScanTimer) {
      window.clearTimeout?.(catchupScanTimer);
      catchupScanTimer = null;
    }
    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage?.removeListener) {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    }
    window.clearInterval?.(diagIntervalId);
  };
})();
