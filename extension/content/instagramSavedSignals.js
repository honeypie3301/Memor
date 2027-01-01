(() => {
  if (window.memorInstagramSavedSignals) return;
  window.memorInstagramSavedSignals = true;

  const feed = /^\/api\/v1\/feed\/saved\/posts\/?$/;
  const allSaved = /^\/[\w.-]+\/saved\/all-posts\/?$/i;
  const records = new Map();
  let activePath;
  let complete = false;
  const mediaId = (value) => typeof value === 'string' ? /^(\d{8,24})(?:_\d+)?$/.exec(value)?.[1] : undefined;
  const graphqlPath = /^\/(?:api\/graphql|graphql\/query)\/?$/;
  const actionPatterns = {
    like: /like/, unlike: /unlike/, save: /save|bookmark|add.*collection|collection.*add/, unsave: /unsave|unbookmark|remove.*(?:save|bookmark)/,
    repost: /repost|(?:create.*(?:media)?note|media.*note.*create)/, unrepost: /unrepost|(?:delete|remove).*repost|delete.*note/,
    share: /directshare|direct.*(?:share|send).*?(?:media|post|reel|clip)|direct.*(?:media|post|reel|clip).*?(?:share|send)|send.*(?:media|post|reel|clip).*direct/,
  };

  function isSavedResponse(responseUrl) {
    if (!allSaved.test(location.pathname)) return false;
    try {
      const url = new URL(responseUrl, location.origin);
      return url.origin === location.origin && feed.test(url.pathname);
    } catch {
      return false;
    }
  }

  function publish(items) {
    document.dispatchEvent(new CustomEvent('memor:instagram-saved', {
      detail: JSON.stringify({ path: location.pathname, items, complete }),
    }));
  }

  function observe(payload) {
    if (!allSaved.test(location.pathname) || !Array.isArray(payload?.items)) return;
    if (activePath !== location.pathname) {
      records.clear();
      complete = false;
      activePath = location.pathname;
    }
    const updates = [];
    for (const entry of payload.items.slice(0, 250)) {
      const media = entry?.media || entry;
      if (typeof media?.code !== 'string' || !/^[\w-]{3,32}$/.test(media.code)) continue;
      const collectionIds = Array.isArray(media.saved_collection_ids)
        ? media.saved_collection_ids.filter((id) => typeof id === 'string' && /^\d{1,24}$/.test(id)).slice(0, 100) : [];
      const item = { code: media.code, collectionIds,
        caption: typeof media.caption?.text === 'string' ? media.caption.text.slice(0, 2200) : null };
      records.set(media.code, item);
      if (records.size > 500) records.delete(records.keys().next().value);
      updates.push(item);
    }
    if (payload.more_available === false && payload.items.length <= 250 && updates.length === payload.items.length) complete = true;
    publish(updates);
  }

  function postAction(rawUrl, method, body, friendlyName) {
    try {
      const url = new URL(rawUrl, location.origin);
      if (url.origin !== location.origin || String(method).toUpperCase() !== 'POST') return null;
      const rest = /^\/(?:api\/v1\/)?web\/(likes|save)\/(\d{8,24})(?:_\d+)?\/(like|unlike|save|unsave)\/?$/.exec(url.pathname);
      if (rest && (rest[1] === 'likes' ? ['like', 'unlike'] : ['save', 'unsave']).includes(rest[3])) {
        return { id: rest[2], action: rest[3], rest: true };
      }
      const media = /^\/api\/v1\/media\/(\d{8,24})(?:_\d+)?\/(save|unsave|like|unlike)\/?$/.exec(url.pathname);
      if (media) return { id: media[1], action: media[2], rest: true };
      const params = typeof body?.get === 'function' ? body : new URLSearchParams(body);
      if (/^\/api\/v1\/direct_v2\/threads\/broadcast\/(?:media_share|clips_share)\/?$/.test(url.pathname)) {
        const id = mediaId(params.get('media_id') || params.get('clip_id'));
        return id && { id, action: 'share', rest: true };
      }
      if (/^\/api\/v1\/media\/create_note\/v2\/?$/.test(url.pathname) && params.get('note_style') === '13') {
        const id = mediaId(params.get('media_id'));
        return id && { id, action: 'repost', rest: true };
      }
      const collection = /^\/api\/v1\/collections\/(\d{1,24})\/edit\/?$/.exec(url.pathname);
      if (collection) {
        const raw = params.get('added_media_ids');
        let ids;
        try { ids = JSON.parse(raw); } catch { ids = [raw]; }
        const id = Array.isArray(ids) && ids.length === 1 && mediaId(ids[0]);
        return id ? { id, action: 'save', rest: true, collectionId: collection[1] } : null;
      }
      if (!graphqlPath.test(url.pathname) || !body) return null;
      const operation = friendlyName || params.get('fb_api_req_friendly_name') || '';
      if (operation && !/^(?:use)?Polaris\w+Mutation$/i.test(operation)) return null;
      const name = operation.toLowerCase();
      const action = ['unlike', 'unsave', 'unrepost', 'share', 'repost', 'save', 'like'].find((key) => actionPatterns[key].test(name));
      const variables = JSON.parse(params.get('variables'));
      const input = variables?.input || variables?.data || variables;
      if (action === 'repost' && /note/.test(name) && !/repost/.test(name) && String(input?.note_style) !== '13') return null;
      const id = mediaId(input?.media_id || input?.target_media_id || input?.media_pk || variables?.media_id) ||
        (Array.isArray(input?.media_ids) && input.media_ids.length === 1 && mediaId(input.media_ids[0]));
      const actorId = typeof input?.actor_id === 'string' && /^\d{1,24}$/.test(input.actor_id) ? input.actor_id : null;
      const collectionId = typeof input?.collection_id === 'string' && /^\d{1,24}$/.test(input.collection_id) ? input.collection_id : null;
      return id ? { id, actorId, action, collectionId } : null;
    } catch {
      return null;
    }
  }

  function confirmPostAction(signal, payload) {
    if (!signal || payload?.errors?.length || payload?.status === 'fail') return;
    const data = payload?.data;
    const explicitResult = {
      like: data?.xig_media_like || data?.xig_like_media || data?.like_media_v2 || data?.xdt_api__v1__web__likes__like,
      unlike: data?.xig_media_unlike || data?.xig_unlike_media || data?.like_media_v2 || data?.xdt_api__v1__web__likes__unlike,
      save: data?.xig_media_save || data?.xig_save_media || data?.xdt_api__v1__web__save__save,
      unsave: data?.xig_media_unsave || data?.xig_unsave_media || data?.xdt_api__v1__web__save__unsave,
    }[signal.action];
    const entries = Object.entries(data || {});
    let action = signal.action;
    let result = explicitResult;
    if (action && !result) result = entries.find(([key]) => actionPatterns[action].test(key.replace(/_/g, '')))?.[1];
    if (!action && entries.length === 1) {
      const [key, value] = entries[0];
      const name = key.replace(/_/g, '');
      const media = value?.media || value;
      if (/save|bookmark/.test(name) && typeof media?.has_viewer_saved === 'boolean') {
        action = media.has_viewer_saved ? 'save' : 'unsave';
      } else if (/repost/.test(name) && typeof (media?.has_viewer_reposted ?? media?.has_reposted) === 'boolean') {
        action = (media.has_viewer_reposted ?? media.has_reposted) ? 'repost' : 'unrepost';
      } else if (actionPatterns.share.test(name) && (value?.success === true || value?.item_id)) {
        action = 'share';
      }
      result = value;
    }
    if (!action) return;
    if (signal.rest ? payload?.status !== 'ok' : !result || result.success === false || result.errors?.length ||
      (result.status && result.status !== 'ok')) return;
    const media = result?.media || payload?.media || result;
    const actual = action.endsWith('save') ? media?.has_viewer_saved : action.endsWith('like') ? media?.has_liked :
      action.endsWith('repost') ? media?.has_viewer_reposted ?? media?.has_reposted : undefined;
    if (typeof actual === 'boolean' && actual !== !action.startsWith('un')) return;
    const caption = result?.media?.caption?.text || payload?.media?.caption?.text;
    document.dispatchEvent(new CustomEvent('memor:instagram-action-confirmed', {
      detail: JSON.stringify({ mediaId: signal.id, action, ...(signal.actorId ? { actorId: signal.actorId } : {}),
        ...(signal.collectionId ? { collectionId: signal.collectionId } : {}),
        ...(typeof caption === 'string' ? { caption: caption.slice(0, 2200) } : {}) }),
    }));
  }

  function observeCaptions(payload) {
    const pending = [payload?.data];
    for (let seen = 0; pending.length && seen < 6000; seen++) {
      const node = pending.pop();
      if (!node || typeof node !== 'object') continue;
      const code = node.code || node.shortcode;
      const caption = node.caption?.text || node.caption_text || node.edge_media_to_caption?.edges?.[0]?.node?.text;
      if (typeof code === 'string' && /^[\w-]{3,32}$/.test(code) && typeof caption === 'string' && caption.trim()) {
        document.dispatchEvent(new CustomEvent('memor:instagram-caption', {
          detail: JSON.stringify({ code, caption: caption.slice(0, 2200) }),
        }));
      }
      for (const value of Object.values(node)) if (value && typeof value === 'object') pending.push(value);
    }
  }

  function isMediaRead(rawUrl, friendlyName) {
    try {
      const url = new URL(rawUrl, location.origin);
      return url.origin === location.origin && /^\/(?:api\/graphql|graphql\/query)\/?$/.test(url.pathname) &&
        /^(?:PolarisPostRoot|PolarisFeedRoot|PolarisFeedTimeline|PolarisProfilePosts|PolarisClips)[\w]*Query$/.test(friendlyName || '');
    } catch { return false; }
  }

  const originalFetch = window.fetch;
  const readResponse = (text) => JSON.parse(text.replace(/^\s*for\s*\(;;\);\s*/, ''));
  const sameSite = (url) => {
    try { return new URL(url).origin === location.origin; } catch { return false; }
  };
  window.fetch = function (...args) {
    const [input, options] = args;
    const url = typeof input === 'string' || input instanceof URL ? input : input?.url;
    const method = options?.method || input?.method;
    const headers = options?.headers || input?.headers;
    let friendlyName = headers?.get?.('x-fb-friendly-name') || Object.entries(headers || {})
      .find(([name]) => name.toLowerCase() === 'x-fb-friendly-name')?.[1];
    if (!friendlyName) {
      friendlyName = options?.body?.get?.('fb_api_req_friendly_name') ||
        (typeof options?.body === 'string' && new URLSearchParams(options.body).get('fb_api_req_friendly_name'));
    }
    let signal = postAction(url, method, options?.body, friendlyName);
    if (!signal && !options?.body && input?.clone && String(method).toUpperCase() === 'POST') {
      try {
        const requestUrl = new URL(url, location.origin);
        if (requestUrl.origin === location.origin && (graphqlPath.test(requestUrl.pathname) ||
            /^\/api\/v1\/(?:direct_v2\/threads\/broadcast|media\/create_note|collections)\//.test(requestUrl.pathname))) {
          signal = input.clone().text().then((body) => postAction(url, method, body, friendlyName)).catch(() => null);
        }
      } catch { /* Preserve the original request if the observer cannot copy it. */ }
    }
    const request = originalFetch.apply(this, args);
    void request.then(async (response) => {
      if (!response.ok || !sameSite(response.url)) return;
      const saved = isSavedResponse(response.url);
      const action = signal && await signal;
      const read = isMediaRead(response.url, friendlyName);
      if (saved || action || read) void response.clone().json().catch(() => response.clone().text().then(readResponse)).then((payload) => {
        if (saved) observe(payload);
        if (read) observeCaptions(payload);
        if (action) confirmPostAction(action, payload);
      }).catch(() => {});
    }).catch(() => {});
    return request;
  };

  const originalSend = XMLHttpRequest.prototype.send;
  const originalOpen = XMLHttpRequest.prototype.open;
  const originalSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const requests = new WeakMap();
  if (originalOpen) XMLHttpRequest.prototype.open = function (...args) {
    const result = originalOpen.apply(this, args);
    requests.set(this, { method: args[0], url: args[1] });
    return result;
  };
  if (originalSetHeader) XMLHttpRequest.prototype.setRequestHeader = function (...args) {
    const result = originalSetHeader.apply(this, args);
    const details = requests.get(this);
    if (details && String(args[0]).toLowerCase() === 'x-fb-friendly-name') details.friendlyName = args[1];
    return result;
  };
  XMLHttpRequest.prototype.send = function (...args) {
    const details = requests.get(this);
    const signal = details && postAction(details.url, details.method, args[0], details.friendlyName);
    this.addEventListener('load', () => {
      const saved = isSavedResponse(this.responseURL);
      const read = isMediaRead(this.responseURL, details?.friendlyName);
      if (this.status < 200 || this.status >= 300 || !sameSite(this.responseURL) || (!saved && !signal && !read)) return;
      try {
        const payload = this.responseType === 'json' ? this.response : readResponse(this.responseText);
        if (saved) observe(payload);
        if (read) observeCaptions(payload);
        if (signal) confirmPostAction(signal, payload);
      } catch { /* The response did not contain supported JSON. */ }
    }, { once: true });
    return originalSend.apply(this, args);
  };

  document.addEventListener('memor:instagram-saved-request', () => {
    if (activePath === location.pathname) publish([...records.values()]);
  });
})();
