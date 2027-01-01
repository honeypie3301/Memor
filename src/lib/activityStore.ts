import type {
  ActivityEvent,
  ActivityFilter,
  ActivityPage,
  ActivityStats,
  DeduplicateResult,
} from '../types/activity';
import {
  extractFacebookFollowTarget,
  normalizeFacebookReaction,
  parseFacebookUrl,
} from './facebookUtils';
import { normalizePlatformId } from './platforms/registry';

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
    const evPlatform = normalizePlatformId(ev.platform);
    if (
      filter.platform &&
      filter.platform !== 'all' &&
      evPlatform !== normalizePlatformId(filter.platform)
    ) {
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
      const { reactionType } = parseRawMeta(ev.rawMeta);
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
        reactionType,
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
  if (ev.platform === 'instagram' && ev.postUrl && /\/(?:p|reel|tv)\//.test(ev.postUrl)) return 'Caption unavailable';
  if (ev.targetUrl) return ev.targetUrl;
  if (ev.postUrl) return ev.postUrl;
  return 'No post text captured.';
}

export function parseRawMeta(rawMeta: string | null | undefined): {
  hasMedia: boolean;
  quotedPostUrl: string | null;
  reactionType: string | null;
  discordAction?: string;
  discordLocation?: string;
} {
  if (!rawMeta) return { hasMedia: false, quotedPostUrl: null, reactionType: null };
  try {
    const parsed = JSON.parse(rawMeta) as Record<string, unknown>;
    const reactionType =
      typeof parsed.reactionType === 'string'
        ? normalizeFacebookReaction(parsed.reactionType) ?? (parsed.reactionType.trim().toLowerCase() || null)
        : null;
    return {
      hasMedia: Boolean(parsed.hasMedia),
      quotedPostUrl:
        typeof parsed.quotedPostUrl === 'string' && parsed.quotedPostUrl.startsWith('http')
          ? parsed.quotedPostUrl
          : null,
      reactionType,
      ...(typeof parsed.discordAction === 'string' ? {
        discordAction: parsed.discordAction,
        discordLocation: [parsed.guildLabel, parsed.channelLabel].filter((value) => typeof value === 'string' && value.trim()).join(' / '),
      } : {}),
    };
  } catch {
    return { hasMedia: false, quotedPostUrl: null, reactionType: null };
  }
}

const X_BACKFILL_EVENT_TYPES = new Set([
  'like',
  'unlike',
  'bookmark',
  'unbookmark',
  'comment',
]);

const LEGACY_PLACEHOLDER_CAPTIONS = new Set([
  'no post text captured.',
  'no post text recorded in source.',
]);

const LEGACY_MEDIA_PLACEHOLDER_RE =
  /^\[media\](?:\s*(?:@[a-z0-9_]{1,30}|image|photo|video|gif|embedded video|avatar|profile picture|画像|写真|動画))?$/i;

const CHROME_ONLY_CAPTION_RE =
  /^(?:[\s∅⊘•·]*(?:translated from [\p{L}\s()/-]{2,40}|auto[- ]translated(?:\s+from\s+[\p{L}\s()/-]{2,40})?|translated by grok)(?:\s*(?:show original|view original|see original|rate this translation))?|show original|view original|see original|translate post|see translation|rate this translation)$/iu;

export function stripXTranslationChrome(text: string): string {
  return text
    .replace(
      /^[\s∅⊘•·]*(?:auto[- ]translated|translated from [\p{L}\s()/-]{2,40})\s*(?:[•·|]\s*)?(?:show original|view original|see original|rate this translation|translated by grok)\s*/iu,
      ''
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function isMissingOrPlaceholderXCaption(text: string | null | undefined): boolean {
  if (text === null || text === undefined) return true;
  const trimmed = stripXTranslationChrome(String(text));
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (LEGACY_PLACEHOLDER_CAPTIONS.has(lower)) return true;
  if (LEGACY_MEDIA_PLACEHOLDER_RE.test(trimmed)) return true;
  if (CHROME_ONLY_CAPTION_RE.test(trimmed)) return true;
  return false;
}

export function extractXStatusIdFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = /\/status\/(\d+)/i.exec(url);
  return match ? match[1] : null;
}

function extractXHandleFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,30})(?:\/|$|\?)/i.exec(
    url.trim()
  );
  if (!match) return null;
  const handle = match[1];
  if (['i', 'intent', 'home', 'search'].includes(handle.toLowerCase())) return null;
  return handle;
}

