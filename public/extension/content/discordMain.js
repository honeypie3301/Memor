(() => {
  if (location.origin !== 'https://discord.com' || window.__memorDiscord) return;

  const nativeFetch = window.fetch.bind(window);
  const snowflake = (value) => typeof value === 'string' && /^\d{1,20}$/.test(value);
  let identity;
  let historySequence = 0;
  let lastSearchSeq = 0;
  const historyPages = new Map();
  const chatPages = new Map();
  const messages = new Map();
  const channels = new Map();
  const guilds = new Map();
  const friends = new Map();
  let relationshipSnapshot = false;
  let latestFriendRequest = null;
  let safetyIssue = null;
  let retryAt = 0;
  const messageResults = new Map();

  function requestInfo(url) {
    const parsed = new URL(url, location.origin);
    if (parsed.origin !== location.origin) return {};
    const path = /^\/api(?:\/v\d+)?(\/.*)$/.exec(parsed.pathname)?.[1] || null;
    return { path, query: parsed.searchParams };
  }

  function clearAccountRecords() {
    messages.clear();
    friends.clear();
    channels.clear();
    guilds.clear();
    historyPages.clear();
    chatPages.clear();
    messageResults.clear();
    latestFriendRequest = null;
    relationshipSnapshot = false;
  }

  function setIdentity(user) {
    if (!snowflake(user?.id) || typeof user.username !== 'string' || !user.username.trim()) return;
    if (identity?.id && identity.id !== user.id) clearAccountRecords();
    identity = { id: user.id, username: user.username, global_name: user.global_name };
    if (safetyIssue === 'logged_out') safetyIssue = null;
  }

  // READY identifies the signed-in user when the app has no separate /users/@me request.
  // Observe inbound data only, until READY arrives. Never inspect outgoing socket messages.
  if (typeof window.WebSocket === 'function') {
    window.WebSocket = new Proxy(window.WebSocket, {
      construct(Socket, args, newTarget) {
        const socket = Reflect.construct(Socket, args, newTarget);
        try {
          const url = new URL(args[0]);
          if (url.protocol === 'wss:' && url.hostname === 'gateway.discord.gg' &&
              url.searchParams.get('encoding') === 'json') observeReady(socket, url.searchParams.get('compress'));
        } catch {}
        return socket;
      },
    });
  }

  function observeReady(socket, compression) {
    let writer;
    let pending = Promise.resolve();
    let size = 0;
    let active = true;
    function stop() {
      if (!active) return;
      active = false;
      socket.removeEventListener('message', receive);
      socket.removeEventListener('close', stop);
      writer?.abort().catch(() => {});
    }
    function inspect(text) {
      let payload;
      try { payload = JSON.parse(text); } catch { return false; }
      if (payload?.t === 'READY') {
        setIdentity(payload.d?.user);
        stop();
      }
      return true;
    }
    if (compression) {
      try {
        const format = { 'zlib-stream': 'deflate', 'zstd-stream': 'zstd' }[compression];
        if (!format) return;
        const stream = new DecompressionStream(format);
        writer = stream.writable.getWriter();
        const reader = stream.readable.getReader();
        const decoder = new TextDecoder();
        (async () => {
          let text = '';
          while (active) {
            const { done, value } = await reader.read();
            if (done) break;
            text += decoder.decode(value, { stream: true });
            if (text.length > 16 * 1024 * 1024) break;
            if (inspect(text)) {
              text = '';
            } else {
              // Coalesced JSON normally occurs only around HELLO and READY. Parse
              // whole objects, ignoring braces inside JSON strings.
              let depth = 0;
              let quoted = false;
              let escaped = false;
              let consumed = 0;
              for (let i = 0; i < text.length && active; i++) {
                const char = text[i];
                if (quoted) {
                  if (escaped) escaped = false;
                  else if (char === '\\') escaped = true;
                  else if (char === '"') quoted = false;
                } else if (char === '"') quoted = true;
                else if (char === '{') depth++;
                else if (char === '}' && --depth === 0) {
                  inspect(text.slice(consumed, i + 1));
                  consumed = i + 1;
                }
              }
              if (consumed) text = text.slice(consumed);
            }
          }
        })().catch(() => {}).finally(stop);
      } catch { return; }
    }
    function receive(event) {
      if (typeof event.data === 'string') {
        inspect(event.data);
        return;
      }
      if (!writer) return;
      pending = pending.then(async () => {
        if (!active) return;
        const buffer = typeof event.data?.arrayBuffer === 'function' ? await event.data.arrayBuffer() : event.data;
        size += buffer?.byteLength || 0;
        if (size > 8 * 1024 * 1024) return stop();
        if (active && buffer?.byteLength) await writer.write(new Uint8Array(buffer));
      }).catch(stop);
    }
    socket.addEventListener('message', receive);
    socket.addEventListener('close', stop, { once: true });
  }

  function channelInfo(channelId, guildId) {
    const channel = channels.get(channelId);
    const serverId = guildId || channel?.guild_id || (/^\/channels\/(\d+)\//.exec(location.pathname)?.[1]);
    return {
      channelId, guildId: serverId || null,
      channelLabel: channel?.name || channel?.recipients?.map((user) => user.global_name || user.username).join(', ') || null,
      guildLabel: guilds.get(serverId)?.name || null,
    };
  }

  function publish(kind, me, data) {
    window.dispatchEvent(new CustomEvent('memor-discord-activity', {
      detail: JSON.stringify({ kind, me, ...data }),
    }));
  }

  function rememberMessage(message, channelId) {
    if (!snowflake(message?.id)) return;
    if (messages.size >= 2000) messages.delete(messages.keys().next().value);
    messages.set(message.id, message);
    if (message.channel_id || channelId) {
      const id = message.channel_id || channelId;
      if (!channels.has(id) && message.guild_id) channels.set(id, { id, guild_id: message.guild_id });
    }
  }

  function noteMessageRequest(method, path) {
    const match = /^\/channels\/\d+\/messages\/(\d+)$/.exec(path || '');
    if (match && (method === 'PATCH' || method === 'DELETE')) {
      if (messageResults.size >= 2000) messageResults.delete(messageResults.keys().next().value);
      messageResults.set(match[1], { method, requestAt: Date.now() });
    }
  }

  function observe(method, path, status, data, retryAfter, query) {
    if (data?.captcha_key || data?.captcha_sitekey) safetyIssue = 'verification_required';
    else if (status === 401) safetyIssue = 'logged_out';
    else if (status === 403 && method !== 'GET') safetyIssue = 'access_denied';
    else if (status === 429) {
      const seconds = Number(data?.retry_after ?? retryAfter ?? 5);
      retryAt = Math.max(retryAt, Date.now() + (Number.isFinite(seconds) ? Math.max(1, seconds) : 5) * 1000);
    }
    const search = /^\/(channels|guilds)\/(\d+)\/messages\/search$/.exec(path);
    const chat = /^\/channels\/(\d+)\/messages$/.exec(path);
    if (method === 'GET' && search) {
      lastSearchSeq = ++historySequence;
      rememberSearch(search, query, status, data);
    }
    if (method === 'GET' && chat && query?.has('before')) rememberChat(chat[1], query.get('before'), status, data);
    const changed = /^\/channels\/(\d+)\/messages\/(\d+)$/.exec(path);
    if (changed && ['PATCH', 'DELETE'].includes(method)) {
      const pending = messageResults.get(changed[2]);
      messageResults.set(changed[2], { method, status, requestAt: pending?.requestAt, at: Date.now(), text: data?.content });
    }
    if (path === '/users/@me/relationships' && ['POST', 'PUT'].includes(method)) {
      latestFriendRequest = { status, at: Date.now(), userId: data?.id || null };
    }
    if (status < 200 || status >= 300) return;
    if (method === 'POST' && path === '/auth/logout') {
      identity = null;
      safetyIssue = 'logged_out';
      clearAccountRecords();
      return;
    }
    if (method === 'GET') {
      if (path === '/users/@me' && snowflake(data?.id)) {
        setIdentity(data);
        safetyIssue = null;
      }
      if (path === '/users/@me/guilds' && Array.isArray(data)) for (const guild of data) guilds.set(guild.id, guild);
      if ((path === '/users/@me/channels' || /^\/guilds\/\d+\/channels$/.test(path)) && Array.isArray(data)) {
        for (const channel of data) channels.set(channel.id, channel);
      }
      if (path === '/users/@me/relationships' && Array.isArray(data)) {
        if (relationshipSnapshot && identity) {
          const next = new Set(data.filter((item) => item.type === 1).map((item) => item.id));
          for (const item of data) {
            if (item.type === 1 && friends.get(item.id)?.type !== 1) {
              publish('friend', identity, { user: item.user, userId: item.id });
            }
          }
          for (const [id, prior] of friends) {
            if (prior.type === 1 && !next.has(id)) publish('unfriend', identity, { user: prior.user, userId: id });
          }
        }
        relationshipSnapshot = true;
        friends.clear();
        for (const item of data) friends.set(item.id, item);
      }
      if (/^\/(?:channels|guilds)\/\d+\/messages\/search$/.test(path)) {
        for (const message of (data?.messages || []).flat()) rememberMessage(message);
      }
      if (/^\/channels\/\d+\/messages(?:\/\d+)?$/.test(path)) {
        const channelId = /^\/channels\/(\d+)\//.exec(path)?.[1];
        const current = /^\/channels\/(\d+)\/(\d+)/.exec(location.pathname);
        if (current && current[2] === channelId && !channels.has(channelId)) {
          channels.set(channelId, { id: channelId, guild_id: current[1] });
        }
        for (const message of Array.isArray(data) ? data : [data]) rememberMessage(message);
      }
      return;
    }

    if (method === 'POST' && /^\/channels\/\d+\/messages$/.test(path) && snowflake(data?.author?.id)) {
      setIdentity(data.author);
    }
    const me = identity;
    if (!me) return;
    const messagePath = /^\/channels\/(\d+)\/messages(?:\/(\d+))?(?:\/reactions\/([^/]+)\/@me)?$/.exec(path);
    if (messagePath) {
      const [, channelId, messageId, emoji] = messagePath;
      const context = channelInfo(channelId, data?.guild_id || messages.get(messageId)?.guild_id);
      if (emoji && ['PUT', 'DELETE'].includes(method)) {
        publish(method === 'PUT' ? 'reaction' : 'unreaction', me, {
          ...context, messageId, emoji: decodeURIComponent(emoji), content: messages.get(messageId)?.content,
        });
      } else if (['POST', 'PATCH'].includes(method) && data?.author?.id === me.id) {
        const before = messages.get(data.id);
        if (method === 'PATCH' && before) publish(before.edited_timestamp ? 'edit' : 'message', me, { ...context, message: before });
        rememberMessage(data, channelId);
        publish(method === 'POST' ? 'message' : 'edit', me, { ...context, message: data });
      } else if (method === 'DELETE' && messageId) {
        const before = messages.get(messageId);
        if (before?.author?.id !== me.id) return;
        if (before) publish(before.edited_timestamp ? 'edit' : 'message', me, { ...context, message: before });
        publish('delete', me, { ...context, messageId, content: before?.content });
        messages.delete(messageId);
      }
      return;
    }

    const relationship = /^\/users\/@me\/relationships(?:\/(\d+))?$/.exec(path);
    if (relationship && ['POST', 'PUT', 'DELETE'].includes(method)) {
      if (method === 'DELETE') {
        const prior = friends.get(relationship[1]);
        if (prior?.type === 1) publish('unfriend', me, { user: prior.user, userId: prior.id });
        friends.delete(relationship[1]);
      }
      if (data?.type === 1 && snowflake(data.id) && data.user && friends.get(data.id)?.type !== 1) {
        publish('friend', me, { user: data.user, userId: data.id });
        friends.set(data.id, data);
      }
    }
  }

  function responseRelevant(path) {
    return path && (path === '/auth/logout' || /^\/channels\//.test(path) || /^\/guilds\/\d+\/(?:messages\/search|channels)$/.test(path)
      || /^\/users\/@me(?:$|\/(?:guilds|channels|relationships)(?:\/\d+)?$)/.test(path));
  }

  window.fetch = function (input, init) {
    let path;
    let query;
    let method;
    try {
      ({ path, query } = requestInfo(typeof input === 'string' || input instanceof URL ? input : input.url));
      method = String(init?.method || input?.method || 'GET').toUpperCase();
    } catch {}
    noteMessageRequest(method, path);
    const pending = nativeFetch(input, init);
    if (responseRelevant(path)) pending.then((response) => {
      response.clone().json().catch(() => null)
        .then((data) => observe(method, path, response.status, data, response.headers.get('retry-after'), query)).catch(() => {});
    }, () => {});
    return pending;
  };

  const xhrState = new WeakMap();
  const { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, url, ...options) {
    const result = open.call(this, method, url, ...options);
    try {
      xhrState.set(this, { method: String(method).toUpperCase(), ...requestInfo(url) });
    } catch {}
    return result;
  };
  XMLHttpRequest.prototype.send = function (...args) {
    const request = xhrState.get(this);
    noteMessageRequest(request?.method, request?.path);
    if (responseRelevant(request?.path)) {
      this.addEventListener('load', () => {
        let data;
        try { data = this.responseType === 'json' ? this.response : JSON.parse(this.responseText); } catch {}
        try { observe(request.method, request.path, this.status, data, this.getResponseHeader('retry-after'), request.query); } catch {}
      }, { once: true });
    }
    return send.apply(this, args);
  };

  Object.defineProperty(window, '__memorDiscord', { value: true });

  function historyRecords(items, guildId, channelId) {
    if (!identity) return [];
    const records = [];
    const seen = new Set();
    for (const message of items) {
      if (!snowflake(message?.id) || !snowflake(message.channel_id) ||
          (channelId && message.channel_id !== channelId) ||
          message.author?.id !== identity.id || seen.has(message.id)) continue;
      seen.add(message.id);
      records.push({ kind: message.edited_timestamp ? 'edit' : 'message', me: identity,
        ...channelInfo(message.channel_id, message.guild_id || guildId), message });
    }
    return records;
  }

  function rememberSearch(match, query, status, data) {
    if (!identity || !query) return;
    const authors = query.getAll('author_id');
    const channels = query.getAll('channel_id');
    const offset = Number(query.get('offset') || 0);
    const limit = Number(query.get('limit') || 25);
    if (authors.length !== 1 || authors[0] !== identity.id || channels.length > 1 ||
        !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit <= 0 ||
        (query.get('sort_by') || 'timestamp') !== 'timestamp' ||
        (query.get('sort_order') || 'desc') !== 'desc') return;
    const allowed = new Set(['author_id', 'channel_id', 'offset', 'limit', 'sort_by', 'sort_order',
      'max_id', 'include_nsfw', 'slop', 'analytics_id']);
    if ([...query].some(([key, value]) => value && !allowed.has(key))) return;
    const [_, type, id] = match;
    const channelId = type === 'channels' ? id : channels[0] || null;
    const guildId = type === 'guilds' ? id : null;
    const key = guildId ? (channelId ? 'channel:' + channelId : 'server:' + guildId) : 'channel:' + channelId;
    const items = Array.isArray(data?.messages) ? data.messages.flatMap((group) => {
      if (!Array.isArray(group)) return group?.hit !== false ? [group] : [];
      return group.some((message) => typeof message?.hit === 'boolean')
        ? group.filter((message) => message.hit === true) : group.slice(0, 1);
    }) : [];
    const page = {
      seq: lastSearchSeq, status, accountId: identity.id, offset, limit,
      guildId, channelId, maxId: query.get('max_id'), indexed: data?.doing_deep_historical_index !== true,
      total: Number.isSafeInteger(data?.total_results) ? data.total_results : null,
      hasMore: typeof data?.has_more === 'boolean' ? data.has_more : null,
      resultCount: items.length,
      valid: Array.isArray(data?.messages),
      records: historyRecords(items, guildId, channelId),
    };
    if (historyPages.size >= 8 && !historyPages.has(key)) historyPages.delete(historyPages.keys().next().value);
    const pages = historyPages.get(key) || [];
    pages.push(page);
    if (pages.length > 8) pages.shift();
    historyPages.set(key, pages);
  }

  function rememberChat(channelId, before, status, data) {
    if (!identity || !snowflake(before)) return;
    const items = Array.isArray(data) ? data : [];
    const ids = items.map((message) => message?.id).filter(snowflake);
    const oldest = ids.reduce((value, id) => !value || BigInt(id) < BigInt(value) ? id : value, null);
    if (chatPages.size >= 8 && !chatPages.has(channelId)) chatPages.delete(chatPages.keys().next().value);
    const buffer = chatPages.get(channelId) || { pages: [], droppedThrough: 0 };
    buffer.pages.push({ seq: ++historySequence, status, valid: Array.isArray(data), before, oldest,
      resultCount: items.length, records: historyRecords(items, null, channelId) });
    if (buffer.pages.length > 32) buffer.droppedThrough = buffer.pages.shift().seq;
    chatPages.set(channelId, buffer);
  }

  window.addEventListener('memor-discord-history', (event) => {
    let scope;
    try { scope = JSON.parse(event.detail); } catch { return; }
    const current = /^\/channels\/(@me|\d+)\/(\d+)(?:\/|$)/.exec(location.pathname);
    const channelId = current?.[2];
    const guildId = current?.[1] === '@me' ? null : current?.[1];
    const requestedId = scope.type === 'server' ? guildId : channelId;
    const matches = !scope.id || scope.id === requestedId;
    const pages = matches ? historyPages.get(scope.type + ':' + requestedId) || [] : [];
    const buffer = channelId ? chatPages.get(channelId) : null;
    window.dispatchEvent(new CustomEvent('memor-discord-history-result', {
      detail: JSON.stringify({
        account: identity || null, safetyIssue: retryAt > Date.now() ? 'rate_limit' : safetyIssue,
        retryAt, channelId, guildId, channelName: channels.get(channelId)?.name || null,
        seq: historySequence, lastSearchSeq,
        page: scope.offset === undefined ? pages.at(-1) : pages.findLast((page) => page.offset === scope.offset),
        chat: scope.after === undefined ? [] : buffer?.pages.filter((page) => page.seq > scope.after) || [],
        droppedThrough: buffer?.droppedThrough || 0,
      }),
    }));
  });

  window.addEventListener('memor-discord-identity', (event) => {
    let target = {};
    try { target = JSON.parse(event.detail); } catch {}
    const match = [...friends.values()].find((item) => target.id ? item.id === target.id :
      item.user?.username?.toLowerCase() === target.username);
    window.dispatchEvent(new CustomEvent('memor-discord-identity-result', {
      detail: JSON.stringify({ handle: identity?.username || null, relationshipSnapshot,
        relationship: match?.type || null, latestFriendRequest, safetyIssue: retryAt > Date.now() ? 'rate_limit' : safetyIssue }),
    }));
  });

  window.addEventListener('memor-discord-message-state', (event) => {
    const messageId = event.detail;
    const message = snowflake(messageId) ? messages.get(messageId) : null;
    const own = identity?.id && message?.author?.id === identity.id ? message : null;
    window.dispatchEvent(new CustomEvent('memor-discord-message-state-result', {
      detail: JSON.stringify({ accountId: identity?.id || null, text: own?.content,
        channelId: own?.channel_id, result: messageResults.get(messageId),
        safetyIssue: retryAt > Date.now() ? 'rate_limit' : safetyIssue, retryAt }),
    }));
  });

  window.addEventListener('memor-discord-scan', (event) => {
    let scope;
    try { scope = JSON.parse(event.detail); } catch { return; }
    if (!identity) {
      window.dispatchEvent(new CustomEvent('memor-discord-scan-result', { detail: JSON.stringify({ error: 'Discord has not exposed the signed-in account yet. Reload Discord or import your Data Package.' }) }));
      return;
    }
    const records = [];
    if (scope.type === 'friends') {
      for (const item of friends.values()) {
        if (item.type === 1) records.push({ kind: 'friend', me: identity, user: item.user, userId: item.id, snapshot: true });
      }
    } else if (snowflake(scope.id)) {
      for (const message of messages.values()) {
        if (message.author?.id !== identity.id || !snowflake(message.channel_id)) continue;
        if (scope.type === 'channel' && message.channel_id !== scope.id) continue;
        const guild = message.guild_id || channels.get(message.channel_id)?.guild_id;
        if (scope.type === 'server' && guild !== scope.id) continue;
        records.push({ kind: message.edited_timestamp ? 'edit' : 'message', me: identity,
          ...channelInfo(message.channel_id, guild), message });
      }
    }
    window.dispatchEvent(new CustomEvent('memor-discord-scan-result', { detail: JSON.stringify({ records }) }));
  });
})();
