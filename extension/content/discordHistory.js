(() => {
  let lastInput = null;

  function scopeState(scope) {
    let result = {};
    function receive(event) {
      try { result = JSON.parse(event.detail); } catch {}
    }
    window.addEventListener('memor-discord-history-result', receive, { once: true });
    window.dispatchEvent(new CustomEvent('memor-discord-history', { detail: JSON.stringify(scope) }));
    window.removeEventListener('memor-discord-history-result', receive);
    if (location.pathname.startsWith('/login')) result.safetyIssue = 'logged_out';
    if (document.querySelector('iframe[src*="captcha"], iframe[src*="challenge"]')) {
      result.safetyIssue = 'verification_required';
    }
    return result;
  }

  function visible(element) {
    return Boolean(element?.getClientRects().length);
  }

  function clickControl(control) {
    if (!visible(control) || control.disabled || control.getAttribute('aria-disabled') === 'true') return false;
    control.click();
    return true;
  }

  function searchEditor() {
    return [...document.querySelectorAll(
      '[contenteditable="true"][role="combobox"], [role="search"] [contenteditable="true"], ' +
      '[class*="searchBar"] [contenteditable="true"], header [role="searchbox"], [class*="searchBar"] input'
    )].find((node) => visible(node) && !node.matches('[data-slate-editor="true"]') &&
      !node.closest('form [class*="channelTextArea"]'));
  }

  function submit(editor) {
    if (!visible(editor)) return false;
    editor.focus();
    editor.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
    }));
    return true;
  }

  function fill(editor, query) {
    editor.focus();
    if (editor instanceof HTMLInputElement) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(editor, query);
      editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: query }));
      return editor.value === query;
    }
    // Select only the search editor. Never use a document-wide select-all.
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
    return document.execCommand('insertText', false, query);
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function append(editor, text) {
    if (editor instanceof HTMLInputElement) return fill(editor, editor.value + text);
    editor.focus();
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
    return document.execCommand('insertText', false, text);
  }

  function matchingSuggestion(value) {
    const wanted = value.toLowerCase();
    const matches = [...document.querySelectorAll(
      '[role="option"], [class*="searchPopout"] [class*="option"], [id^="search-option"]'
    )].filter((item) => {
      if (!visible(item)) return false;
      const values = [item.getAttribute('data-username'), item.getAttribute('aria-label'),
        ...[...item.querySelectorAll('[class*="username"], [class*="displayUsername"]')].map((node) => node.textContent),
        item.innerText || item.textContent];
      return values.some((label) => String(label || '').trim().toLowerCase().split(/\s+/)
        .some((token) => token.replace(/^[@#]/, '') === wanted));
    });
    const distinct = matches.filter((item) => !matches.some((other) => other !== item && item.contains(other)));
    return distinct.length === 1 ? distinct[0] : null;
  }

  async function acceptSuggestion(value) {
    for (let attempt = 0; attempt < 8; attempt++) {
      const option = matchingSuggestion(value);
      if (option && clickControl(option)) return true;
      await wait(100);
    }
    return false;
  }

  async function startSearch(message, state) {
    let editor = searchEditor();
    if (!editor) {
      const trigger = [...document.querySelectorAll(
        '[role="search"], [class*="searchBar"], button[aria-label="Search" i], [role="button"][aria-label^="Search in" i]'
      )].find(visible);
      if (clickControl(trigger)) {
        for (let index = 0; index < 8 && !editor; index++) {
          await wait(125);
          editor = searchEditor();
        }
      }
    }
    if (!editor) return 'Discord’s search field could not be found.';
    let channel = null;
    if (message.scope.type === 'channel' && state.guildId) {
      const sidebar = [...document.querySelectorAll('a[href^="/channels/"]')].find((anchor) => {
        const href = anchor.getAttribute('href');
        return href === '/channels/' + state.guildId + '/' + state.channelId;
      });
      channel = state.channelName || sidebar?.querySelector('[class*="name"]')?.textContent?.trim() ||
        document.querySelector('main h1, [role="main"] h1')?.textContent?.trim();
      if (!channel || !/^[\p{L}\p{N}_\-]+$/u.test(channel)) return 'Discord did not expose this channel’s search filter.';
    }

    const author = state.account.username;
    if (!fill(editor, 'from: ' + author)) return 'Discord did not accept the search filter.';
    const pickedAuthor = await acceptSuggestion(author);
    editor = searchEditor() || editor;
    if (!pickedAuthor) {
      // Some builds parse multiple filters in one entry. The native result
      // request still has to carry the correct author and scope IDs.
      let query = 'from: ' + author;
      if (channel) query += ' in: ' + channel;
      if (message.before) query += ' before: ' + message.before;
      if (!fill(editor, query)) return 'Discord did not accept the search filter.';
    } else {
      if (channel) {
        if (!append(editor, ' in: ' + channel)) return 'Discord did not accept the channel filter.';
        await acceptSuggestion(channel);
        editor = searchEditor() || editor;
      }
      if (message.before) {
        if (!append(editor, ' before: ' + message.before)) return 'Discord did not accept the date filter.';
        await acceptSuggestion(message.before);
      }
    }

    const checked = scopeState(message.scope);
    if (checked.account?.id !== message.accountId || checked.safetyIssue ||
        (message.scope.type === 'channel' ? checked.channelId : checked.guildId) !== message.scope.id) {
      return 'The Discord account or scan scope changed.';
    }
    lastInput = searchEditor() || editor;
    if (!submit(lastInput)) return 'Discord’s search field closed before the query could be submitted.';
    return null;
  }

  function searchNext() {
    const candidates = document.querySelectorAll(
      '[class*="searchResults"] [aria-label*="next" i], [class*="searchResults"] [class*="pagination"] [class*="next"], ' +
      '[aria-label*="search results" i] [aria-label*="next" i], button[aria-label="Next Page" i], ' +
      '[class*="searchResults"] [class*="pageButtonNext"], [class*="searchResults"] [rel="next"]'
    );
    for (const node of candidates) {
      const control = node.closest('button, [role="button"]') || node;
      if (clickControl(control)) return true;
    }
    return false;
  }

  async function sortNewest() {
    const panels = document.querySelectorAll('[class*="searchResults"], [aria-label*="search results" i]');
    const sort = [...panels].flatMap((panel) => [...panel.querySelectorAll('button, [role="button"]')])
      .find((node) => visible(node) && /^sort(?: results)?$/i.test((node.getAttribute('aria-label') || node.textContent || '').trim()));
    if (!clickControl(sort)) return false;
    for (let index = 0; index < 6; index++) {
      const choices = document.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="option"]');
      const newest = [...choices].find((node) => visible(node) && /^newest$/i.test(node.textContent?.trim() || ''));
      if (clickControl(newest)) return true;
      await wait(125);
    }
    return false;
  }

  function chatScroller() {
    const rows = document.querySelectorAll('li[id^="chat-messages-"]');
    for (const row of rows) {
      if (!visible(row) || row.closest('[class*="searchResults"], [aria-label*="search results" i]')) continue;
      for (let element = row.parentElement; element && element !== document.body; element = element.parentElement) {
        if (/auto|scroll/.test(getComputedStyle(element).overflowY)) return element;
      }
    }
    return null;
  }

  function chatAtStart(scroller) {
    const pane = scroller.getBoundingClientRect();
    return [...scroller.querySelectorAll('[class*="chatStart"], [class*="beginning"]')].some((node) => {
      const box = node.getBoundingClientRect();
      return visible(node) && box.bottom > pane.top && box.top < pane.bottom &&
        /beginning of|start of/i.test(node.textContent || '');
    });
  }

  async function scrollChat(latest) {
    const scroller = chatScroller();
    if (!scroller) return { error: 'Discord’s message pane could not be found.' };
    if (latest) {
      const jump = [...document.querySelectorAll('button, [role="button"]')].find((node) =>
        visible(node) && /^jump to (?:present|latest)$/i.test((node.getAttribute('aria-label') || node.textContent || '').trim()));
      if (clickControl(jump)) return { jumping: true };
    } else if (chatAtStart(scroller)) {
      return { atStart: true };
    }
    const reversed = getComputedStyle(scroller).flexDirection === 'column-reverse';
    const top = reversed ? scroller.clientHeight - scroller.scrollHeight : 0;
    if (!latest && Math.abs(scroller.scrollTop - top) <= 1 && scroller.scrollHeight > scroller.clientHeight) {
      scroller.scrollTop = top + (reversed ? 24 : 48);
      await wait(60);
    }
    scroller.scrollTop = latest ? (reversed ? 0 : scroller.scrollHeight) : top;
    return {};
  }

  function readLoaded(scope) {
    let records = [];
    function receive(event) {
      try { records = JSON.parse(event.detail).records || []; } catch {}
    }
    window.addEventListener('memor-discord-scan-result', receive, { once: true });
    window.dispatchEvent(new CustomEvent('memor-discord-scan', { detail: JSON.stringify(scope) }));
    window.removeEventListener('memor-discord-scan-result', receive);
    return records;
  }

  async function handle(message) {
    const scope = message.scope || { type: 'channel' };
    const state = scopeState(scope);
    if (message.action === 'inspect') {
      if (typeof message.anchor === 'string' && /^\d{1,20}$/.test(message.anchor)) {
        state.anchorVisible = visible(document.getElementById('message-content-' + message.anchor)) ||
          [...document.querySelectorAll('li[id^="chat-messages-"]')].some((row) => row.id.endsWith('-' + message.anchor) && visible(row));
      }
      return state;
    }
    if (state.safetyIssue) return { safetyIssue: state.safetyIssue, retryAt: state.retryAt };
    if (!state.account || state.account.id !== message.accountId) return { error: 'Discord’s signed-in user ID changed or is unavailable.' };
    if ((scope.type === 'channel' ? state.channelId : state.guildId) !== scope.id) return { error: 'The Discord scan view changed.' };
    switch (message.action) {
      case 'search': {
        const error = await startSearch(message, state);
        return { error, seq: state.seq ?? 0 };
      }
      case 'submitSearch':
        return { submitted: submit(searchEditor() || lastInput) };
      case 'sortNewest':
        return { clicked: await sortNewest() };
      case 'next':
        if (message.pageSeq !== state.lastSearchSeq) return { error: 'Discord’s search results changed.' };
        return { clicked: searchNext(), seq: state.seq ?? 0 };
      case 'latest':
        return { ...await scrollChat(true), seq: state.seq ?? 0 };
      case 'older':
        return { ...await scrollChat(false), seq: state.seq ?? 0 };
      case 'loaded':
        return { records: readLoaded(scope) };
      default:
        return { error: 'Unknown Discord scan action.' };
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || message?.type !== 'XAL_DISCORD_HISTORY_STEP') return false;
    handle(message).then(reply).catch(() => reply({ error: 'The Discord scanner could not read this view.' }));
    return true;
  });
})();
