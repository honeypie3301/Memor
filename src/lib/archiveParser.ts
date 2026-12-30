import { unzipSync, strFromU8 } from 'fflate';
import type { ActivityEvent, ActivityEventType } from '../types/activity';
import { registerSocialPlatform } from './platforms/registry';

export interface ParsedArchiveResult {
  events: ActivityEvent[];
  skippedCount: number;
  errorCount: number;
  errors: string[];
  detectedFiles: string[];
}

const VALID_YTD_PREFIX = /^\s*(?:window\.YTD\.[a-zA-Z0-9_]+\.part\d+\s*=\s*|var\s+\w+\s*=\s*)/;

export function unwrapXArchiveJs(rawContent: string): unknown {
  const trimmed = rawContent.trim();
  if (!trimmed) {
    throw new Error('Empty archive file');
  }
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    return JSON.parse(trimmed);
  }
  const stripped = trimmed.replace(VALID_YTD_PREFIX, '').replace(/;\s*$/, '').trim();
  return JSON.parse(stripped);
}

function normalizeTweetUrl(tweetId: string | null, expandedUrl: string | null): string | null {
  if (expandedUrl && /^https:\/\/(x|twitter)\.com\//i.test(expandedUrl)) {
    return expandedUrl;
  }
  if (tweetId) {
    return `https://x.com/i/web/status/${tweetId}`;
  }
  return null;
}

function extractHandleFromUrl(url: string | null): string | null {
  if (!url) return null;
  const match = /^https?:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,30})(?:\/status\/\d+)?/i.exec(url);
  if (!match) return null;
  const candidate = match[1];
  if (candidate.toLowerCase() === 'i' || candidate.toLowerCase() === 'intent') {
    return null;
  }
  return candidate;
}

function extractPostIdFromUrl(url: string | null): string | null {
  if (!url) return null;
  const match = /\/status\/(\d+)/.exec(url);
  return match ? match[1] : null;
}

function safeId(prefix: string, uniqueSeed: string): string {
  return `${prefix}_${uniqueSeed.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64)}`;
}

export function buildArchiveDedupeKey(
  eventType: ActivityEventType,
  postId: string | null,
  targetUsername: string | null,
  fallbackId: string
): string {
  if (postId) {
    return `archive:${eventType}:post:${postId}`;
  }
  if (targetUsername) {
    return `archive:${eventType}:user:${targetUsername.toLowerCase()}`;
  }
  return `archive:${eventType}:raw:${fallbackId}`;
}

function extractArchiveRawMeta(
  obj: Record<string, unknown>,
  expandedUrl: string | null
): string | null {
  let hasMedia = Boolean(
    expandedUrl && (expandedUrl.includes('/photo/') || expandedUrl.includes('/video/'))
  );
  let quotedPostUrl: string | null = null;

  const ext =
    (obj.extendedEntities && typeof obj.extendedEntities === 'object'
      ? (obj.extendedEntities as Record<string, unknown>)
      : null) ||
    (obj.entities && typeof obj.entities === 'object'
      ? (obj.entities as Record<string, unknown>)
      : null);

  if (ext) {
    if (Array.isArray(ext.media) && ext.media.length > 0) {
      hasMedia = true;
    }
    if (Array.isArray(ext.urls)) {
      for (const entry of ext.urls) {
        if (entry && typeof entry === 'object') {
          const rec = entry as Record<string, unknown>;
          const candidate =
            typeof rec.expanded_url === 'string'
              ? rec.expanded_url
              : typeof rec.expandedUrl === 'string'
                ? rec.expandedUrl
                : null;
          if (
            candidate &&
            /^https?:\/\/(x|twitter)\.com\/[^/]+\/status\/\d+/i.test(candidate)
          ) {
            quotedPostUrl = candidate;
            break;
          }
        }
      }
    }
  }

  if (!hasMedia && !quotedPostUrl) return null;
  return JSON.stringify({ platform: 'x', hasMedia, quotedPostUrl });
}

export function parseLikesEntries(
  payload: unknown,
  capturedAt: string
): { events: ActivityEvent[]; skipped: number } {
  if (!Array.isArray(payload)) {
    return { events: [], skipped: 1 };
  }
  const events: ActivityEvent[] = [];
  let skipped = 0;

  for (const item of payload) {
    const obj = (item && typeof item === 'object' ? (item as Record<string, unknown>) : null);
    const like = (obj?.like && typeof obj.like === 'object' ? (obj.like as Record<string, unknown>) : obj);
    if (!like) {
      skipped++;
      continue;
    }
    const expandedUrl = typeof like.expandedUrl === 'string' ? like.expandedUrl : null;
    const rawTweetId = typeof like.tweetId === 'string' ? like.tweetId : extractPostIdFromUrl(expandedUrl);
    if (!rawTweetId && !expandedUrl) {
      skipped++;
      continue;
    }
    const fullText = typeof like.fullText === 'string' ? like.fullText : null;
    const postUrl = normalizeTweetUrl(rawTweetId, expandedUrl);
    const authorHandle = extractHandleFromUrl(expandedUrl);

    // X's like.js archive never provides the timestamp when the user liked the post.
    // Strictly preserve unknown activityAt as null.
    events.push({
      id: safeId('arch_like', rawTweetId ?? String(events.length)),
      platform: 'x',
      eventType: 'like',
      sourceOrigin: 'archive_import',
      accountUsername: null,
      accountDisplayName: null,
      postId: rawTweetId,
      postUrl,
      postText: fullText,
      postAuthorHandle: authorHandle,
      postAuthorName: null,
      targetUsername: null,
      targetDisplayName: null,
      targetUrl: null,
      activityAt: null,
      capturedAt,
      sourceBrowser: 'x_archive',
      dedupeKey: buildArchiveDedupeKey('like', rawTweetId, null, String(events.length)),
      rawMeta: extractArchiveRawMeta(like, expandedUrl),
    });
  }

  return { events, skipped };
}

