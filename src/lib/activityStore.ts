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
      if (!haystack.includes(searchLower)) {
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
  let totalBookmarks = 0;
  let totalUnbookmarks = 0;
  let totalFollows = 0;
  let totalUnfollows = 0;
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
    }
  }

  return {
    totalLikes,
    totalUnlikes,
    totalBookmarks,
    totalUnbookmarks,
    totalFollows,
    totalUnfollows,
    totalRecords: allEvents.length,
    archiveRecords,
    liveRecords,
    pendingSyncCount,
    lastSyncAt,
    lastBrowser,
  };
}

export function deduplicateActivities(
  existing: ActivityEvent[],
  incoming: ActivityEvent[]
): { inserted: ActivityEvent[]; duplicateCount: number } {
  const seenKeys = new Set(existing.map((e) => e.dedupeKey));
  const seenIds = new Set(existing.map((e) => e.id));
  const inserted: ActivityEvent[] = [];
  let duplicateCount = 0;

  for (const ev of incoming) {
    if (seenKeys.has(ev.dedupeKey) || seenIds.has(ev.id)) {
      duplicateCount++;
      continue;
    }
    seenKeys.add(ev.dedupeKey);
    seenIds.add(ev.id);
    inserted.push(ev);
  }

  return { inserted, duplicateCount };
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
