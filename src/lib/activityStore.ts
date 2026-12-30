import type {
  ActivityEvent,
  ActivityFilter,
  ActivityPage,
  ActivityStats,
} from '../types/activity';

export function getEffectiveTimestamp(event: ActivityEvent): string {
  return event.activityAt ?? event.capturedAt;
}

export function filterAndPaginateActivities(
  allEvents: ActivityEvent[],
  filter: ActivityFilter
): ActivityPage {
  const searchLower = filter.search.trim().toLowerCase();
  const usernameLower = filter.username.trim().replace(/^@/, '').toLowerCase();
  const dateFromMs = filter.dateFrom ? Date.parse(`${filter.dateFrom}T00:00:00.000Z`) : null;
  const dateToMs = filter.dateTo ? Date.parse(`${filter.dateTo}T23:59:59.999Z`) : null;

  const filtered = allEvents.filter((ev) => {
    const evPlatform = ev.platform ?? 'x';
    if (filter.platform && filter.platform !== 'all' && evPlatform !== filter.platform) {
      return false;
    }
    if (filter.eventType !== 'all' && ev.eventType !== filter.eventType) {
      return false;
    }
    if (filter.sourceOrigin !== 'all' && ev.sourceOrigin !== filter.sourceOrigin) {
      return false;
    }
    if (usernameLower) {
      const handles = [ev.accountUsername, ev.postAuthorHandle, ev.targetUsername]
        .filter(Boolean)
        .map((s) => s!.toLowerCase());
      if (!handles.some((h) => h.includes(usernameLower))) {
        return false;
      }
    }
    if (dateFromMs !== null || dateToMs !== null) {
      const ts = Date.parse(getEffectiveTimestamp(ev));
      if (!Number.isNaN(ts)) {
        if (dateFromMs !== null && ts < dateFromMs) return false;
        if (dateToMs !== null && ts > dateToMs) return false;
      }
    }
    if (searchLower) {
      const tokens = searchLower
        .split(/\s+/)
        .map((t) => t.replace(/^@/, '').trim())
        .filter(Boolean);
      const haystack = [
        ev.postText,
        ev.postAuthorHandle,
        ev.postAuthorName,
        ev.targetUsername,
        ev.targetDisplayName,
        ev.accountUsername,
        ev.postId,
        ev.postUrl,
        ev.targetUrl,
        ev.eventType,
        evPlatform,
        ev.sourceBrowser,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!tokens.every((token) => haystack.includes(token))) {
        return false;
      }
    }
    return true;
  });

  filtered.sort((a, b) => {
    const ta = Date.parse(getEffectiveTimestamp(a)) || 0;
    const tb = Date.parse(getEffectiveTimestamp(b)) || 0;
    if (ta !== tb) {
      return filter.sortOrder === 'newest' ? tb - ta : ta - tb;
    }
    return filter.sortOrder === 'newest'
      ? b.id.localeCompare(a.id)
      : a.id.localeCompare(b.id);
  });

  const pageSize = Math.max(1, filter.pageSize);
  const totalCount = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const safePage = Math.min(Math.max(1, filter.page), totalPages);
  const start = (safePage - 1) * pageSize;

  return {
    items: filtered.slice(start, start + pageSize),
    totalCount,
    page: safePage,
    pageSize,
    totalPages,
  };
}

export function computeActivityStats(
  allEvents: ActivityEvent[],
  pendingSyncCount = 0,
  lastSyncAt: string | null = null,
  lastBrowser: string | null = null
): ActivityStats {
  let totalLikes = 0;
  let totalUnlikes = 0;
  let totalDislikes = 0;
  let totalUndislikes = 0;
  let totalBookmarks = 0;
  let totalUnbookmarks = 0;
  let totalFollows = 0;
  let totalUnfollows = 0;
  let totalComments = 0;
  let archiveRecords = 0;
  let liveRecords = 0;

  for (const ev of allEvents) {
    if (ev.sourceOrigin === 'archive_import') archiveRecords++;
    else liveRecords++;

    switch (ev.eventType) {
      case 'like':
        totalLikes++;
        break;
      case 'unlike':
        totalUnlikes++;
        break;
      case 'dislike':
        totalDislikes++;
        break;
      case 'undislike':
        totalUndislikes++;
        break;
      case 'bookmark':
        totalBookmarks++;
        break;
      case 'unbookmark':
        totalUnbookmarks++;
        break;
      case 'follow':
        totalFollows++;
        break;
      case 'unfollow':
        totalUnfollows++;
        break;
      case 'comment':
        totalComments++;
        break;
    }
  }

  return {
    totalLikes,
    totalUnlikes,
    totalDislikes,
    totalUndislikes,
    totalBookmarks,
    totalUnbookmarks,
    totalFollows,
    totalUnfollows,
    totalComments,
    totalRecords: allEvents.length,
    archiveRecords,
    liveRecords,
    pendingSyncCount,
    lastSyncAt,
    lastBrowser,
  };
}

