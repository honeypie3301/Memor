import { communityPlatform } from './communityHistory.js';

export function automatedHistoryPlatform(url) {
  if (/^https:\/\/(?:x|twitter)\.com\//i.test(url || '')) return 'x';
  return communityPlatform(url) === 'reddit' ? 'reddit' : null;
}

function viewsFor(platform, account, sourceUrl) {
  if (platform === 'x') return [
    ['likes', `https://x.com/${account}/likes`],
    ['bookmarks', 'https://x.com/i/bookmarks'],
    ['following', `https://x.com/${account}/following`],
  ];
  const host = new URL(sourceUrl).hostname === 'old.reddit.com' ? 'old.reddit.com' : 'www.reddit.com';
  return ['saved', 'upvoted', 'downvoted', 'comments'].map((view) =>
    [view, `https://${host}/user/${account}/${view}/`]);
}

function matchesView(url, target, platform) {
  if (automatedHistoryPlatform(url) !== platform) return false;
  const path = (value) => new URL(value).pathname.replace(/^\/u\//i, '/user/').replace(/\/$/, '').toLowerCase();
  return path(url) === path(target);
}

const scanKey = (platform, account) => `historyScan:${platform}:${account.toLowerCase()}`;

export function createAutomatedHistory({ tabs, waitForTab, wait, enqueue, count, clear, sync, report, load, persist }) {
  let running = false;

  async function send(tabId, message) {
    let timeout;
    try {
      return await Promise.race([
        tabs.sendMessage(tabId, message).catch(() => null),
        new Promise((resolve) => { timeout = setTimeout(() => resolve(null), 3500); }),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async function readPage(tabId, target, context) {
    const tab = await tabs.get(tabId).catch(() => null);
    if (!tab || tab.discarded) {
      const error = new Error('The background history tab was closed or unloaded.');
      error.code = 'tab_lost';
      throw error;
    }
    if (!matchesView(tab.url, target, context.platform)) {
      if (tab.status === 'loading' || matchesView(tab.pendingUrl, target, context.platform)) return null;
      throw new Error(`The history tab left ${context.view}. Check that you are signed in.`);
    }
    return send(tabId, { type: 'XAL_AUTO_HISTORY_PAGE', ...context });
  }

  async function scanView(tabId, job, route, save) {
    const { platform, account } = job;
    const { view, target } = route;
    const context = { platform, account, view };
    const visited = new Set([route.url]);
    let resumeAnchors = route.anchors;
    let lastSignature;
    let observedRecords = route.hasRecords;
    let unreadable = false;
    let quiet = 0;
    let waiting = 0;
    for (let step = 0; step < 5000; step += 1) {
      const page = await readPage(tabId, target, context);
      if (!page || page.loading) {
        if (++waiting >= 24) throw new Error(`Could not verify the signed-in account on ${view}.`);
        await wait(450);
        continue;
      }
      if (page.error) throw new Error(page.error);
      const events = page.events || [];
      await save(events);
      observedRecords ||= events.length > 0;
      if (resumeAnchors.some((anchor) => page.anchors?.includes(anchor))) resumeAnchors = [];
      if (page.end && !page.busy) {
        return unreadable || page.unreadable ? 'some loaded rows could not be read' : null;
      }
      if (page.next && !page.busy) {
        if (!matchesView(page.next, target, platform) || visited.has(page.next)) return 'pagination stopped';
        if (unreadable || page.unreadable) return 'some loaded rows could not be read';
        visited.add(page.next);
        route.url = page.next;
        route.anchors = [];
        route.hasRecords = observedRecords;
        await persist(job);
        await tabs.update(tabId, { url: page.next });
        await waitForTab(tabId);
        resumeAnchors = [];
        lastSignature = undefined;
        quiet = 0;
        waiting = 0;
        continue;
      }
      waiting = page.busy ? waiting + 1 : 0;
      if (waiting >= 40) return 'the site kept loading';
      quiet = page.busy || page.signature !== lastSignature ? 0 : quiet + 1;
      if (quiet >= 18) {
        if (unreadable || page.unreadable) return 'some loaded rows could not be read';
        if (page.bottom && observedRecords) return null;
        return observedRecords ? 'scrolling stopped before the bottom' : 'no readable history or empty-list indicator appeared';
      }
      lastSignature = page.signature;
      if (!page.busy && !page.bottom) {
        if (!resumeAnchors.length && page.anchors?.length &&
            !page.anchors.every((anchor) => route.anchors.includes(anchor)) && !unreadable && !page.unreadable) {
          route.anchors = page.anchors;
          route.hasRecords = observedRecords;
          await persist(job);
        }
        const scroll = await readPage(tabId, target, { ...context, signature: page.signature, scroll: true });
        if (scroll?.error && !scroll.loading) throw new Error(scroll.error);
        if (scroll?.moved) unreadable ||= Boolean(page.unreadable);
        await wait(scroll?.moved ? 160 : quiet ? 450 : 160);
      } else {
        await wait(450);
      }
    }
    return 'the scan reached its per-run limit';
  }

  async function run(job, windowId) {
    let tabId;
    let preventDiscard = false;
    const { platform, account } = job;
    let found = 0;
    const seen = new Set();
    const status = (detail, active) => report({
      community: platform, account, found, running: active, resumable: job.routes.some((route) => !route.done), detail,
    });
    try {
      found = await count(job.id);
      const remaining = job.routes.filter((route) => !route.done);
      const current = remaining.find((route) => route.view === job.current);
      if (current) {
        remaining.splice(remaining.indexOf(current), 1);
        remaining.unshift(current);
      }
      const tab = await tabs.create({ url: remaining[0].url, active: false, ...(windowId === undefined ? {} : { windowId }) });
      tabId = tab.id;
      if (tab.autoDiscardable === true) {
        preventDiscard = Boolean(await tabs.update(tabId, { autoDiscardable: false }).catch(() => null));
      }
      for (const [index, route] of remaining.entries()) {
        const resuming = route.anchors.length || route.url !== route.target;
        const detail = `${resuming ? 'Resuming' : 'Scanning'} @${account} · ${route.view} (${job.routes.indexOf(route) + 1}/${job.routes.length}) in the background.`;
        job.current = route.view;
        await persist(job);
        await status(detail, true);
        if (index) await tabs.update(tabId, { url: route.url });
        await waitForTab(tabId);
        const save = async (events) => {
          const records = new Map();
          for (const event of events) {
            const id = event.postId || event.targetUsername;
            const key = `${event.eventType}:${id}`;
            if (!id || !event.id || event.platform !== platform ||
                event.accountUsername?.toLowerCase() !== account.toLowerCase() || seen.has(key)) continue;
            records.set(key, event);
          }
          if (!records.size) return;
          const added = await enqueue(job.id, records);
          for (const key of records.keys()) seen.add(key);
          if (added) {
            found += added;
            await status(detail, true);
            void sync().catch(() => {});
          }
        };
        let issue = await scanView(tabId, job, route, save);
        if (issue && platform === 'reddit' && new URL(route.url).hostname !== 'old.reddit.com') {
          const classic = new URL(route.target);
          classic.hostname = 'old.reddit.com';
          route.url = classic.href;
          route.anchors = [];
          route.hasRecords = false;
          await persist(job);
          await status(`Checking @${account} · ${route.view} on Old Reddit.`, true);
          await tabs.update(tabId, { url: route.url });
          await waitForTab(tabId);
          issue = await scanView(tabId, job, route, save);
        }
        route.done = !issue;
        route.issue = issue;
        await persist(job);
      }
      const unfinished = job.routes.filter((route) => !route.done);
      job.autoResume = false;
      await persist(job);
      await status(unfinished.length
        ? `Catch-Up saved its place. ${unfinished.map(({ view, issue }) => `${view}: ${issue}`).join('; ')}. Start Catch-Up again to resume.`
        : `Finished scanning the history available for @${account}.`, false);
      if (!unfinished.length) await clear(job.id).catch(() => {});
    } catch (error) {
      job.autoResume = error.code === 'tab_lost';
      await persist(job).catch(() => {});
      await status(`Catch-Up saved its place. ${error.message} Start Catch-Up again to resume.`, false);
    } finally {
      if (tabId !== undefined) {
        await send(tabId, { type: 'XAL_AUTO_HISTORY_FINISH' });
        if (preventDiscard) await tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
      }
      running = false;
    }
  }

  function launch(job, windowId) {
    void run(job, windowId).catch(() => {});
    return { ok: true, automatic: true };
  }

  return {
    isRunning: () => running,
    async resumeOnStartup() {
      if (running) return;
      running = true;
      const job = await load().catch(() => null);
      if (job?.autoResume && job.routes.some((route) => !route.done)) {
        launch(job);
      } else {
        running = false;
      }
    },
    async start(sourceTab) {
      if (running) return { error: 'An automatic history scan is already running.' };
      const platform = automatedHistoryPlatform(sourceTab?.url);
      if (!platform || sourceTab.id === undefined) return { error: 'Open your signed-in X or Reddit tab.' };
      running = true;
      try {
        let account;
        for (let attempt = 0; attempt < 10 && !account; attempt += 1) {
          const response = await send(sourceTab.id, { type: 'XAL_AUTO_HISTORY_ACCOUNT' });
          account = response?.account;
          if (!account && attempt < 9) await wait(350);
        }
        if (typeof account !== 'string' || !(platform === 'x' ? /^[\w]{1,30}$/i : /^[\w-]{1,32}$/i).test(account)) {
          throw new Error('Could not verify the signed-in username. Refresh the site and check that you are signed in.');
        }
        const saved = await load(scanKey(platform, account));
        const job = saved?.routes.some((route) => !route.done) ? saved : {
          id: crypto.randomUUID(), key: scanKey(platform, account), platform, account,
          routes: viewsFor(platform, account, sourceTab.url).map(([view, target]) => ({
            view, target, url: target, anchors: [], done: false,
          })),
        };
        job.autoResume = true;
        await persist(job);
        await report({ community: platform, account, found: await count(job.id), running: true,
          detail: `${saved === job ? 'Resuming' : 'Opening'} @${account} history in a background tab.` });
        return launch(job, sourceTab.windowId);
      } catch (error) {
        running = false;
        return { error: error.message };
      }
    },
  };
}