export function parseFollowingEntries(
  payload: unknown,
  capturedAt: string
): { events: ActivityEvent[]; skipped: number } {
  if (!Array.isArray(payload)) {
    return { events: [], skipped: 1 };
  }
  const events: ActivityEvent[] = [];
  let skipped = 0;

  for (const item of payload) {
    const obj = (item && typeof item === 'object' ? (item as Record<string, unknown>) : null);
    const following = (
      obj?.following && typeof obj.following === 'object'
        ? (obj.following as Record<string, unknown>)
        : obj
    );
    if (!following) {
      skipped++;
      continue;
    }
    const accountId = typeof following.accountId === 'string' ? following.accountId : null;
    const userLink = typeof following.userLink === 'string' ? following.userLink : null;
    const username =
      typeof following.screenName === 'string'
        ? following.screenName
        : typeof following.username === 'string'
          ? following.username
          : extractHandleFromUrl(userLink);

    if (!accountId && !username && !userLink) {
      skipped++;
      continue;
    }

    const targetUrl =
      userLink && /^https?:\/\/(x|twitter)\.com\//i.test(userLink)
        ? userLink
        : username
          ? `https://x.com/${username}`
          : accountId
            ? `https://x.com/i/user/${accountId}`
            : null;

    // X's following.js omits when the user followed the account.
    events.push({
      id: safeId('arch_follow', accountId ?? username ?? String(events.length)),
      platform: 'x',
      eventType: 'follow',
      sourceOrigin: 'archive_import',
      accountUsername: null,
      accountDisplayName: null,
      postId: null,
      postUrl: null,
      postText: null,
      postAuthorHandle: null,
      postAuthorName: null,
      targetUsername: username,
      targetDisplayName: null,
      targetUrl,
      activityAt: null,
      capturedAt,
      sourceBrowser: 'x_archive',
      dedupeKey: buildArchiveDedupeKey(
        'follow',
        null,
        username ?? accountId,
        accountId ?? String(events.length)
      ),
      rawMeta: accountId ? JSON.stringify({ accountId }) : null,
    });
  }

  return { events, skipped };
}

export function parseBookmarkEntries(
  payload: unknown,
  capturedAt: string
): { events: ActivityEvent[]; skipped: number } {
  if (!Array.isArray(payload)) {
    return { events: [], skipped: 1 };
  }
  const events: ActivityEvent[] = [];
  let skipped = 0;

  for (const item of payload) {
    const obj = (item && typeof item === 'object' ? (item as Record<string, unknown>) : null);
    const bm = (
      obj?.bookmark && typeof obj.bookmark === 'object'
        ? (obj.bookmark as Record<string, unknown>)
        : obj
    );
    if (!bm) {
      skipped++;
      continue;
    }
    const expandedUrl =
      typeof bm.expandedUrl === 'string'
        ? bm.expandedUrl
        : typeof bm.url === 'string'
          ? bm.url
          : null;
    const rawTweetId =
      typeof bm.tweetId === 'string'
        ? bm.tweetId
        : typeof bm.id_str === 'string'
          ? bm.id_str
          : extractPostIdFromUrl(expandedUrl);

    if (!rawTweetId && !expandedUrl) {
      skipped++;
      continue;
    }

    const fullText =
      typeof bm.fullText === 'string'
        ? bm.fullText
        : typeof bm.text === 'string'
          ? bm.text
          : null;
    const postUrl = normalizeTweetUrl(rawTweetId, expandedUrl);
    const authorHandle =
      typeof bm.authorHandle === 'string' ? bm.authorHandle : extractHandleFromUrl(expandedUrl);

    // Only accept an explicit bookmark timestamp if explicitly labeled as bookmarkedAt/eventTime;
    // never confuse tweet createdAt with bookmark time.
    const explicitBookmarkTime =
      typeof bm.bookmarkedAt === 'string' && !Number.isNaN(Date.parse(bm.bookmarkedAt))
        ? new Date(bm.bookmarkedAt).toISOString()
        : null;

    events.push({
      id: safeId('arch_bm', rawTweetId ?? String(events.length)),
      platform: 'x',
      eventType: 'bookmark',
      sourceOrigin: 'archive_import',
      accountUsername: null,
      accountDisplayName: null,
      postId: rawTweetId,
      postUrl,
      postText: fullText,
      postAuthorHandle: authorHandle,
      postAuthorName: null,
      targetUsername: null,
      targetDisplayName: null,
      targetUrl: null,
      activityAt: explicitBookmarkTime,
      capturedAt,
      sourceBrowser: 'x_archive',
      dedupeKey: buildArchiveDedupeKey('bookmark', rawTweetId, null, String(events.length)),
      rawMeta: extractArchiveRawMeta(bm, expandedUrl),
    });
  }

  return { events, skipped };
}

