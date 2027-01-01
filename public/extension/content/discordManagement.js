(() => {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const key = /^[0-9]{1,20}$/;
  let busy = false;
  let preparedSave = null;

  function state(messageId) {
    let result = {};
    function receive(event) {
      try { result = JSON.parse(event.detail); } catch {}
    }
    window.addEventListener('memor-discord-message-state-result', receive, { once: true });
    window.dispatchEvent(new CustomEvent('memor-discord-message-state', { detail: messageId }));
    window.removeEventListener('memor-discord-message-state-result', receive);
    if (document.querySelector('iframe[src*="captcha"], iframe[src*="challenge"]')) {
      result.safetyIssue = 'verification_required';
    }
    if (location.pathname.startsWith('/login')) result.safetyIssue = 'logged_out';
    return result;
  }

  function getRow(id) {
    return document.getElementById('message-content-' + id)?.closest('li[id^="chat-messages-"]') ||
      Array.from(document.querySelectorAll('li[id^="chat-messages-"]')).find((row) => row.id.endsWith('-' + id));
  }

  function inspect(channelId, messageId) {
    if (typeof channelId !== 'string' || typeof messageId !== 'string' || !key.test(channelId) || !key.test(messageId)) return { issue: 'Invalid Discord target.' };
    const current = state(messageId);
    if (current.safetyIssue) return { ...current, issue: current.safetyIssue };
    const channel = /^\/channels\/(?:@me|\d+)\/(\d+)(?:\/|$)/.exec(location.pathname)?.[1];
    if (channel !== channelId || current.channelId !== channelId || !getRow(messageId)) {
      return { issue: 'not_ready', accountId: current.accountId };
    }
    return current;
  }

  const visible = (node) => Boolean(node?.isConnected && node.getClientRects().length && !node.closest('[aria-hidden="true"]'));

  function findControl(root, pattern, selector = 'button, [role="button"], [role="menuitem"]') {
    return Array.from(root.querySelectorAll(selector)).find((node) =>
      visible(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true' &&
      [node.getAttribute('aria-label'), node.getAttribute('title'), node.textContent, globalThis.memorControlHints?.label(node)]
        .some((label) => pattern.test((label || '').trim())));
  }

  function menuActions(action) {
    const selector = action === 'edit' ? '#message-edit, [data-menu-item-id="edit"]' : '#message-delete, [data-menu-item-id="delete"]';
    const known = [...document.querySelectorAll(selector)].filter(visible);
    const label = action === 'edit' ? /^(?:edit|edit message)$/i : /^(?:delete|delete message)$/i;
    for (const menu of document.querySelectorAll('[role="menu"]')) {
      const item = visible(menu) && findControl(menu, label);
      if (item && !known.includes(item)) known.push(item);
    }
    return known.filter((node) => !known.some((other) => other !== node && node.contains(other)));
  }

  async function revealAction(row, action, messageId) {
    const pattern = action === 'edit' ? /^(?:edit|edit message)$/i : /^(?:delete|delete message)$/i;
    const inner = document.getElementById('message-chat-messages-' + messageId) ||
      row.querySelector('[data-list-item-id^="chat-messages"], [class*="messageListItem"]') || row;
    const content = document.getElementById('message-content-' + messageId);
    const target = content && row.contains(content) ? content : row.contains(inner) ? inner : row;
    row.scrollIntoView({ block: 'nearest' });
    if (action === 'edit') {
      const control = findControl(row, pattern);
      if (control) return control;
    }
    // Only accept a menu entry that appears after opening this message's menu.
    const existing = new Set(menuActions(action));
    const more = findControl(row, /^(?:more|more options|message actions)$/i);
    if (more) more.click();
    for (let attempt = 0; attempt < 24; attempt++) {
      if ((attempt === 0 && !more) || (attempt === 8 && more)) {
        const box = target.getBoundingClientRect();
        target.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, composed: true, button: 2,
          clientX: Math.max(0, box.left + box.width / 2), clientY: Math.max(0, box.top + box.height / 2),
        }));
      }
      await wait(100);
      const fresh = menuActions(action).filter((item) => !existing.has(item));
      if (fresh.length === 1) return fresh[0];
    }
    return null;
  }

  function stateProblem(messageId, accountId) {
    const current = state(messageId);
    if (current.safetyIssue) return { detail: 'Discord paused this action: ' + current.safetyIssue, retryAt: current.retryAt };
    if (current.accountId !== accountId) return { detail: 'The Discord account changed.' };
    return null;
  }

  async function authorized(message) {
    const result = await chrome.runtime.sendMessage({
      type: 'XAL_DISCORD_MANAGE_AUTHORIZE', jobId: message.jobId, index: message.index,
    }).catch(() => null);
    return result?.ok === true;
  }

  async function browserSave(message, retrySubmit = false) {
    const result = await chrome.runtime.sendMessage({
      type: 'XAL_DISCORD_MANAGE_BROWSER_SAVE', jobId: message.jobId, index: message.index, retrySubmit,
    }).catch(() => null);
    if (result?.ok) return result;
    return { unavailable: result?.unavailable, safeToSkip: result?.safeToSkip, detail: result?.error || 'The browser could not submit the Discord edit automatically.' };
  }

  async function discardUnsubmittedDraft(target, editor, accountId, startedAt) {
    if (!editor?.isConnected || stateProblem(target.messageId, accountId) ||
        state(target.messageId).result?.requestAt >= startedAt) return false;
    const row = getRow(target.messageId);
    if (!row?.contains(editor)) return false;
    const cancel = findControl(row, /^(?:cancel|escape to cancel)$/i,
      'button, a, [role="button"], [role="link"], [class*="operations"] [tabindex]');
    if (!cancel) return false;
    cancel.click();
    for (let i = 0; i < 6 && editor.isConnected; i++) await wait(50);
    return !editor.isConnected && !(state(target.messageId).result?.requestAt >= startedAt);
  }

  async function apply(message) {
    const { accountId, action, target, replacement } = message;
    if (busy || !['edit', 'delete'].includes(action)) return { detail: 'A Discord edit or delete is already in progress.' };
    busy = true;
    try {
      const before = inspect(target.channelId, target.messageId);
      if (before.issue || before.accountId !== accountId || before.text !== target.expectedText) {
        return { detail: before.issue || 'Discord message or account changed.', retryAt: before.retryAt };
      }
      // Only operate on the exact authored message that the desktop selection named.
      const row = getRow(target.messageId);
      const control = await revealAction(row, action, target.messageId);
      if (!control) return { safeToSkip: action === 'edit', detail: 'Discord did not open the selected message’s menu. Open that message in Discord and try again.' };
      const check = stateProblem(target.messageId, accountId);
      if (check) return check;
      const selected = inspect(target.channelId, target.messageId);
      if (selected.issue || selected.text !== target.expectedText || !visible(control)) {
        return { detail: 'Discord changed the selected message or closed its action menu.' };
      }
      if (!await authorized(message)) return { detail: 'The Discord job stopped.' };
      const openDialogs = new Set([...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter(visible));
      control.click();

      let submittedAt;
      let editor;
      let clickedSave = false;
      if (action === 'delete') {
        let confirmation;
        for (let n = 0; n < 15 && !confirmation; n++) {
          await wait(100);
          const dialog = Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"]')).find((node) =>
            visible(node) && !openDialogs.has(node) && /^delete message$/i.test((node.querySelector('h1, h2, h3, [role="heading"]')?.textContent || '').trim()));
          confirmation = dialog && findControl(dialog, /^delete$/i);
        }
        if (!confirmation) return { detail: 'Discord’s delete confirmation could not be verified.' };
        const problem = stateProblem(target.messageId, accountId);
        if (problem) return problem;
        if (!await authorized(message)) return { detail: 'The Discord job stopped.' };
        submittedAt = Date.now();
        confirmation.click();
      } else {
        if (typeof replacement !== 'string' || !replacement.trim() || replacement.length > 2000) {
          return { detail: 'Invalid Discord edit text.' };
        }
        for (let n = 0; n < 15 && !editor; n++) {
          await wait(100);
          editor = getRow(target.messageId)?.querySelector('[data-slate-editor="true"]');
        }
        if (!editor) return { safeToSkip: true, detail: 'The selected message’s inline editor did not open.' };
        const normalize = (text) => text.replace(/\r\n/g, '\n').replace(/\uFEFF/g, '');
        const wanted = normalize(replacement);
        const matchesEditor = () => normalize(editor.innerText ?? editor.textContent ?? '') === wanted ||
          (!wanted.includes('\n') && normalize(editor.textContent ?? '') === wanted);
        const focus = () => {
          if (!editor.isConnected || !getRow(target.messageId)?.contains(editor) ||
              stateProblem(target.messageId, accountId)) return false;
          editor.focus();
          return document.activeElement === editor || editor.contains(document.activeElement);
        };
        const select = () => {
          if (!focus()) return false;
          const selection = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(editor);
          selection.removeAllRanges();
          selection.addRange(range);
          return true;
        };
        const saveControl = () => findControl(getRow(target.messageId) || row,
          /^(?:save|save changes|enter to save)$/i,
          'button, a, [role="button"], [role="link"], [class*="operations"] [tabindex]');
        const commit = async () => {
          for (let i = 0; i < 12 && editor.isConnected && !matchesEditor(); i++) await wait(50);
          if (!focus() || !await authorized(message)) return { ok: false };
          if (!matchesEditor()) return { ok: false, retryable: true };
          const save = saveControl();
          if (save) save.click();
          return { ok: true, clicked: Boolean(save) };
        };
        submittedAt = Date.now();
        if (!await authorized(message)) return { detail: 'The Discord job stopped.' };
        preparedSave = {
          jobId: message.jobId, index: message.index, select, commit,
          recheck: () => focus() && matchesEditor() && !(state(target.messageId).result?.requestAt >= submittedAt),
        };
        const result = await browserSave(message);
        clickedSave = Boolean(result.clickedSave);
        if (!result.ok) {
          if (!result.unavailable || !saveControl() || !select() ||
              !document.execCommand('insertText', false, replacement) || !(await commit()).clicked) {
            return { detail: result.detail };
          }
        }
      }

      for (let n = 0; n < 100; n++) {
        await wait(100);
        const current = state(target.messageId);
        if (current.safetyIssue || current.accountId !== accountId) return stateProblem(target.messageId, accountId);
        const response = current.result;
        if (clickedSave && n === 7 && editor?.isConnected && !(response?.requestAt >= submittedAt)) {
          await browserSave(message, true);
        }
        if (editor && n % 20 === 19 && !await authorized(message)) return { detail: 'The Discord job stopped.' };
        if (!(response?.at >= submittedAt) || response.method !== (action === 'delete' ? 'DELETE' : 'PATCH')) continue;
        if ((action === 'delete' && response.status === 204) || (action === 'edit' && response.status === 200 && response.text === replacement)) {
          return { ok: true };
        }
        if (action === 'edit' && response.status === 200 && typeof response.text === 'string') {
          return { detail: 'Discord saved a different message text than expected. Review the message before retrying.' };
        }
        if (response.status >= 400) return { detail: 'Discord returned HTTP ' + response.status + '. Review before retrying.' };
      }
      const current = state(target.messageId);
      const sent = current.result?.requestAt >= submittedAt;
      return {
        detail: sent ? 'Discord sent the save request, but no success response arrived.'
          : 'Discord’s editor did not send a save request for the selected message.',
        safeToSkip: !sent && action === 'edit' && await discardUnsubmittedDraft(target, editor, accountId, submittedAt),
      };
    } finally {
      preparedSave = null;
      busy = false;
    }
  }

  // Wake the background worker while a Discord page is open, without starting a sync.
  function signalAvailable() {
    try {
      if (!document.hidden) chrome.runtime.sendMessage({ type: 'XAL_DISCORD_MANAGE_POLL' }).catch(() => {});
    } catch {
      // The previous content script can outlive an extension reload.
    }
  }
  document.addEventListener?.('visibilitychange', signalAvailable);
  window.setInterval?.(signalAvailable, 4000);
  signalAvailable();

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id) return false;
    if (['XAL_DISCORD_MANAGE_SELECT_TEXT', 'XAL_DISCORD_MANAGE_COMMIT_TEXT', 'XAL_DISCORD_MANAGE_RECHECK_SAVE'].includes(message?.type)) {
      if (preparedSave?.jobId !== message.jobId || preparedSave?.index !== message.index) {
        reply({ ok: false });
        return false;
      }
      if (message.type === 'XAL_DISCORD_MANAGE_SELECT_TEXT') {
        reply({ ok: preparedSave.select() });
        return false;
      }
      if (message.type === 'XAL_DISCORD_MANAGE_RECHECK_SAVE') {
        reply({ ok: preparedSave.recheck() });
        return false;
      }
      preparedSave.commit().then(reply).catch(() => reply({ ok: false }));
      return true;
    }
    if (message?.type === 'XAL_DISCORD_MANAGE_INSPECT') {
      reply(inspect(message.channelId, message.messageId));
      return false;
    }
    if (message?.type === 'XAL_DISCORD_MANAGE_APPLY') {
      apply(message).then(reply).catch(() => reply({ detail: 'The Discord action stopped before it could be verified.' }));
      return true;
    }
    return false;
  });
})();
