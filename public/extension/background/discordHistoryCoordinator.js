import { isSnowflake, makeDiscordEvent } from './discordEvents.js';

const KEY = 'discordHistoryJob';
const DISCORD_EPOCH = 1420070400000n;
const oldestOf = (left, right) => !left || (right && BigInt(right) < BigInt(left)) ? right : left;

function timestampOf(id) {
  return Number((BigInt(id) >> 22n) + DISCORD_EPOCH);
}

export function windowBefore(oldestId) {
  if (!isSnowflake(oldestId)) return null;
  // Include the entire oldest day again. Dedupe handles the overlap, including ties at the cutoff.
  const date = new Date(timestampOf(oldestId));
  date.setDate(date.getDate() + 1);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0')).join('-');
}

export function matchesDiscordSearch(page, job, before, oldest) {
  if (!page || page.accountId !== job.accountId) return false;
  if (job.scope.type === 'server') {
    if (page.guildId !== job.scope.id || page.channelId) return false;
  } else if (page.channelId !== job.scope.id) return false;
  if (!before) return !page.maxId;
  if (!isSnowflake(page.maxId) || !isSnowflake(oldest)) return false;
  const requestedMidnight = new Date(before + 'T00:00:00').getTime();
  const observed = timestampOf(page.maxId);
  return observed > timestampOf(oldest) && Math.abs(observed - requestedMidnight) <= 14 * 3600000;
}

export function historyEvents(records, job, browser) {
  const unique = new Map();
  let oldest = null;
  for (const record of records || []) {
    if (record?.me?.id !== job.accountId || record.message?.author?.id !== job.accountId ||
        (job.scope.type === 'channel' ? record.channelId !== job.scope.id : record.guildId !== job.scope.id) ||
        !['message', 'edit'].includes(record.kind)) continue;
    const event = makeDiscordEvent(record, browser);
    if (!event) continue;
    unique.set(event.id, event);
    oldest = oldestOf(oldest, event.postId);
  }
  return { events: [...unique.values()], oldest };
}

class Paused extends Error {}
class SearchUnavailable extends Error {}

const reasons = {
  rate_limit: 'Discord asked the scanner to slow down. Wait before resuming.',
  verification_required: 'Complete Discord’s verification before resuming.',
  access_denied: 'Discord denied access to this view.',
  logged_out: 'Sign in to Discord before resuming.',
};