export function normalizeXPostUrl(
  postId: string | null | undefined,
  postUrl: string | null | undefined,
  authorHandle?: string | null
): string | null {
  const id = (postId && /^\d+$/.test(postId.trim()) ? postId.trim() : null) ?? extractXStatusIdFromUrl(postUrl);
  if (id) {
    const handle =
      extractXHandleFromUrl(postUrl) ||
      (authorHandle ? authorHandle.trim().replace(/^@/, '') : '') ||
      '';
    if (handle && !['i', 'intent'].includes(handle.toLowerCase())) {
      return `https://x.com/${handle}/status/${id}`;
    }
    return `https://x.com/i/status/${id}`;
  }
  if (postUrl && /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i.test(postUrl.trim())) {
    return postUrl
      .trim()
      .replace(/^http:\/\//i, 'https://')
      .replace(/^https:\/\/(?:www\.)?twitter\.com\//i, 'https://x.com/')
      .replace(/\/(?:photo|video)\/\d+.*$/i, '')
      .split('?')[0]
      .split('#')[0];
  }
  return null;
}

function isEligibleXCaptionRow(ev: ActivityEvent): boolean {
  const platform = (ev.platform ?? 'x').trim().toLowerCase() || 'x';
  if (platform !== 'x') return false;
  if (!X_BACKFILL_EVENT_TYPES.has(ev.eventType)) return false;
  return Boolean(normalizeXPostUrl(ev.postId, ev.postUrl, ev.postAuthorHandle));
}

export function extractMissingXCaptionSummary(
  events: ActivityEvent[],
  limit = 50,
  backfillRequested = false
): {
  missingRows: number;
  uniquePostsCount: number;
  uniquePosts: Array<{ postId: string | null; postUrl: string; rowCount: number }>;
  backfillRequested: boolean;
} {
  let missingRows = 0;
  const groups = new Map<string, { postId: string | null; postUrl: string; rowCount: number }>();

  for (const ev of events) {
    if (!isEligibleXCaptionRow(ev)) continue;
    if (!isMissingOrPlaceholderXCaption(ev.postText)) continue;

    const postId =
      (ev.postId && /^\d+$/.test(ev.postId.trim()) ? ev.postId.trim() : null) ??
      extractXStatusIdFromUrl(ev.postUrl);
    const postUrl = normalizeXPostUrl(postId, ev.postUrl, ev.postAuthorHandle);
    if (!postUrl) continue;

    missingRows++;
    const key = postId ? `id:${postId}` : `url:${postUrl.toLowerCase()}`;
    const prev = groups.get(key);
    if (prev) {
      prev.rowCount++;
      if (prev.postUrl.includes('/i/status/') && !postUrl.includes('/i/status/')) {
        prev.postUrl = postUrl;
      }
    } else {
      groups.set(key, { postId: postId ?? null, postUrl, rowCount: 1 });
    }
  }

  const allTargets = Array.from(groups.values());
  return {
    missingRows,
    uniquePostsCount: allTargets.length,
    uniquePosts: allTargets.slice(0, Math.max(0, limit)),
    backfillRequested,
  };
}

export function applyXCaptionUpdatesInMemory(
  events: ActivityEvent[],
  updates: Array<{ postId: string | null; postUrl: string | null; postText: string }>
): {
  updatedEvents: ActivityEvent[];
  updatedRows: number;
  matchedPosts: number;
  skippedPosts: number;
} {
  const byId = new Map<string, string>();
  const byUrl = new Map<string, string>();
  let skippedPosts = 0;

  for (const u of updates) {
    const cleaned = stripXTranslationChrome(u.postText ?? '');
    if (isMissingOrPlaceholderXCaption(cleaned)) {
      skippedPosts++;
      continue;
    }
    const id =
      (u.postId && /^\d+$/.test(u.postId.trim()) ? u.postId.trim() : null) ??
      extractXStatusIdFromUrl(u.postUrl);
    const normUrl = normalizeXPostUrl(id, u.postUrl);
    if (!id && !normUrl) {
      skippedPosts++;
      continue;
    }
    if (id && !byId.has(id)) byId.set(id, cleaned);
    if (normUrl && !byUrl.has(normUrl.toLowerCase())) byUrl.set(normUrl.toLowerCase(), cleaned);
  }

  const matchedKeys = new Set<string>();
  const updatedEvents: ActivityEvent[] = [];

  for (const ev of events) {
    if (!isEligibleXCaptionRow(ev)) continue;
    if (!isMissingOrPlaceholderXCaption(ev.postText)) continue;

    const id =
      (ev.postId && /^\d+$/.test(ev.postId.trim()) ? ev.postId.trim() : null) ??
      extractXStatusIdFromUrl(ev.postUrl);
    const normUrl = normalizeXPostUrl(id, ev.postUrl, ev.postAuthorHandle);
    const replacement =
      (id ? byId.get(id) : undefined) ?? (normUrl ? byUrl.get(normUrl.toLowerCase()) : undefined);
    if (!replacement) continue;

    matchedKeys.add(id ? `id:${id}` : `url:${normUrl!.toLowerCase()}`);
    updatedEvents.push({
      ...ev,
      postText: replacement,
    });
  }

  return {
    updatedEvents,
    updatedRows: updatedEvents.length,
    matchedPosts: matchedKeys.size,
    skippedPosts,
  };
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

function isMissingCaptionForPlatform(platform: string, text: string | null | undefined): boolean {
  if (platform === 'x') return isMissingOrPlaceholderXCaption(text);
  return !text || !text.trim();
}

function extractTargetHandleForDedupe(
  platform: string,
  targetUsername: string | null | undefined,
  targetUrl: string | null | undefined
): string | null {
  if (platform === 'facebook') {
    const target = extractFacebookFollowTarget(targetUsername, targetUrl);
    if (target.targetUsername) return target.targetUsername.toLowerCase();
  }
  const direct = targetUsername?.trim().replace(/^@+/, '').toLowerCase();
  if (direct) return direct;
  const rawUrl = targetUrl?.trim();
  if (!rawUrl) return null;
  if (platform === 'x') {
    const h = extractXHandleFromUrl(rawUrl);
    if (h) return h.toLowerCase();
  }
  const withoutQuery = rawUrl.split(/[?#]/)[0].replace(/\/+$/, '');
  const seg = withoutQuery.split('/').pop()?.trim().replace(/^@+/, '').toLowerCase();
  return seg || null;
}

function normalizeGenericPostUrl(url: string | null | undefined): string | null {
  const trimmed = url?.trim();
  if (!trimmed) return null;
  const cleaned = trimmed.split('#')[0].replace(/\/+$/, '').toLowerCase();
  return cleaned || null;
}

export function buildCanonicalActivityKey(ev: ActivityEvent): string {
  const normPlatform = normalizePlatformId(ev.platform);
  if (['discord', 'reddit', 'github', 'instagram', 'pinterest', 'imdb', 'spotify'].includes(normPlatform)) return `id:${ev.id}`;
  const normEvent = ev.eventType.trim().toLowerCase();

  if (normEvent === 'follow' || normEvent === 'unfollow') {
    const handle = extractTargetHandleForDedupe(normPlatform, ev.targetUsername, ev.targetUrl);
    if (handle) return `${normPlatform}|${normEvent}|user:${handle}`;
    const url = normalizeGenericPostUrl(ev.targetUrl);
    if (url) return `${normPlatform}|${normEvent}|url:${url}`;
    return `id:${ev.id}`;
  }

  let postKey: string | null = null;
  if (normPlatform === 'x') {
    const numericId =
      (ev.postId && /^\d+$/.test(ev.postId.trim()) ? ev.postId.trim() : null) ??
      extractXStatusIdFromUrl(ev.postUrl);
    if (numericId) {
      postKey = `post:${numericId}`;
    } else if (ev.postId?.trim()) {
      postKey = `post:${ev.postId.trim().toLowerCase()}`;
    } else {
      const normUrl = normalizeXPostUrl(null, ev.postUrl, ev.postAuthorHandle);
      if (normUrl) postKey = `url:${normUrl.toLowerCase()}`;
    }
  } else if (normPlatform === 'facebook') {
    const parsedUrl = parseFacebookUrl(ev.postUrl);
    const fbId = ev.postId?.trim() || parsedUrl.postId;
    if (fbId) {
      postKey = `post:${fbId.toLowerCase()}`;
    } else if (parsedUrl.postUrl) {
      postKey = `url:${parsedUrl.postUrl.toLowerCase()}`;
    } else {
      const normUrl = normalizeGenericPostUrl(ev.postUrl);
      if (normUrl) postKey = `url:${normUrl}`;
    }
  } else {
    if (ev.postId?.trim()) {
      postKey = `post:${ev.postId.trim().toLowerCase()}`;
    } else {
      const normUrl = normalizeGenericPostUrl(ev.postUrl);
      if (normUrl) postKey = `url:${normUrl}`;
    }
  }

  if (normEvent === 'comment') {
    const normText = (ev.postText ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (postKey && normText && !isMissingCaptionForPlatform(normPlatform, normText)) {
      return `${normPlatform}|comment|${postKey}|${normText}`;
    }
    return `id:${ev.id}`;
  }

  return postKey ? `${normPlatform}|${normEvent}|${postKey}` : `id:${ev.id}`;
}

interface DedupeMeta {
  ev: ActivityEvent;
  hasActivityAt: boolean;
  originRank: number;
  effectiveTsMs: number;
  richnessScore: number;
  dirty: boolean;
  dupCount: number;
}

function scoreEventForDedupe(ev: ActivityEvent): DedupeMeta {
  const normPlat = normalizePlatformId(ev.platform);
  const hasActivityAt = Boolean(ev.activityAt && ev.activityAt.trim());
  const originRank =
    ev.sourceOrigin === 'live_extension' ? (ev.dedupeKey.startsWith('live:') ? 3 : 2) : 1;
  const tsStr = hasActivityAt ? ev.activityAt! : ev.capturedAt;
  const parsedTs = Date.parse(tsStr);
  const effectiveTsMs = Number.isNaN(parsedTs) ? Number.MAX_SAFE_INTEGER : parsedTs;

  let richnessScore = 0;
  if (!isMissingCaptionForPlatform(normPlat, ev.postText)) richnessScore += 3;
  if (ev.postAuthorHandle?.trim()) richnessScore += 2;
  if (ev.postUrl?.trim()) richnessScore += 1;
  if (ev.accountUsername?.trim()) richnessScore += 1;
  if (ev.rawMeta) richnessScore += 1;

  return {
    ev: { ...ev },
    hasActivityAt,
    originRank,
    effectiveTsMs,
    richnessScore,
    dirty: false,
    dupCount: 0,
  };
}

function isBetterDedupeSurvivor(
  cand: DedupeMeta,
  existing: DedupeMeta,
  latestUndoTs: number | undefined
): boolean {
  if (cand.hasActivityAt !== existing.hasActivityAt) return cand.hasActivityAt;
  if (cand.originRank !== existing.originRank) return cand.originRank > existing.originRank;
  if (cand.effectiveTsMs !== existing.effectiveTsMs) {
    const minTs = Math.min(cand.effectiveTsMs, existing.effectiveTsMs);
    const maxTs = Math.max(cand.effectiveTsMs, existing.effectiveTsMs);
    const hasInterveningUndo =
      latestUndoTs !== undefined && latestUndoTs > minTs && latestUndoTs <= maxTs;
    return hasInterveningUndo
      ? cand.effectiveTsMs > existing.effectiveTsMs
      : cand.effectiveTsMs < existing.effectiveTsMs;
  }
  return cand.richnessScore > existing.richnessScore;
}

function mergeDedupeMetadata(winner: DedupeMeta, donor: ActivityEvent): void {
  const normPlat = normalizePlatformId(winner.ev.platform);

  if (
    isMissingCaptionForPlatform(normPlat, winner.ev.postText) &&
    !isMissingCaptionForPlatform(normPlat, donor.postText)
  ) {
    winner.ev.postText = donor.postText;
    winner.dirty = true;
  }

  const fields: Array<
    | 'accountUsername'
    | 'accountDisplayName'
    | 'postUrl'
    | 'postAuthorHandle'
    | 'postAuthorName'
    | 'targetUsername'
    | 'targetDisplayName'
    | 'targetUrl'
    | 'activityAt'
    | 'sourceBrowser'
    | 'rawMeta'
  > = [
    'accountUsername',
    'accountDisplayName',
    'postUrl',
    'postAuthorHandle',
    'postAuthorName',
    'targetUsername',
    'targetDisplayName',
    'targetUrl',
    'activityAt',
    'sourceBrowser',
    'rawMeta',
  ];

  for (const field of fields) {
    const cur = winner.ev[field];
    const incoming = donor[field];
    if ((!cur || !String(cur).trim()) && incoming && String(incoming).trim()) {
      winner.ev[field] = incoming;
      winner.dirty = true;
    }
  }
}

export function deduplicateDatabaseRecords(events: ActivityEvent[]): {
  kept: ActivityEvent[];
  enriched: ActivityEvent[];
  deletedIds: string[];
  result: DeduplicateResult;
} {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const undoMaxTs = new Map<string, number>();

  for (const ev of events) {
    const posType =
      ev.eventType === 'unlike'
        ? 'like'
        : ev.eventType === 'unbookmark'
          ? 'bookmark'
          : ev.eventType === 'unfollow'
            ? 'follow'
            : ev.eventType === 'undislike'
              ? 'dislike'
              : null;
    if (!posType) continue;
    const posKey = buildCanonicalActivityKey({ ...ev, eventType: posType });
    if (posKey.startsWith('id:')) continue;
    const parsed = Date.parse(ev.activityAt?.trim() ? ev.activityAt : ev.capturedAt);
    const ts = Number.isNaN(parsed) ? Number.MAX_SAFE_INTEGER : parsed;
    const prev = undoMaxTs.get(posKey);
    if (prev === undefined || ts > prev) undoMaxTs.set(posKey, ts);
  }

  const survivors = new Map<string, DedupeMeta>();
  const deletedIds: string[] = [];
  let duplicateGroups = 0;

  for (const ev of events) {
    const cand = scoreEventForDedupe(ev);
    const key = buildCanonicalActivityKey(ev);
    const existing = survivors.get(key);
    if (!existing) {
      survivors.set(key, cand);
      continue;
    }
    if (existing.dupCount === 0) duplicateGroups++;
    const latestUndo = undoMaxTs.get(key);
    if (isBetterDedupeSurvivor(cand, existing, latestUndo)) {
      const prevDupCount = existing.dupCount;
      const prevId = existing.ev.id;
      mergeDedupeMetadata(cand, existing.ev);
      cand.dupCount = prevDupCount + 1;
      deletedIds.push(prevId);
      survivors.set(key, cand);
    } else {
      mergeDedupeMetadata(existing, cand.ev);
      existing.dupCount += 1;
      deletedIds.push(cand.ev.id);
    }
  }

  const kept: ActivityEvent[] = [];
  const enriched: ActivityEvent[] = [];
  for (const surv of survivors.values()) {
    kept.push(surv.ev);
    if (surv.dirty) enriched.push(surv.ev);
  }

  const elapsedMs = Math.max(
    0,
    Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - started)
  );

  return {
    kept,
    enriched,
    deletedIds,
    result: {
      scannedRows: events.length,
      duplicateGroups,
      deletedCount: deletedIds.length,
      enrichedCount: enriched.length,
      remainingRows: kept.length,
      elapsedMs,
    },
  };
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