export function classifyArchiveFileName(fileName: string): 'like' | 'following' | 'bookmark' | 'account' | null {
  const base = fileName.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  if (/^like(\.part\d+)?\.(js|json)$/.test(base) || /^likes?(\.part\d+)?\.(js|json)$/.test(base)) {
    return 'like';
  }
  if (/^following(\.part\d+)?\.(js|json)$/.test(base)) {
    return 'following';
  }
  if (/^bookmarks?(\.part\d+)?\.(js|json)$/.test(base)) {
    return 'bookmark';
  }
  if (/^account(\.part\d+)?\.(js|json)$/.test(base)) {
    return 'account';
  }
  return null;
}

export function parseArchiveFileEntry(
  fileName: string,
  content: string,
  capturedAt = new Date().toISOString()
): { events: ActivityEvent[]; skipped: number; accountUsername?: string | null; accountDisplayName?: string | null } {
  const kind = classifyArchiveFileName(fileName);
  if (!kind) {
    return { events: [], skipped: 0 };
  }
  const parsed = unwrapXArchiveJs(content);
  if (kind === 'account') {
    if (Array.isArray(parsed) && parsed[0] && typeof parsed[0] === 'object') {
      const root = parsed[0] as Record<string, unknown>;
      const acc = (root.account && typeof root.account === 'object' ? root.account : root) as Record<
        string,
        unknown
      >;
      return {
        events: [],
        skipped: 0,
        accountUsername: typeof acc.username === 'string' ? acc.username : null,
        accountDisplayName: typeof acc.accountDisplayName === 'string' ? acc.accountDisplayName : null,
      };
    }
    return { events: [], skipped: 0 };
  }
  if (kind === 'like') return parseLikesEntries(parsed, capturedAt);
  if (kind === 'following') return parseFollowingEntries(parsed, capturedAt);
  return parseBookmarkEntries(parsed, capturedAt);
}

export function parseXArchiveZipBytes(
  zipBytes: Uint8Array,
  capturedAt = new Date().toISOString()
): ParsedArchiveResult {
  const entries = unzipSync(zipBytes);
  const allEvents: ActivityEvent[] = [];
  const detectedFiles: string[] = [];
  const errors: string[] = [];
  let skippedCount = 0;
  let errorCount = 0;
  let accountUsername: string | null = null;
  let accountDisplayName: string | null = null;

  const entryNames = Object.keys(entries).sort();
  // First pass: extract account metadata if present
  for (const name of entryNames) {
    if (classifyArchiveFileName(name) === 'account') {
      try {
        detectedFiles.push(name);
        const res = parseArchiveFileEntry(name, strFromU8(entries[name]), capturedAt);
        if (res.accountUsername) accountUsername = res.accountUsername;
        if (res.accountDisplayName) accountDisplayName = res.accountDisplayName;
      } catch (err) {
        errorCount++;
        errors.push(`${name}: ${err instanceof Error ? err.message : 'Failed to parse account file'}`);
      }
    }
  }

  for (const name of entryNames) {
    const kind = classifyArchiveFileName(name);
    if (!kind || kind === 'account') continue;
    detectedFiles.push(name);
    try {
      const text = strFromU8(entries[name]);
      const res = parseArchiveFileEntry(name, text, capturedAt);
      skippedCount += res.skipped;
      for (const ev of res.events) {
        allEvents.push({
          ...ev,
          accountUsername: ev.accountUsername ?? accountUsername,
          accountDisplayName: ev.accountDisplayName ?? accountDisplayName,
        });
      }
    } catch (err) {
      errorCount++;
      errors.push(`${name}: ${err instanceof Error ? err.message : 'Invalid archive JSON/JS'}`);
    }
  }

  return {
    events: allEvents,
    skippedCount,
    errorCount,
    errors,
    detectedFiles,
  };
}

registerSocialPlatform({
  id: 'x',
  label: 'X (Twitter)',
  hostPatterns: ['https://x.com/*', 'https://twitter.com/*'],
  archiveSupport: true,
  liveExtensionSupport: true,
  supportedEvents: ['like', 'unlike', 'bookmark', 'unbookmark', 'follow', 'unfollow'],
  archiveParser: {
    canHandleEntry: (fileName) => classifyArchiveFileName(fileName) !== null,
    parseZipBytes: parseXArchiveZipBytes,
    parseFileEntry: parseArchiveFileEntry,
  },
});
