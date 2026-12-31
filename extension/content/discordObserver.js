(() => {
  function eventDetails(data) {
    const rows = [...document.querySelectorAll('li[id^="chat-messages-"]')];
    const id = data.message?.id || data.messageId;
    const index = rows.findIndex((row) => row.id.endsWith('-' + id));
    const row = rows[index];
    let header;
    for (let i = index; i >= 0 && !header; i--) {
      header = rows[i].querySelector('[id^="message-username-"], [class*="username"]');
    }
    const editor = document.querySelector('[data-slate-editor="true"]');
    const activeChannel = /\/channels\/(?:@me|\d+)\/(\d+)/.exec(location.pathname)?.[1];
    const composerChannel = activeChannel === data.channelId ? editor?.closest('main')?.querySelector('h1, h2') : null;
    return {
      ...data,
      channelLabel: data.channelLabel || composerChannel?.textContent?.trim() || null,
      authorLabel: row && header?.textContent?.trim() || null,
    };
  }

  window.addEventListener('memor-discord-activity', (event) => {
    try {
      const data = JSON.parse(event.detail);
      chrome.runtime.sendMessage({ type: 'XAL_DISCORD_CAPTURE', data: eventDetails(data) }).catch(() => {});
    } catch {
      // Ignore invalid page events.
    }
  });
  function readIdentity(target = {}) {
    let result = {};
    function receive(event) {
      try { result = JSON.parse(event.detail); } catch {}
    }
    window.addEventListener('memor-discord-identity-result', receive, { once: true });
    window.dispatchEvent(new CustomEvent('memor-discord-identity', { detail: JSON.stringify(target) }));
    window.removeEventListener('memor-discord-identity-result', receive);
    return result;
  }

  function safety(state) {
    if (location.pathname.startsWith('/login')) return 'logged_out';
    if (document.querySelector('iframe[src*="captcha"], iframe[src*="challenge"]')) return 'verification_required';
    return state.safetyIssue || null;
  }

  async function restoreFriend(message) {
    const username = message.targetHandle?.trim().toLowerCase();
    const target = { username, id: message.postId || null };
    const current = readIdentity(target);
    const accountHandle = current.handle || null;
    const outcome = { accountHandle };
    const issue = safety(current);
    if (issue) return { ...outcome, outcome: 'failed', safetyIssue: issue };
    if (!accountHandle) return { ...outcome, outcome: 'failed', safetyIssue: 'logged_out' };
    if (accountHandle.toLowerCase() !== message.expectedAccount) {
      return { ...outcome, outcome: 'failed', safetyIssue: 'account_mismatch' };
    }
    if (location.pathname !== '/channels/@me' || message.actionType !== 'follow' || !username) {
      return { ...outcome, outcome: 'unavailable', detail: 'Open Discord Friends and use a saved username.' };
    }
    if ([1, 4].includes(current.relationship)) return { ...outcome, outcome: 'already_applied' };
    if ([2, 3].includes(current.relationship)) {
      return { ...outcome, outcome: 'unavailable', detail: 'Review this existing Discord relationship manually.' };
    }
    if (!current.relationshipSnapshot) {
      return { ...outcome, outcome: 'failed', detail: 'Discord has not loaded the Friends list. Refresh the tab and resume.' };
    }
    if (message.verifyOnly) return { ...outcome, outcome: 'not_applied' };
    const tab = Array.from(document.querySelectorAll('button, [role="tab"], [role="button"]'))
      .find((element) => /^add friend$/i.test(element.textContent?.trim() || ''));
    tab?.click();
    const form = Array.from(document.querySelectorAll('form')).find((element) =>
      Array.from(element.querySelectorAll('button')).some((node) => /send friend request/i.test(node.textContent || '')));
    const input = form?.querySelector('input[type="text"]');
    const submit = form && Array.from(form.querySelectorAll('button')).find((node) => /send friend request/i.test(node.textContent || ''));
    if (!input || !submit) return { ...outcome, outcome: 'failed', detail: 'Discord’s Add Friend form could not be found.' };
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, username);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    const beforeSubmit = readIdentity();
    if (beforeSubmit.handle !== current.handle) return { ...outcome, outcome: 'failed', safetyIssue: 'account_mismatch' };
    const beforeIssue = safety(beforeSubmit);
    if (beforeIssue) return { ...outcome, outcome: 'failed', safetyIssue: beforeIssue };
    if (submit.disabled) return { ...outcome, outcome: 'failed', detail: 'Discord did not enable the request button.' };
    const startedAt = Date.now();
    submit.click();
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 200));
      const state = readIdentity(target);
      const stop = safety(state);
      if (stop) return { ...outcome, outcome: 'failed', safetyIssue: stop };
      if (state.handle !== current.handle) return { ...outcome, outcome: 'failed', safetyIssue: 'account_mismatch' };
      if ([1, 4].includes(state.relationship)) return { ...outcome, outcome: 'completed' };
      const request = state.latestFriendRequest;
      if (request?.at >= startedAt && request.status >= 200 && request.status < 300) {
        if (!request.userId || !target.id || request.userId === target.id) return { ...outcome, outcome: 'completed' };
        return { ...outcome, outcome: 'failed', safetyIssue: 'target_mismatch' };
      }
      if (request?.at >= startedAt && request.status === 404) {
        return { ...outcome, outcome: 'unavailable', detail: 'Discord could not find that username.' };
      }
    }
    return { ...outcome, outcome: 'failed', detail: 'Discord did not confirm the friend request.' };
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (message?.type === 'XAL_REBUILD_READ_ACCOUNT' && message.platform === 'discord') {
      const result = readIdentity();
      reply({ handle: result.handle || null, safetyIssue: safety(result) });
      return false;
    }
    if (message?.type === 'XAL_REBUILD_INSPECT_AND_APPLY' && message.platform === 'discord') {
      restoreFriend(message).then(reply).catch(() => reply({ accountHandle: null, outcome: 'failed' }));
      return true;
    }
    if (message?.type !== 'XAL_SCAN_DISCORD') return false;
    const [, guildId, channelId] = /^\/channels\/(@me|\d+)\/(\d+)(?:\/|$)/.exec(location.pathname) || [];
    const scope = message.scope === 'friends' || (!channelId && location.pathname === '/channels/@me')
      ? { type: 'friends' }
      : message.scope === 'server'
        ? guildId && guildId !== '@me' ? { type: 'server', id: guildId } : null
        : channelId ? { type: 'channel', id: channelId } : null;
    if (!scope) {
      reply({ error: 'Open a Discord channel, DM, or the Friends list first.' });
      return false;
    }
    let result = { error: 'The Discord scanner did not respond. Refresh Discord and try again.' };
    function receive(event) {
      try {
        const data = JSON.parse(event.detail);
        result = data.error ? data : { records: data.records.map(eventDetails) };
      } catch {}
    }
    window.addEventListener('memor-discord-scan-result', receive, { once: true });
    window.dispatchEvent(new CustomEvent('memor-discord-scan', { detail: JSON.stringify(scope) }));
    window.removeEventListener('memor-discord-scan-result', receive);
    reply(result);
    return false;
  });
})();
