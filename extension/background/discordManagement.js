export function createDiscordManagement({ bridge, waitForTab, wait }) {
  let busy = false;
  let activeAction = null;
  let debugTarget = null;
  let lastPollAt = 0;
  const worker = crypto.randomUUID();
  const jobPath = '/api/v1/discord/manage';

  async function readJob() {
    const response = await bridge(jobPath + '?worker=' + worker);
    return response?.ok ? response.json() : null;
  }

  async function update(job, index, state, detail, extras = {}) {
    return (await bridge(jobPath, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: job.id, worker, nextIndex: index, state, detail, ...extras }),
    }))?.ok;
  }

  async function tabRequest(tabId, message, timeout = 3000) {
    let timer;
    try {
      return await Promise.race([
        chrome.tabs.sendMessage(tabId, message),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('The Discord tab stopped responding. Refresh it before retrying.')), timeout);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  function inspect(tabId, target) {
    return tabRequest(tabId, {
      type: 'XAL_DISCORD_MANAGE_INSPECT', messageId: target.messageId, channelId: target.channelId,
    }).catch(() => null);
  }

  function channelOf(url) {
    return /^https:\/\/discord\.com\/channels\/(?:@me|\d+)\/(\d+)(?:[/?#]|$)/.exec(url || '')?.[1];
  }

  async function chooseTab(job, target) {
    const open = await chrome.tabs.query({ url: 'https://discord.com/*' });
    const options = await Promise.all(open.filter((tab) => typeof tab.id === 'number').map(async (tab) => ({
      tab, state: await inspect(tab.id, target),
    })));
    const eligible = options.filter(({ state }) => !state?.accountId || state.accountId === job.accountId);
    const score = ({ tab, state }) => (state?.accountId === job.accountId ? 4 : 0) +
      (channelOf(tab.url) === target.channelId ? 2 : 0) + (tab.active ? 1 : 0);
    eligible.sort((a, b) => score(b) - score(a));
    return { chosen: eligible[0], foundTabs: options.length > 0 };
  }

  async function run() {
    if (busy || Date.now() - lastPollAt < 2000) return;
    lastPollAt = Date.now();
    busy = true;
    let job;
    let index;
    try {
      job = await readJob();
      if (!job) return;
      index = job.nextIndex;
      if (!await update(job, index, 'running', 'Finding the open Discord tab.')) return;
      const { discordCooldownUntil = 0 } = await chrome.storage.local.get('discordCooldownUntil');
      if (discordCooldownUntil > Date.now()) {
        await update(job, index, 'paused', 'Discord cooldown ends at ' + new Date(discordCooldownUntil).toLocaleTimeString() + '.');
        return;
      }
      if (index >= job.targets.length) {
        await update(job, index, 'completed', 'Finished processing the selected Discord messages.');
        return;
      }
      const { chosen, foundTabs } = await chooseTab(job, job.targets[index]);
      if (!chosen) {
        await update(job, index, 'paused', foundTabs
          ? 'Open Discord with the account that owns the selected messages.'
          : 'Open and sign in to Discord before starting.');
        return;
      }
      const { tab } = chosen;

      let changed = 0;
      const skipped = [];
      for (; index < job.targets.length; index++) {
        const target = job.targets[index];
        if ((await readJob())?.id !== job.id) return;
        if (!await update(job, index, 'running', 'Checking the selected Discord message.')) return;
        let inspected = index === job.nextIndex ? chosen.state : await inspect(tab.id, target);
        if (!inspected || inspected.issue === 'not_ready') {
          const current = await chrome.tabs.get(tab.id);
          if (current.url !== target.jumpUrl) await chrome.tabs.update(tab.id, { url: target.jumpUrl });
          await waitForTab(tab.id, 15000);
          for (let n = 0; n < 40; n++) {
            inspected = await inspect(tab.id, target);
            if (inspected && inspected.issue !== 'not_ready' &&
                (inspected.issue || inspected.text !== undefined)) break;
            await wait(250);
          }
        }
        if (inspected?.retryAt > Date.now()) {
          await chrome.storage.local.set({ discordCooldownUntil: inspected.retryAt });
        }
        if (inspected?.issue && inspected.issue !== 'not_ready') throw new Error(inspected.issue);
        if (inspected?.accountId && inspected.accountId !== job.accountId) throw new Error('The Discord account changed.');
        const loaded = inspected?.text !== undefined && inspected.accountId === job.accountId;
        if (!loaded || (job.action === 'delete' && inspected.text !== target.expectedText)) {
          skipped.push(target.messageId);
          if (!await update(job, index + 1, 'running', 'Message unavailable or changed.', { outcome: 'failed' })) return;
          continue;
        }
        // The selected record can be an older revision of this exact message.
        // Use the confirmed live text for edits and check it again before submitting.
        const previousPlan = job.editPlans?.[target.messageId];
        if (previousPlan && ![previousPlan.original, previousPlan.replacement].includes(inspected.text)) {
          skipped.push(target.messageId);
          if (!await update(job, index + 1, 'running', 'Live text changed after the previous attempt. Review it before starting a new edit.', { outcome: 'failed' })) return;
          continue;
        }
        const replacement = previousPlan?.replacement ?? (job.action === 'edit' && job.find !== null
          ? inspected.text.replaceAll(job.find, () => job.replacement) : job.replacement);
        if (job.action === 'edit' && replacement === inspected.text) {
          if (!await update(job, index + 1, 'running', 'The live text already matches the requested result or has no matching text.', { outcome: 'unchanged' })) return;
          continue;
        }
        if (job.action === 'edit' && (!replacement.trim() || replacement.length > 2000)) {
          throw new Error('The resulting message must contain 1–2,000 characters.');
        }

        if ((await readJob())?.id !== job.id) return;
        if (!await update(job, index, 'running', job.action === 'edit'
          ? 'Opening Discord’s editor and saving the replacement.' : 'Opening Discord’s delete confirmation.',
          job.action === 'edit' ? { editPlan: { original: inspected.text, replacement } } : {})) return;
        if (job.action === 'edit' && chrome.debugger && !debugTarget) {
          const candidate = { tabId: tab.id };
          if (channelOf((await chrome.tabs.get(tab.id)).url) !== target.channelId) {
            throw new Error('Discord opened a different channel.');
          }
          await chrome.debugger.attach(candidate, '1.3');
          debugTarget = candidate;
          await chrome.debugger.sendCommand(candidate, 'Emulation.setFocusEmulationEnabled', { enabled: true });
        }
        activeAction = { id: job.id, index, tabId: tab.id, channelId: target.channelId, action: job.action, replacement };
        const result = await tabRequest(tab.id, {
          type: 'XAL_DISCORD_MANAGE_APPLY', action: job.action,
          target: { ...target, expectedText: inspected.text },
          accountId: job.accountId, replacement, jobId: job.id, index,
        }, 22000);
        activeAction = null;
        if (result?.retryAt > Date.now()) {
          await chrome.storage.local.set({ discordCooldownUntil: result.retryAt });
        }
        if (!result?.ok) {
          if (job.action !== 'edit' || !result?.safeToSkip) {
            throw new Error(result?.detail || 'Discord did not confirm the change. Check the message before retrying.');
          }
          skipped.push(target.messageId);
          if (!await update(job, index + 1, 'running', result.detail || 'Discord did not accept the edit.', { outcome: 'failed' })) return;
          continue;
        }
        changed++;
        if (!await update(job, index + 1, 'running', 'Discord confirmed the change.', { outcome: 'confirmed' })) return;
        if (index + 1 < job.targets.length) await wait(job.delayMs);
      }
      await update(job, index, 'completed', 'Discord confirmed ' + changed + ' changes.' +
        (skipped.length ? ' Skipped ' + skipped.length + (skipped.length === 1 ? ' message: ' : ' messages: ') + skipped.slice(0, 8).join(', ') + '.' : ''));
    } catch (err) {
      if (job && Number.isInteger(index)) {
        await update(job, index, 'paused', err instanceof Error ? err.message : 'Discord management paused.').catch(() => {});
      }
    } finally {
      activeAction = null;
      if (debugTarget) {
        await chrome.debugger.sendCommand(debugTarget, 'Emulation.setFocusEmulationEnabled', { enabled: false }).catch(() => {});
        await chrome.debugger.detach(debugTarget).catch(() => {});
        debugTarget = null;
      }
      busy = false;
    }
  }

  async function authorize(jobId, index, tabId) {
    if (activeAction?.id !== jobId || activeAction.index !== index || activeAction.tabId !== tabId) return false;
    const job = await readJob();
    return job?.id === jobId && job.nextIndex === index;
  }

  async function saveWithBrowserInput(jobId, index, tabId, retrySubmit = false) {
    const action = activeAction;
    if (action?.action !== 'edit' || (retrySubmit ? !action.clickedSave || action.enterSent : action.keyboardStarted) ||
        !await authorize(jobId, index, tabId)) {
      return { error: 'The Discord edit is no longer active.' };
    }
    if (!chrome.debugger) {
      return { unavailable: true };
    }
    action.keyboardStarted = true;
    const target = debugTarget;
    if (target?.tabId !== tabId) return { error: 'The Discord browser input session is unavailable.' };
    try {
      const tab = await chrome.tabs.get(tabId);
      if (channelOf(tab.url) !== action.channelId) return { error: 'The Discord tab opened a different channel.' };
      if (!await authorize(jobId, index, tabId)) return { error: 'The Discord edit was canceled.' };
      if (!retrySubmit) {
        let committed;
        for (let attempt = 0; attempt < 2; attempt++) {
          const ready = await tabRequest(tabId, { type: 'XAL_DISCORD_MANAGE_SELECT_TEXT', jobId, index });
          if (!ready?.ok) return { error: 'Could not select the original text in Discord’s inline editor.' };
          const current = await chrome.tabs.get(tabId);
          if (channelOf(current.url) !== action.channelId || !await authorize(jobId, index, tabId)) {
            return { error: 'The Discord tab or job changed before the edit.' };
          }
          await chrome.debugger.sendCommand(target, 'Input.insertText', { text: action.replacement });
          committed = await tabRequest(tabId, { type: 'XAL_DISCORD_MANAGE_COMMIT_TEXT', jobId, index });
          if (!committed?.retryable) break;
        }
        if (!committed?.ok) return {
          safeToSkip: Boolean(committed?.retryable),
          error: 'Discord’s editor did not retain the browser-entered replacement.',
        };
        action.clickedSave = committed.clicked;
        if (committed.clicked) return { ok: true, clickedSave: true };
      } else {
        const ready = await tabRequest(tabId, { type: 'XAL_DISCORD_MANAGE_RECHECK_SAVE', jobId, index });
        if (!ready?.ok) return { error: 'The Discord editor changed or already sent its edit.' };
      }
      if (!await authorize(jobId, index, tabId)) return { error: 'The Discord edit was canceled.' };
      action.enterSent = true;
      const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', { type: 'keyUp', ...key });
      return { ok: true };
    } catch {
      return { error: 'The browser could not send input to the Discord editor. Close DevTools on that tab and retry.' };
    }
  }

  return { run, authorize, saveWithBrowserInput };
}
