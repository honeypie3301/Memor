(() => {
  const platform = location.hostname === 'github.com' ? 'github' : 'reddit';

  function itemEvent(eventType, account, item, snapshot = false) {
    if (!account || !item?.id || !item.url) return null;
    const now = new Date().toISOString();
    const id = eventType === 'comment' ? platform + ':comment:' + item.id
      : (snapshot ? 'sync:' : 'live:') + platform + ':' + account.toLowerCase() + ':' +
        eventType + ':' + item.id + ':' + crypto.randomUUID();
    return {
      id, dedupeKey: id, platform, eventType, sourceOrigin: 'live_extension',
      accountUsername: account, accountDisplayName: null, postId: item.id, postUrl: item.url,
      postText: item.text || null, postAuthorHandle: item.author || null, postAuthorName: null,
      targetUsername: platform === 'github' && ['follow', 'unfollow'].includes(eventType) ? item.text : null,
      targetDisplayName: null, targetUrl: platform === 'github' && ['follow', 'unfollow'].includes(eventType) ? item.url : null,
      activityAt: item.date || (snapshot ? null : now), capturedAt: now,
      sourceBrowser: /OPR\//i.test(navigator.userAgent) ? 'opera'
        : /Edg\//i.test(navigator.userAgent) ? 'edge'
        : /Firefox\//i.test(navigator.userAgent) ? 'firefox' : 'chrome',
      rawMeta: JSON.stringify({ capturedFrom: snapshot ? 'catch_up' : 'live', kind: item.kind || null }),
    };
  }

  function emit(type, account, item) {
    const event = itemEvent(type, account, item);
    if (event) chrome.runtime.sendMessage({ type: 'XAL_RECORD_EVENT', event }).catch(() => {});
  }

  function waitFor(read, maxMs = 4500) {
    const deadline = Date.now() + maxMs;
    return new Promise((resolve) => {
      let timer;
      let finished = false;
      const observer = new MutationObserver(check);
      function check() {
        if (finished) return;
        const result = read();
        if (result || Date.now() >= deadline) {
          finished = true;
          clearTimeout(timer);
          observer.disconnect();
          resolve(result || null);
        }
      }
      observer.observe(document.documentElement, { subtree: true, attributes: true, childList: true, characterData: true });
      function poll() {
        check();
        if (!finished) timer = setTimeout(poll, 100);
      }
      poll();
    });
  }

  globalThis.memorSocialCapture = { itemEvent, emit, waitFor };
})();
