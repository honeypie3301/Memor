const redditHosts = new Set(['www.reddit.com', 'old.reddit.com', 'reddit.com']);

export function communityPlatform(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return null;
    if (parsed.hostname === 'github.com') return 'github';
    if (redditHosts.has(parsed.hostname)) return 'reddit';
  } catch {}
  return null;
}

function validPage(url, platform, account, view) {
  try {
    const parsed = new URL(url);
    if (communityPlatform(url) !== platform) return false;
    if (platform === 'github') {
      return parsed.pathname.toLowerCase() === '/' + account.toLowerCase() &&
        parsed.searchParams.get('tab') === 'stars' && !parsed.searchParams.has('q');
    }
    const match = /^\/(?:user|u)\/([^/]+)\/(saved|upvoted|downvoted|comments)\/?$/i.exec(parsed.pathname);
    return !!match && [account.toLowerCase(), 'me'].includes(match[1].toLowerCase()) && match[2].toLowerCase() === view;
  } catch { return false; }
}

export async function scanCommunityHistory(tab, { send, navigate, save, report = async () => {}, wait = async () => {} }) {
  const platform = communityPlatform(tab.url);
  let found = 0;
  let pages = 0;
  let url = tab.url;
  if (!platform) return { ok: false, error: 'Open GitHub or Reddit first.' };

  async function result(detail, partial = false) {
    const summary = { community: platform, ok: !partial || found > 0, partial, found, pages, detail };
    if (partial && found === 0) summary.error = detail;
    await report(summary);
    return summary;
  }

  try {
    let account;
    let view;
    if (platform === 'github') {
      account = (await send(tab.id, { type: 'XAL_GITHUB_ACCOUNT' }))?.account;
      if (!/^[a-z0-9][a-z0-9-]{0,38}$/i.test(account || '')) {
        return result('Sign in to GitHub and refresh the tab before scanning Stars.', true);
      }
      // Always start with the unfiltered first page, including when the user is on page two.
      const first = 'https://github.com/' + account + '?tab=stars';
      if (url !== first) await navigate(tab.id, first);
      url = first;
    }

    const visited = new Set();
    while (pages < 250) {
      if (visited.has(url)) return result('The site repeated a history page. Saved records are kept.', true);
      visited.add(url);
      const page = await send(tab.id, platform === 'github'
        ? { type: 'XAL_GITHUB_STAR_PAGE', account, url }
        : { type: 'XAL_REDDIT_SCAN', url });
      if (!Array.isArray(page?.events)) {
        return result(page?.error || 'The history page did not respond. Refresh and try again.', true);
      }
      if (platform === 'reddit') {
        account ??= page.account;
        view ??= page.view;
        if (typeof account !== 'string' || !['saved', 'upvoted', 'downvoted', 'comments'].includes(view) ||
            typeof page.account !== 'string' || page.account.toLowerCase() !== account.toLowerCase() ||
            page.view !== view || !validPage(url, platform, account, view)) {
          return result('The signed-in Reddit account or selected history view changed.', true);
        }
      }
      const events = page.events.filter((event) => event.platform === platform &&
        event.accountUsername?.toLowerCase() === account.toLowerCase());
      if (events.length !== page.events.length) return result('History could not be verified for this account.', true);
      if (events.length) await save(events);
      found += events.length;
      pages++;
      if (!page.next) return result(page.loadedOnly
        ? (platform === 'reddit' ? 'Saved loaded Reddit history. Scroll to load more and scan again.'
          : 'Saved the current GitHub Stars page. The next page link was unavailable.')
        : 'Finished scanning ' + (platform === 'github' ? 'GitHub Stars.' : 'Reddit history.'), Boolean(page.loadedOnly));
      if (!validPage(page.next, platform, account, view)) {
        return result('The next link left the selected account history. Saved records are kept.', true);
      }
      await report({ community: platform, found, pages, detail: 'Scanning more history…', running: true });
      url = page.next;
      await wait(350);
      await navigate(tab.id, url);
    }
    return result('Stopped after 250 pages. Saved records are kept.', true);
  } catch {
    return result('The history scan was interrupted. Records already queued are kept.', true);
  }
}
