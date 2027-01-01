import { communityPlatform } from './communityHistory.js';
import '../content/personalPlatforms.js';

export function automatedHistoryPlatform(url) {
  if (/^https:\/\/(?:x|twitter)\.com\//i.test(url || '')) return 'x';
  return globalThis.memorPersonalPlatforms.platformOf(url) || (communityPlatform(url) === 'reddit' ? 'reddit' : null);
}

function viewsFor(platform, account, sourceUrl, accountInfo) {
  if (platform === 'spotify') return [['playlists', 'https://open.spotify.com/']];
  if (platform === 'x') return [
    ['likes', `https://x.com/${account}/likes`],
    ['bookmarks', 'https://x.com/i/bookmarks'],
    ['following', `https://x.com/${account}/following`],
  ];
  if (platform === 'instagram') return ['likes', 'saved-all', 'saved', 'reposts', 'comments', 'following']
    .map((view) => [view, globalThis.memorPersonalPlatforms.instagramHistoryUrl(view, account)])
    .filter(([, url]) => url);
  if (platform === 'pinterest') {
    const origin = new URL(sourceUrl).origin;
    return [
      ['boards', `${origin}/${account}/_saved/`],
      ['following', `${origin}/${account}/_following/`],
    ];
  }
  if (platform === 'imdb') {
    const infoUrl = accountInfo?.interestsUrl;
    const interestsPath = automatedHistoryPlatform(infoUrl) === 'imdb' ? new URL(infoUrl).pathname.replace(/\/$/, '') : '';
    const interests = ['/interest', '/interests', `/user/${account}/interests`].includes(interestsPath) ? infoUrl : null;
    const profile = `https://www.imdb.com/user/${account}/`;
    return [
      ...['ratings', 'watchlist', 'reviews', 'lists'].map((view) => [view, profile + view + '/']),
      ['interests', interests || profile],
    ];
  }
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
const routeState = ([view, target]) => ({ view, target, url: target, anchors: [], done: false });

function childAllowed(job, parent, url) {
  if (automatedHistoryPlatform(url) !== job.platform) return false;
  const path = new URL(url).pathname.replace(/\/$/, '');
  const parts = path.split('/').slice(1);
  if (job.platform === 'spotify') return parent.view === 'playlists' && /^\/playlist\/[a-zA-Z0-9]+$/.test(path);
  if (job.platform === 'imdb') return parent.view === 'lists' && /^\/list\/ls\d+$/.test(path);
  if (parts[0]?.toLowerCase() !== job.account.toLowerCase()) return false;
  if (job.platform === 'instagram') return ['saved', 'saved-all'].includes(parent.view) && parts[1] === 'saved' &&
    (parts[2] === 'all-posts' || parts.slice(2).some((part) => /^\d+$/.test(part)));
  if (job.platform === 'pinterest') return !parts[1]?.startsWith('_') &&
    ((parent.view === 'boards' && parts.length === 2) ||
      (parent.view.startsWith('group:') && parts.length === 3 && path.startsWith(new URL(parent.target).pathname)));
  return false;
}

export function createAutomatedHistory({ tabs, waitForTab, wait, enqueue, count, clear, sync, report, load, persist, repairReader }) {
  let running = false;
  let stopRequested = false;
  function checkStopped() {
    if (stopRequested) throw Object.assign(new Error('Catch-Up cancelled.'), { code: 'cancelled' });
  }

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
    checkStopped();
    const tab = await tabs.get(tabId).catch(() => null);
    if (!tab) {
      const error = new Error('The background history tab was closed.');
      error.code = 'tab_lost';
      throw error;
    }
    if (tab.discarded) return { discarded: true };
    const pinterestProfile = context.platform === 'pinterest' && context.view === 'boards' &&
      automatedHistoryPlatform(tab.url) === 'pinterest' &&
      new URL(tab.url).pathname.replace(/\/$/, '').toLowerCase() === `/${context.account.toLowerCase()}`;
    if (!pinterestProfile && !matchesView(tab.url, target, context.platform)) {
      if (tab.status === 'loading' || matchesView(tab.pendingUrl, target, context.platform)) return null;
      if (['instagram', 'pinterest', 'imdb'].includes(context.platform) && automatedHistoryPlatform(tab.url) === context.platform) {
        if (/\/(?:challenge|checkpoint|login|signin)(?:\/|$)/i.test(new URL(tab.url).pathname)) {
          throw new Error('The site redirected the scan to sign-in or verification.');
        }
        return { unavailableView: true };
      }
      throw new Error(`The history tab left ${context.view}. Check that you are signed in.`);
    }
    const page = await send(tabId, { type: 'XAL_AUTO_HISTORY_PAGE', ...context });
    return page && { ...page, observedUrl: tab.url };
  }

  async function scanView(tabId, job, route, save, discover, status) {
    const { platform, account } = job;
    const { view, target } = route;
    const context = { platform, account, view, target: route.target, group: route.group };
    const visited = new Set([route.url]);
    let resumeAnchors = route.anchors;
    let lastSignature;
    let observedRecords = route.hasRecords;
    let unreadable = false;
    let quiet = 0;
    let waiting = 0;
    let awaitingPage;
    let ratingBatchWait = 0;
    const seenBatches = new Set();
    const isImdbRatings = platform === 'imdb' && view === 'ratings';
    for (;;) {
      const page = await readPage(tabId, target, context);
      if (page?.unavailableView) return 'the site redirected this history view';
      if (page?.discarded) {
        await status('The browser unloaded the scan tab. Restoring its last saved place.', true);
        await tabs.update(tabId, { url: route.url, autoDiscardable: false });
        await waitForTab(tabId);
        resumeAnchors = route.anchors;
        awaitingPage = null;
        visited.clear();
        visited.add(route.url);
        seenBatches.clear();
        lastSignature = undefined;
        quiet = waiting = ratingBatchWait = 0;
        continue;
      }
      if (!page || page.loading) {
        waiting += 1;
        if (!page && waiting % 6 === 3) await repairReader?.(tabId).catch(() => {});
        if (page?.accountMismatch || (page && !page.accountVerified && waiting >= 65)) {
          if (platform === 'imdb' && view !== 'ratings') return 'the signed-in profile could not be verified in this view';
          throw new Error(`Could not verify the signed-in account on ${view}.`);
        }
        if (waiting === 12) await status(`Waiting for ${view} to load. Captured records are saved.`, true);
        await wait(waiting < 12 ? 450 : 1600);
        continue;
      }
      if (page.error) throw new Error(page.error);
      if (awaitingPage) {
        const indexAdvanced = awaitingPage.append || !page.pageIndex || !awaitingPage.index || page.pageIndex > awaitingPage.index;
        if (indexAdvanced && page.pageKey && page.pageKey !== awaitingPage.key) {
          if (matchesView(page.observedUrl, target, platform)) route.url = page.observedUrl;
          route.anchors = [];
          await persist(job);
          waiting = 0;
          awaitingPage = null;
          ratingBatchWait = 0;
          lastSignature = undefined;
        } else {
          if (++awaitingPage.polls === 25) await status(`Waiting for the next batch of ${view}.`, true);
          if (awaitingPage.polls >= 45 && !page.busy && page.canAdvance && page.pageKey === awaitingPage.key) {
            seenBatches.delete(awaitingPage.key);
            awaitingPage = null;
          }
          await wait(800);
          continue;
        }
      }
      const events = page.events || [];
      await save(events);
      if (isImdbRatings && !page.busy && page.expectedCount && events.length < page.expectedCount &&
          (page.next || page.canAdvance || page.bottom)) {
        if (++ratingBatchWait <= 8) { await wait(450); continue; }
        unreadable = true;
      }
      if (Number.isSafeInteger(page.tiles)) {
        route.diagnostics = {
          renderedTiles: Math.max(page.tiles, route.diagnostics?.renderedTiles || 0),
          readableEntries: Math.max(events.length, route.diagnostics?.readableEntries || 0),
          unreadable: Math.max(page.unreadable || 0, route.diagnostics?.unreadable || 0),
        };
      }
      if (page.children?.length) await discover(page.children);
      observedRecords ||= events.length > 0;
      if (resumeAnchors.some((anchor) => page.anchors?.includes(anchor))) resumeAnchors = [];
      if (page.end && !page.busy) {
        return unreadable || page.unreadable ? 'some loaded rows could not be read' : null;
      }
      if (page.next && !page.busy) {
        if (!matchesView(page.next, target, platform) || visited.has(page.next)) return 'pagination stopped';
        unreadable ||= Boolean(page.unreadable);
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
        ratingBatchWait = 0;
        continue;
      }
      if (page.canAdvance && page.pageKey && !page.busy) {
        unreadable ||= Boolean(page.unreadable);
        if (seenBatches.has(page.pageKey)) return 'pagination returned to an earlier batch';
        const result = await readPage(tabId, target, { ...context, signature: page.signature, advance: true });
        if (result?.error) throw new Error(result.error);
        if (result?.moved) {
          seenBatches.add(page.pageKey);
          awaitingPage = { key: page.pageKey, index: page.pageIndex, append: page.append, polls: 0 };
        }
        else if (++waiting === 22) await status(`Waiting for the next page of ${view} to become available.`, true);
        await wait(450);
        continue;
      }
      waiting = page.busy ? waiting + 1 : 0;
      if (waiting === 24) await status(`Still loading ${view}. Captured records are saved.`, true);
      quiet = page.busy || page.signature !== lastSignature ? 0 : quiet + 1;
      if (quiet >= 40 && page.bottom) {
        if (unreadable || page.unreadable) return page.tiles
          ? 'visible thumbnails did not all contain a readable post link or media ID' : 'some loaded rows could not be read';
        return observedRecords ? null : 'no readable history or empty-list indicator appeared';
      }
      if (quiet === 24 && !page.bottom) await status(`Waiting for ${view} to continue scrolling.`, true);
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
        await wait(scroll?.moved ? 85 : quiet >= 24 ? 1200 : quiet ? 450 : 130);
      } else {
        await wait(waiting >= 24 ? 1400 : 650);
      }
    }
  }

  async function run(job, windowId, existingTab) {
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
      const tab = existingTab || await tabs.create({ url: remaining[0].url, active: false, ...(windowId === undefined ? {} : { windowId }) });
      tabId = tab.id;
      job.runningTab = tabId;
      await persist(job);
      if (tab.autoDiscardable === true) {
        preventDiscard = Boolean(await tabs.update(tabId, { autoDiscardable: false }).catch(() => null));
      }
      for (const [index, route] of remaining.entries()) {
        checkStopped();
        const resuming = route.anchors.length || route.url !== route.target;
        const detail = `${resuming ? 'Resuming' : 'Scanning'} @${account} · ${route.view} (${job.routes.indexOf(route) + 1}/${job.routes.length}) in the background.`;
        job.current = route.view;
        await persist(job);
        await status(detail, true);
        checkStopped();
        if (index || (existingTab && !existingTab.discarded &&
            !matchesView(existingTab.url || existingTab.pendingUrl, route.target, platform))) {
          await tabs.update(tabId, { url: route.url });
        }
        await waitForTab(tabId);
        const save = async (events) => {
          const records = new Map();
          for (const event of events) {
            const id = event.postId || event.targetUsername;
            const key = `${route.group ? route.target + ':' : ''}${event.eventType}:${id}`;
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
        const discover = async (children) => {
          let changed = false;
          for (const { url, label } of children) {
            if (!childAllowed(job, route, url) || job.routes.some((item) => matchesView(url, item.target, platform))) continue;
            const group = { name: label, parent: route.group?.name || null, url };
            const child = { view: `group:${new URL(url).pathname}`, group, target: url, url, anchors: [], done: false };
            job.routes.push(child);
            remaining.push(child);
            changed = true;
          }
          if (changed) await persist(job);
        };
        let issue = await scanView(tabId, job, route, save, discover, status);
        if (issue && platform === 'imdb' && route.view === 'ratings' && issue.includes('could not be read')) {
          route.url = route.target;
          route.anchors = [];
        }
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
          issue = await scanView(tabId, job, route, save, discover, status);
        }
        route.done = !issue;
        route.issue = issue;
        await persist(job);
      }
      checkStopped();
      const unfinished = job.routes.filter((route) => !route.done);
      job.autoResume = false;
      delete job.runningTab;
      await persist(job);
      await status(unfinished.length
        ? `Catch-Up saved its place. ${unfinished.map(({ view, issue }) => `${view}: ${issue}`).join('; ')}. Start Catch-Up again to resume.`
        : `Finished scanning the history available for @${account}.`, false);
      if (!unfinished.length) await clear(job.id).catch(() => {});
    } catch (error) {
      job.autoResume = error.code === 'tab_lost';
      delete job.runningTab;
      await persist(job).catch(() => {});
      await status(`Catch-Up saved its place. ${error.message} Start Catch-Up again to resume.`, false);
    } finally {
      if (tabId !== undefined) {
        await send(tabId, { type: 'XAL_AUTO_HISTORY_FINISH' });
        if (preventDiscard) await tabs.update(tabId, { autoDiscardable: true }).catch(() => {});
        if (stopRequested) await tabs.remove?.(tabId).catch(() => {});
      }
      running = false;
    }
  }

  function launch(job, windowId, existingTab) {
    void run(job, windowId, existingTab).catch(() => {});
    return { ok: true, automatic: true };
  }

  return {
    isRunning: () => running,
    stop() {
      if (!running) return false;
      stopRequested = true;
      return true;
    },
    async resumeOnStartup() {
      if (running) return;
      running = true;
      stopRequested = false;
      const job = await load().catch(() => null);
      if (job?.autoResume && job.routes.some((route) => !route.done)) {
        launch(job);
      } else {
        running = false;
      }
    },
    async recoverWorker() {
      if (running) return;
      running = true;
      stopRequested = false;
      const job = await load().catch(() => null);
      const resumed = job?.autoResume && job.routes.some((route) => !route.done) &&
        job.routes.find((route) => route.view === job.current);
      const tab = resumed && typeof job.runningTab === 'number' ? await tabs.get(job.runningTab).catch(() => null) : null;
      if (tab && (tab.discarded || matchesView(tab.url || tab.pendingUrl, resumed.target, job.platform))) launch(job, undefined, tab);
      else running = false;
    },
    async start(sourceTab, scope = 'all') {
      if (running) return { error: 'An automatic history scan is already running.' };
      const platform = automatedHistoryPlatform(sourceTab?.url);
      if (!platform || sourceTab.id === undefined) return { error: 'Open your signed-in X or Reddit tab.' };
      if (scope !== 'all' && !Object.hasOwn(globalThis.memorPersonalPlatforms.historyScopes[platform] || {}, scope)) {
        return { error: 'That Catch-Up section is unavailable on this platform.' };
      }
      running = true;
      stopRequested = false;
      try {
        let accountInfo;
        let account;
        for (let attempt = 0; attempt < 10 && !account; attempt += 1) {
          checkStopped();
          accountInfo = await send(sourceTab.id, { type: 'XAL_AUTO_HISTORY_ACCOUNT' });
          account = accountInfo?.account;
          if (!account && attempt < 9) await wait(350);
        }
        const accountPatterns = { imdb: globalThis.memorPersonalPlatforms.imdbAccount,
          instagram: globalThis.memorPersonalPlatforms.instagramUsername, x: /^[\w]{1,30}$/, reddit: /^[\w-]{1,32}$/ };
        const accountPattern = accountPatterns[platform] || /^[\w.-]{1,64}$/;
        if (typeof account !== 'string' || !accountPattern.test(account) || account === '.' || account === '..') {
          const detail = accountInfo
            ? 'The page reader responded but could not verify the signed-in account from this layout.'
            : 'The page reader did not respond. Check the extension’s site access and refresh the page.';
          await report({ community: platform, found: 0, running: false, detail, stage: 'account' });
          throw new Error(detail);
        }
        const key = scanKey(platform, account) + (scope === 'all' ? '' : ':' + scope);
        const saved = await load(key);
        const availableRoutes = viewsFor(platform, account, sourceTab.url, accountInfo)
          .filter(([view]) => scope === 'all' || view === scope || (scope === 'saved' && view === 'saved-all')).map(routeState);
        const useCheckpoint = saved?.routes.some((route) => !route.done) &&
          (platform !== 'imdb' || saved.readerRevision === 2);
        const job = useCheckpoint ? saved : {
          id: crypto.randomUUID(), key, platform, account,
          routes: availableRoutes, readerRevision: 2,
        };
        if (saved && !useCheckpoint && platform === 'imdb') await clear(saved.id).catch(() => {});
        if (job === saved) {
          for (const route of availableRoutes) {
            if (!job.routes.some((previous) => previous.view === route.view)) job.routes.push(route);
          }
        }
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