export function getActivityDisplayText(ev: ActivityEvent): string {
  const direct = ev.postText?.trim();
  if (direct) return direct;

  if (ev.rawMeta) {
    try {
      const parsed = JSON.parse(ev.rawMeta) as Record<string, unknown>;
      const metaTitle =
        typeof parsed.videoTitle === 'string'
          ? parsed.videoTitle.trim()
          : typeof parsed.title === 'string'
            ? parsed.title.trim()
            : '';
      if (metaTitle) return metaTitle;
    } catch {
      // ignore invalid meta json
    }
  }

  if (ev.targetDisplayName) {
    return `${ev.targetDisplayName} (@${ev.targetUsername ?? 'unknown'})`;
  }
  if (ev.targetUsername) {
    return `@${ev.targetUsername}`;
  }
  if (ev.targetUrl) return ev.targetUrl;
  if (ev.postUrl) return ev.postUrl;
  return 'No post text captured.';
}

export function parseRawMeta(rawMeta: string | null | undefined): {
  hasMedia: boolean;
  quotedPostUrl: string | null;
} {
  if (!rawMeta) return { hasMedia: false, quotedPostUrl: null };
  try {
    const parsed = JSON.parse(rawMeta) as Record<string, unknown>;
    return {
      hasMedia: Boolean(parsed.hasMedia),
      quotedPostUrl:
        typeof parsed.quotedPostUrl === 'string' && parsed.quotedPostUrl.startsWith('http')
          ? parsed.quotedPostUrl
          : null,
    };
  } catch {
    return { hasMedia: false, quotedPostUrl: null };
  }
}

export function deduplicateActivities(
  existing: ActivityEvent[],
  incoming: ActivityEvent[]
): { inserted: ActivityEvent[]; enriched: ActivityEvent[]; duplicateCount: number } {
  const byKey = new Map<string, ActivityEvent>();
  const seenIds = new Set<string>();
  for (const ev of existing) {
    byKey.set(ev.dedupeKey, ev);
    seenIds.add(ev.id);
  }
  const inserted: ActivityEvent[] = [];
  const enriched: ActivityEvent[] = [];
  let duplicateCount = 0;

  for (const ev of incoming) {
    const prev = byKey.get(ev.dedupeKey);
    if (prev || seenIds.has(ev.id)) {
      duplicateCount++;
      if (
        prev &&
        ((!prev.postText && ev.postText) ||
          (!prev.postAuthorHandle && ev.postAuthorHandle) ||
          (!prev.accountUsername && ev.accountUsername) ||
          (!prev.rawMeta && ev.rawMeta))
      ) {
        const merged: ActivityEvent = {
          ...prev,
          postText: prev.postText ?? ev.postText,
          postAuthorHandle: prev.postAuthorHandle ?? ev.postAuthorHandle,
          accountUsername: prev.accountUsername ?? ev.accountUsername,
          rawMeta: prev.rawMeta ?? ev.rawMeta,
        };
        byKey.set(prev.dedupeKey, merged);
        enriched.push(merged);
      }
      continue;
    }
    byKey.set(ev.dedupeKey, ev);
    seenIds.add(ev.id);
    inserted.push(ev);
  }

  return { inserted, enriched, duplicateCount };
}

function csvEscape(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeActivitiesToCsv(events: ActivityEvent[]): string {
  const headers = [
    'id',
    'event_type',
    'source_origin',
    'platform',
    'account_username',
    'post_id',
    'post_url',
    'post_author_handle',
    'post_text',
    'target_username',
    'target_url',
    'activity_at',
    'captured_at',
    'source_browser',
    'dedupe_key',
  ];
  const lines = [headers.join(',')];
  for (const ev of events) {
    lines.push(
      [
        csvEscape(ev.id),
        csvEscape(ev.eventType),
        csvEscape(ev.sourceOrigin),
        csvEscape(ev.platform ?? 'x'),
        csvEscape(ev.accountUsername),
        csvEscape(ev.postId),
        csvEscape(ev.postUrl),
        csvEscape(ev.postAuthorHandle),
        csvEscape(ev.postText),
        csvEscape(ev.targetUsername),
        csvEscape(ev.targetUrl),
        csvEscape(ev.activityAt),
        csvEscape(ev.capturedAt),
        csvEscape(ev.sourceBrowser),
        csvEscape(ev.dedupeKey),
      ].join(',')
    );
  }
  return lines.join('\n');
}

export function serializeActivitiesToJson(events: ActivityEvent[]): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      recordCount: events.length,
      activities: events,
    },
    null,
    2
  );
}