export function createDiscordHistoryCoordinator({ tabs, storage, enqueue, sync, browser, wait, clock = Date.now }) {
  let running = null;
  let starting = false;
  const get = async () => (await storage.get(KEY))[KEY] || null;
  const put = (job) => storage.set({ [KEY]: job });

  async function status() {
    const job = await get();
    if (!job) return null;
    return { ...job, active: running?.id === job.id };
  }

  async function inspectTab(tabId, scope) {
    const result = await tabs.sendMessage(tabId, { type: 'XAL_DISCORD_HISTORY_STEP', action: 'inspect', scope }).catch(() => null);
    if (!result) throw new Paused('Refresh the Discord tab so Memor Sight can connect, then resume.');
    if (result.safetyIssue) {
      const error = new Paused(reasons[result.safetyIssue] || 'Discord needs your attention before scanning.');
      error.retryAt = result.retryAt;
      throw error;
    }
    return result;
  }

  async function start(tab, scopeType, resume) {
    if (starting || running) return { error: 'A Discord history scan is already running.' };
    if (!tab?.id || !tab.url?.startsWith('https://discord.com/channels/')) {
      return { error: 'Open the Discord channel, DM, or server you want to scan.' };
    }
    starting = true;
    try {
      const previous = await get();
      if (resume && (!previous || previous.state === 'completed')) return { error: 'No Discord scan to resume.' };
      if (resume && previous.retryAt > clock()) return { error: reasons.rate_limit };
      const type = resume ? previous.scope.type : scopeType;
      let view = await inspectTab(tab.id, { type });
      for (let attempt = 0; !view.account?.id && attempt < 8; attempt++) {
        await wait(300);
        view = await inspectTab(tab.id, { type });
      }
      if (!isSnowflake(view.account?.id) || !view.account?.username) {
        return { error: 'Could not verify your Discord username and ID. Refresh Discord, then try again.' };
      }
      const scope = { type, id: type === 'server' ? view.guildId : view.channelId };
      if (!isSnowflake(scope.id)) return { error: 'Open the selected Discord channel or server first.' };
      if (resume && (previous.scope.id !== scope.id || previous.accountId !== view.account.id)) {
        return { error: 'Reopen the original Discord view while signed in to the same account.' };
      }
      const job = resume ? {
        ...previous, tabId: tab.id,
        fallbackChannel: previous.mode === 'scroll' ? previous.fallbackChannel : view.channelId,
        fallbackGuild: previous.mode === 'scroll' ? previous.fallbackGuild : view.guildId,
        username: view.account.username,
        state: 'running', detail: 'Resuming from saved history.', retryAt: 0,
      } : {
        id: crypto.randomUUID(), accountId: view.account.id, username: view.account.username, scope,
        fallbackChannel: view.channelId, tabId: tab.id, state: 'running', mode: 'search',
        detail: 'Opening Discord search.', batches: 0, queued: 0, oldest: null,
        before: null, windowAnchor: null, pageOffset: null, retryAt: 0,
        fallbackGuild: view.guildId,
      };
      await put(job);
      running = { id: job.id, stopped: false };
      run(job, running, Boolean(resume)).catch(() => {});
      return { job: await status() };
    } catch (error) {
      return { error: error.message || 'Could not start Discord history.' };
    } finally {
      starting = false;
    }
  }

  async function stop() {
    if (running) {
      running.stopped = true;
    } else {
      const job = await get();
      if (job?.state === 'running') await put({ ...job, state: 'paused', detail: 'Paused. The saved checkpoint is available.' });
    }
    return status();
  }

  async function run(job, control, resume) {
    function ensureRunning() {
      if (control.stopped) throw new Paused('Paused. The saved checkpoint is available.');
    }

    async function view(scope = job.scope) {
      ensureRunning();
      const state = await inspectTab(job.tabId, scope);
      if (state.account?.id !== job.accountId ||
          (scope.type === 'server' ? state.guildId : state.channelId) !== scope.id) {
        throw new Paused('The Discord account or scan view changed. Reopen the original view to resume.');
      }
      ensureRunning();
      return state;
    }

    async function step(action, scope = job.scope, extra = {}) {
      ensureRunning();
      const result = await tabs.sendMessage(job.tabId, {
        type: 'XAL_DISCORD_HISTORY_STEP', action, scope, accountId: job.accountId, ...extra,
      }).catch(() => null);
      if (!result) throw new Paused('The Discord tab closed or reloaded. Reopen it and resume.');
      ensureRunning();
      if (result.safetyIssue) {
        const error = new Paused(reasons[result.safetyIssue] || 'Discord needs your attention.');
        error.retryAt = result.retryAt;
        throw error;
      }
      return result;
    }

    async function saveBatch(records, scope, fields = {}) {
      ensureRunning();
      const batch = historyEvents(records, { ...job, scope }, browser());
      // Durable queue first. A restart between these writes replays the batch by message ID.
      await enqueue(batch.events);
      job = { ...job, ...fields, oldest: job.scope.type === scope.type ? oldestOf(job.oldest, batch.oldest) : job.oldest,
        queued: job.queued + batch.events.length, batches: job.batches + 1 };
      await put(job);
      sync().catch(() => {});
    }

    function pauseForResponse(page) {
      if (page.status === 403 || page.status === 401) {
        throw new Paused(page.status === 403 ? reasons.access_denied : reasons.logged_out);
      }
      if (page.status === 429) throw new Paused(reasons.rate_limit);
    }

    async function waitForSearch(seq, offset, before, anchor, confirmFilter) {
      const deadline = clock() + 23000;
      let indexing = false;
      let retriedEnter = false;
      for (let attempt = 0; clock() < deadline && attempt < 50; attempt++) {
        const { page } = await view({ ...job.scope, offset });
        if (page?.seq > seq && page.offset === offset && matchesDiscordSearch(page, job, before, anchor)) {
          pauseForResponse(page);
          if (page.status === 202 || !page.indexed) {
            indexing = true;
          } else if (page.status === 200 && page.valid) {
            return page;
          } else {
            throw new SearchUnavailable('Discord could not return the requested search page.');
          }
        } else if (confirmFilter && !retriedEnter && attempt === 4 && !indexing) {
          retriedEnter = true;
          await step('submitSearch');
        } else if (confirmFilter && !indexing && attempt === 9) {
          await step('sortNewest');
        }
        await wait(500);
      }
      if (indexing) throw new Paused('Discord is still indexing this history. Resume when results are available.');
      throw new SearchUnavailable('The expected Discord search page did not load.');
    }

    async function searchHistory() {
      let before = job.before;
      let anchor = job.windowAnchor;
      let current;
      // Resume in the same visible result page when possible. A fresh tab uses a date window
      // that includes the last archived day, so Discord's shifting offsets cannot skip it.
      if (resume && job.pageOffset !== null) {
        const live = await view({ ...job.scope, offset: job.pageOffset });
        const snapshot = live.page;
        if (snapshot?.seq === live.lastSearchSeq && snapshot?.offset === job.pageOffset && snapshot.status === 200 &&
            matchesDiscordSearch(snapshot, job, before, anchor)) current = snapshot;
        else if (job.oldest) {
          const restartBefore = windowBefore(job.oldest);
          if (!before || restartBefore <= before) {
            before = restartBefore;
            anchor = job.oldest;
          }
        }
      }
      while (true) {
        if (!current) {
          const opened = await step('search', job.scope, { before });
          if (opened.error) throw new SearchUnavailable(opened.error);
          current = await waitForSearch(opened.seq, 0, before, anchor, true);
        }

        const hasKnownEnd = current.total !== null && current.offset + current.resultCount >= current.total;
        const full = current.resultCount >= current.limit;
        const capped = full && current.offset + current.limit >= 5000;
        await saveBatch(current.records, job.scope, {
          before, windowAnchor: anchor, pageOffset: current.offset,
          detail: 'Saved Discord search page ' + (Math.floor(current.offset / current.limit) + 1) + '.',
        });
        if (!capped && current.hasMore !== true &&
            (hasKnownEnd || (current.hasMore === false && current.total === null))) return;
        if (current.resultCount === 0) {
          throw new SearchUnavailable('Discord reported more matching messages but returned an empty page.');
        }
        if (!capped) {
          const next = await step('next', job.scope, { pageSeq: current.seq });
          if (next.error) throw new Paused(next.error + ' Resume to rebuild the search.');
          if (next.clicked) {
            try {
              current = await waitForSearch(next.seq, current.offset + current.limit, before, anchor, false);
              continue;
            } catch (error) {
              if (!(error instanceof SearchUnavailable)) throw error;
            }
          } else if (!full && current.total === null && current.hasMore !== true) {
            return;
          }
        }
        const boundary = windowBefore(job.oldest);
        if (!boundary || (before && boundary >= before)) {
          throw new SearchUnavailable('Discord cannot paginate further within this date range.');
        }
        anchor = job.oldest;
        before = boundary;
        current = null;
      }
    }

    async function scrollHistory() {
      const scope = { type: 'channel', id: job.fallbackChannel };
      let restored = false;
      if (resume && isSnowflake(job.scrollAnchor) && tabs.update) {
        const guild = isSnowflake(job.fallbackGuild) ? job.fallbackGuild : '@me';
        const target = 'https://discord.com/channels/' + guild + '/' + scope.id + '/' + job.scrollAnchor;
        ensureRunning();
        await tabs.update(job.tabId, { url: target }).catch(() => null);
        for (let attempt = 0; attempt < 25; attempt++) {
          ensureRunning();
          await wait(500);
          const state = await tabs.sendMessage(job.tabId, {
            type: 'XAL_DISCORD_HISTORY_STEP', action: 'inspect', scope, anchor: job.scrollAnchor,
          }).catch(() => null);
          if (state?.account && state.account.id !== job.accountId) {
            throw new Paused('The signed-in Discord account changed.');
          }
          if (state?.safetyIssue) await view(scope);
          if (state?.account?.id === job.accountId && state.channelId === scope.id && state.anchorVisible) {
            restored = true;
            break;
          }
        }
      }
      const initialView = await view(scope);
      let cursor = initialView.seq ?? 0;
      if (!restored) {
        const newest = await step('latest', scope);
        if (newest.error) throw new Paused(newest.error);
        await wait(newest.jumping ? 1800 : 500);
      }
      const initial = await step('loaded', scope);
      await saveBatch(initial.records, scope, { detail: 'Saving loaded Discord messages, then scrolling back.' });

      let oldest = restored ? job.scrollAnchor : null;
      let unresponsive = 0;
      async function drain() {
        const state = await view({ ...scope, after: cursor });
        if (state.droppedThrough > cursor) {
          throw new Paused('Discord loaded faster than this tab could archive. Resume from the last saved message.');
        }
        let progressed = false;
        let endBefore = null;
        for (const chat of state.chat || []) {
          pauseForResponse(chat);
          cursor = chat.seq;
          if (chat.status !== 200 || !chat.valid) continue;
          if (chat.resultCount === 0) {
            endBefore = oldestOf(endBefore, chat.before);
            continue;
          }
          // Archive every returned batch before stepping again. Out-of-order
          // responses can still contain unseen messages.
          const extendsHistory = chat.oldest && (!oldest || BigInt(chat.oldest) < BigInt(oldest));
          if (extendsHistory) oldest = chat.oldest;
          await saveBatch(chat.records, scope, { scrollAnchor: oldest, detail: 'Saved an older Discord message batch.' });
          progressed = true;
        }
        return { progressed, complete: Boolean(endBefore && (!oldest || BigInt(endBefore) <= BigInt(oldest))) };
      }

      while (true) {
        const pending = await drain();
        if (pending.complete) return;
        const move = await step('older', scope);
        if (move.error) throw new Paused(move.error);
        if (move.atStart) {
          // Re-read buffered pages before accepting an end-of-history marker.
          await drain();
          return;
        }
        let advanced = pending.progressed;
        for (let attempt = 0; attempt < 20 && !advanced; attempt++) {
          await wait(500);
          const result = await drain();
          if (result.complete) return;
          advanced = result.progressed;
        }
        if (advanced) unresponsive = 0;
        else if (++unresponsive >= 2) throw new Paused('Discord did not load more messages. The scan is paused at the last saved batch.');
      }
    }

    try {
      if (job.mode === 'search') {
        try {
          await searchHistory();
        } catch (error) {
          if (!(error instanceof SearchUnavailable)) throw error;
          job = { ...job, mode: 'scroll', detail: error.message + ' Scrolling back in the open channel.' };
          await put(job);
        }
      }
      if (job.mode === 'scroll') {
        await scrollHistory();
        if (job.scope.type === 'server') {
          job = { ...job, mode: 'search' };
          throw new Paused('The open channel finished scrolling. Discord server search is still incomplete.');
        }
      }
      job = { ...job, state: 'completed', detail: 'Discord history scan finished.' };
      await put(job);
    } catch (error) {
      await put({ ...job, state: 'paused', retryAt: error.retryAt || 0, detail: error.message || 'Discord history paused.' }).catch(() => {});
    } finally {
      if (running === control) running = null;
    }
  }

  return { start, stop, status };
}
