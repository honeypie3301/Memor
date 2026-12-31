import { unzipSync, strFromU8 } from 'fflate';
import type { ActivityEvent } from '../types/activity';
import type { ParsedArchiveResult } from './archiveParser';
import {
  decodeFacebookMojibake,
  extractFacebookFollowTarget,
  normalizeFacebookReaction,
  parseFacebookUrl,
} from './facebookUtils';
import { registerSocialPlatform } from './platforms/registry';

export type FacebookArchiveKind = 'like' | 'bookmark' | 'follow' | 'comment' | 'account';

function hashStr(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function decodeTreeStrings(value: unknown): unknown {
  if (typeof value === 'string') {
    return decodeFacebookMojibake(value);
  }
  if (Array.isArray(value)) {
    return value.map(decodeTreeStrings);
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[decodeFacebookMojibake(k)] = decodeTreeStrings(v);
    }
    return out;
  }
  return value;
}

function unixToIso(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    const ms = raw > 1e12 ? raw : raw * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (typeof raw === 'string' && raw.trim()) {
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      const ms = num > 1e12 ? num : num * 1000;
      const d = new Date(ms);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

function collectLabelValues(
  node: unknown,
  out: Array<{ label: string; value: string; href: string | null }>
): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectLabelValues(item, out);
    return;
  }
  const rec = node as Record<string, unknown>;
  if (typeof rec.label === 'string') {
    const val = typeof rec.value === 'string' ? rec.value.trim() : '';
    const href =
      typeof rec.href === 'string'
        ? rec.href.trim()
        : val.startsWith('http://') || val.startsWith('https://')
          ? val
          : null;
    if (val || href) {
      out.push({ label: rec.label.trim().toLowerCase(), value: val, href });
    }
  }
  if (Array.isArray(rec.dict)) collectLabelValues(rec.dict, out);
  if (Array.isArray(rec.vec)) collectLabelValues(rec.vec, out);
}

function firstUrlFromItem(item: Record<string, unknown>): string | null {
  for (const key of ['uri', 'url', 'href', 'permalink']) {
    const v = item[key];
    if (typeof v === 'string' && /^https?:\/\//i.test(v.trim())) {
      return v.trim();
    }
  }
  if (Array.isArray(item.attachments)) {
    for (const att of item.attachments) {
      if (!att || typeof att !== 'object') continue;
      const data = (att as Record<string, unknown>).data;
      if (Array.isArray(data)) {
        for (const d of data) {
          if (!d || typeof d !== 'object') continue;
          const ext = (d as Record<string, unknown>).external_context;
          if (ext && typeof ext === 'object') {
            const url = (ext as Record<string, unknown>).url;
            if (typeof url === 'string' && /^https?:\/\//i.test(url.trim())) {
              return url.trim();
            }
          }
          const uri = (d as Record<string, unknown>).uri;
          if (typeof uri === 'string' && /^https?:\/\//i.test(uri.trim())) {
            return uri.trim();
          }
        }
      }
    }
  }
  if (Array.isArray(item.label_values)) {
    const pairs: Array<{ label: string; value: string; href: string | null }> = [];
    collectLabelValues(item.label_values, pairs);
    const hit = pairs.find((p) => p.href && !p.href.includes('/l.php?'));
    if (hit?.href) return hit.href;
    const anyHref = pairs.find((p) => p.href);
    if (anyHref?.href) return anyHref.href;
  }
  return null;
}

function looksLikeXArchiveItem(arr: unknown[]): boolean {
  const first = arr.find((v) => v && typeof v === 'object') as Record<string, unknown> | undefined;
  if (!first) return false;
  return Boolean(first.like || first.following || first.bookmark || first.account || first.tweetId);
}

export function classifyFacebookArchiveFileName(fileName: string): FacebookArchiveKind | null {
  const normalized = fileName.replace(/\\/g, '/').toLowerCase();
  const base = normalized.split('/').pop() ?? '';
  if (!base.endsWith('.json')) return null;
  const stem = base.replace(/\.json$/, '');
  const isInFbTree =
    normalized.includes('your_facebook_activity/') ||
    normalized.includes('connections/') ||
    normalized.includes('personal_information/') ||
    normalized.includes('likes_and_reactions/') ||
    normalized.includes('comments_and_reactions/') ||
    normalized.includes('saved_items_and_collections/') ||
    normalized.includes('followers_and_following/') ||
    normalized.includes('following_and_followers/');

  if (
    /^(?:profile_information|personal_information)(?:_\d+)?$/.test(stem)
  ) {
    return 'account';
  }
  if (
    /^(?:likes_and_reactions|posts_and_comments|comments_and_reactions|pages|pages_you_ve_liked|liked_pages|reactions)(?:_\d+)?$/.test(
      stem
    )
  ) {
    return 'like';
  }
  if (/^saved_items(?:_and_collections)?(?:_\d+)?$/.test(stem)) {
    return 'bookmark';
  }
  if (
    /^(?:who_you_follow|pages_followed|pages_and_profiles_you_follow|followers_and_following|following_and_followers)(?:_\d+)?$/.test(
      stem
    ) ||
    (isInFbTree && /^following(?:_\d+)?$/.test(stem))
  ) {
    return 'follow';
  }
  if (/^(?:post_comments|group_comments|comments)(?:_\d+)?$/.test(stem)) {
    return 'comment';
  }
  if (isInFbTree && stem.includes('saved')) return 'bookmark';
  if (isInFbTree && (stem.includes('reaction') || stem.includes('like'))) return 'like';
  if (isInFbTree && stem.includes('follow')) return 'follow';
  if (isInFbTree && stem.includes('comment')) return 'comment';

  return null;
}

function detectFacebookKindByPayload(
  parsed: unknown,
  fileName: string
): FacebookArchiveKind | null {
  const byName = classifyFacebookArchiveFileName(fileName);
  if (byName) return byName;

  if (Array.isArray(parsed)) {
    if (looksLikeXArchiveItem(parsed)) return null;
    const sample = parsed.find((v) => v && typeof v === 'object') as Record<string, unknown> | undefined;
    if (!sample) return null;
    if (Array.isArray(sample.label_values)) {
      const joined = JSON.stringify(sample.label_values).toLowerCase();
      if (joined.includes('reaction') || joined.includes('"liked"')) return 'like';
      if (joined.includes('saved')) return 'bookmark';
      if (joined.includes('comment')) return 'comment';
    }
    return null;
  }

  if (!parsed || typeof parsed !== 'object') return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.reactions_v2 || obj.likes_and_reactions || obj.page_likes_v2 || obj.liked_pages_v2 || obj.reactions) {
    return 'like';
  }
  if (obj.saves_v2 || obj.saved_items_v2 || obj.saved_items || obj.saved_collections) {
    return 'bookmark';
  }
  if (obj.following_v2 || obj.pages_followed_v2 || (obj.following && !looksLikeXArchiveItem(Array.isArray(obj.following) ? obj.following : []))) {
    return 'follow';
  }
  if (obj.comments_v2 || obj.group_comments_v2 || obj.comments) {
    return 'comment';
  }
  if (obj.profile_v2 || obj.profile_information_v2) {
    return 'account';
  }
  return null;
}

function extractEntriesList(parsed: unknown): Record<string, unknown>[] {
  if (Array.isArray(parsed)) {
    return parsed.filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'));
  }
  if (!parsed || typeof parsed !== 'object') return [];
  const obj = parsed as Record<string, unknown>;
  for (const value of Object.values(obj)) {
    if (Array.isArray(value)) {
      return value.filter((v): v is Record<string, unknown> => Boolean(v && typeof v === 'object'));
    }
  }
  return [];
}

function extractTargetAuthorFromTitle(title: string | null): string | null {
  if (!title) return null;
  const match =
    /(?:liked|reacted to|saved|commented on)\s+(?:a\s+(?:post|photo|video|link|reel)\s+(?:by|from)\s+)?([^'’\n.]+?)(?:'s|’s|\.|$)/i.exec(
      title
    );
  if (match && match[1]) {
    const candidate = match[1].trim();
    if (candidate && candidate.toLowerCase() !== 'a' && candidate.toLowerCase() !== 'an') {
      return candidate;
    }
  }
  return null;
}

export function parseFacebookArchiveFileEntry(
  fileName: string,
  rawContent: string,
  capturedAt = new Date().toISOString()
): {
  events: ActivityEvent[];
  skipped: number;
  accountUsername?: string | null;
  accountDisplayName?: string | null;
} {
  const trimmed = rawContent.trim();
  if (!trimmed) return { events: [], skipped: 0 };
  const parsedRaw = JSON.parse(trimmed) as unknown;
  const parsed = decodeTreeStrings(parsedRaw);

  const kind = detectFacebookKindByPayload(parsed, fileName);
  if (!kind) {
    return { events: [], skipped: 0 };
  }

  if (kind === 'account') {
    const obj = (Array.isArray(parsed) ? parsed[0] : parsed) as Record<string, unknown> | undefined;
    const profile = (obj?.profile_v2 || obj?.profile_information_v2 || obj) as
      | Record<string, unknown>
      | undefined;
    const nameObj = (profile?.name && typeof profile.name === 'object' ? profile.name : null) as
      | Record<string, unknown>
      | null;
    const fullName =
      (typeof nameObj?.full_name === 'string' && nameObj.full_name.trim()) ||
      (typeof profile?.full_name === 'string' && profile.full_name.trim()) ||
      null;
    const username =
      (typeof profile?.username === 'string' && profile.username.trim()) ||
      (typeof profile?.profile_uri === 'string'
        ? parseFacebookUrl(profile.profile_uri).authorHandle
        : null);
    return {
      events: [],
      skipped: 0,
      accountUsername: username,
      accountDisplayName: fullName,
    };
  }

  const items = extractEntriesList(parsed);
  const events: ActivityEvent[] = [];
  let skipped = 0;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const pairs: Array<{ label: string; value: string; href: string | null }> = [];
    if (Array.isArray(item.label_values)) {
      collectLabelValues(item.label_values, pairs);
    }

    const rawTs =
      item.timestamp ??
      item.stash_time ??
      (Array.isArray(item.data) && item.data[0] && typeof item.data[0] === 'object'
        ? ((item.data[0] as Record<string, unknown>).comment as Record<string, unknown> | undefined)?.timestamp
        : undefined);
    const activityAt = unixToIso(rawTs);
    const rawTitle =
      (typeof item.title === 'string' && item.title.trim()) ||
      pairs.find((p) => p.label.includes('title') || p.label === 'name')?.value ||
      null;
    const rawUrl = firstUrlFromItem(item);
    const urlInfo = parseFacebookUrl(rawUrl);

    if (kind === 'follow') {
      const rawName =
        (typeof item.name === 'string' && item.name.trim()) ||
        (typeof item.value === 'string' && item.value.trim()) ||
        pairs.find((p) => p.label === 'name' || p.label.includes('profile') || p.label.includes('page'))?.value ||
        rawTitle;
      const followTarget = extractFacebookFollowTarget(
        urlInfo.authorHandle || (rawName ? rawName.replace(/\s+/g, '') : null),
        urlInfo.postUrl || rawUrl
      );
      if (!followTarget.targetUsername && !followTarget.targetUrl && !rawName) {
        skipped++;
        continue;
      }
      const keySeed =
        followTarget.targetUsername?.toLowerCase() ||
        hashStr(`${rawName || ''}:${followTarget.targetUrl || ''}:${i}`);
      events.push({
        id: `arch_fb_follow_${hashStr(`${keySeed}:${activityAt || i}`)}`,
        platform: 'facebook',
        eventType: 'follow',
        sourceOrigin: 'archive_import',
        accountUsername: null,
        accountDisplayName: null,
        postId: null,
        postUrl: null,
        postText: null,
        postAuthorHandle: null,
        postAuthorName: null,
        targetUsername: followTarget.targetUsername,
        targetDisplayName: rawName || followTarget.targetUsername,
        targetUrl: followTarget.targetUrl,
        activityAt,
        capturedAt,
        sourceBrowser: 'facebook_archive',
        dedupeKey: `archive:facebook:follow:user:${keySeed}`,
        rawMeta: JSON.stringify({
          platform: 'facebook',
          targetKind: 'page',
        }),
      });
      continue;
    }

    if (kind === 'comment') {
      let commentText: string | null = null;
      let authorName: string | null = null;
      if (Array.isArray(item.data)) {
        for (const entry of item.data) {
          if (!entry || typeof entry !== 'object') continue;
          const rec = entry as Record<string, unknown>;
          if (typeof rec.comment === 'string' && rec.comment.trim()) {
            commentText = rec.comment.trim();
          } else if (rec.comment && typeof rec.comment === 'object') {
            const cObj = rec.comment as Record<string, unknown>;
            if (typeof cObj.comment === 'string' && cObj.comment.trim()) {
              commentText = cObj.comment.trim();
            }
            if (typeof cObj.author === 'string' && cObj.author.trim()) {
              authorName = cObj.author.trim();
            }
          }
          if (!authorName && typeof rec.author === 'string' && rec.author.trim()) {
            authorName = rec.author.trim();
          }
        }
      }
      if (!commentText) {
        commentText =
          pairs.find((p) => p.label.includes('comment') && !p.label.includes('url'))?.value ||
          (typeof item.comment === 'string' ? item.comment.trim() : null) ||
          rawTitle;
      }
      if (!commentText && !urlInfo.postUrl) {
        skipped++;
        continue;
      }
      const keyTarget = urlInfo.postId || urlInfo.postUrl || 'post';
      const sigHash = hashStr(`${keyTarget}:${commentText || ''}`);
      events.push({
        id: `arch_fb_comment_${sigHash}`,
        platform: 'facebook',
        eventType: 'comment',
        sourceOrigin: 'archive_import',
        accountUsername: null,
        accountDisplayName: authorName,
        postId: urlInfo.postId,
        postUrl: urlInfo.postUrl || rawUrl,
        postText: commentText,
        postAuthorHandle: urlInfo.authorHandle,
        postAuthorName: extractTargetAuthorFromTitle(rawTitle),
        targetUsername: null,
        targetDisplayName: null,
        targetUrl: null,
        activityAt,
        capturedAt,
        sourceBrowser: 'facebook_archive',
        dedupeKey: `archive:facebook:comment:${keyTarget}:${sigHash}`,
        rawMeta: JSON.stringify({
          platform: 'facebook',
          targetKind: 'comment',
          title: rawTitle || undefined,
        }),
      });
      continue;
    }

    if (kind === 'bookmark') {
      const saveText =
        rawTitle ||
        pairs.find((p) => p.label.includes('description') || p.label.includes('text'))?.value ||
        null;
      if (!urlInfo.postId && !urlInfo.postUrl && !saveText) {
        skipped++;
        continue;
      }
      const keyPart = urlInfo.postId
        ? `post:${urlInfo.postId}`
        : urlInfo.postUrl
          ? `url:${urlInfo.postUrl.toLowerCase()}`
          : `raw:${hashStr(`${saveText || ''}:${activityAt || i}`)}`;
      events.push({
        id: `arch_fb_bm_${hashStr(keyPart)}`,
        platform: 'facebook',
        eventType: 'bookmark',
        sourceOrigin: 'archive_import',
        accountUsername: null,
        accountDisplayName: null,
        postId: urlInfo.postId,
        postUrl: urlInfo.postUrl || rawUrl,
        postText: saveText,
        postAuthorHandle: urlInfo.authorHandle,
        postAuthorName: extractTargetAuthorFromTitle(rawTitle),
        targetUsername: null,
        targetDisplayName: null,
        targetUrl: null,
        activityAt,
        capturedAt,
        sourceBrowser: 'facebook_archive',
        dedupeKey: `archive:facebook:bookmark:${keyPart}`,
        rawMeta: JSON.stringify({
          platform: 'facebook',
          targetKind: urlInfo.targetKind || 'post',
        }),
      });
      continue;
    }

    // kind === 'like' (Reactions & Page Likes)
    let reactionType = 'like';
    let actorName: string | null = null;
    let dataTitle: string | null = rawTitle;

    if (Array.isArray(item.data)) {
      for (const entry of item.data) {
        if (!entry || typeof entry !== 'object') continue;
        const rec = entry as Record<string, unknown>;
        const reactionNode = rec.reaction;
        if (typeof reactionNode === 'string') {
          reactionType = normalizeFacebookReaction(reactionNode) ?? reactionType;
        } else if (reactionNode && typeof reactionNode === 'object') {
          const rObj = reactionNode as Record<string, unknown>;
          if (typeof rObj.reaction === 'string') {
            reactionType = normalizeFacebookReaction(rObj.reaction) ?? reactionType;
          }
          if (!actorName && typeof rObj.actor === 'string' && rObj.actor.trim()) {
            actorName = rObj.actor.trim();
          }
        }
        if (!actorName && typeof rec.actor === 'string' && rec.actor.trim()) {
          actorName = rec.actor.trim();
        }
        if (!dataTitle && typeof rec.title === 'string' && rec.title.trim()) {
          dataTitle = rec.title.trim();
        }
        if (!dataTitle && typeof rec.name === 'string' && rec.name.trim()) {
          dataTitle = rec.name.trim();
        }
      }
    }

    const reactionPair = pairs.find((p) => p.label.includes('reaction'));
    if (reactionPair) {
      reactionType = normalizeFacebookReaction(reactionPair.value) ?? reactionType;
    } else if (dataTitle) {
      const reactedMatch = /\breacted\s+(like|love|care|haha|wow|sad|angry)\b/i.exec(dataTitle);
      if (reactedMatch) {
        reactionType = normalizeFacebookReaction(reactedMatch[1]) ?? reactionType;
      }
    }

    const pageName =
      typeof item.name === 'string' && item.name.trim() ? item.name.trim() : null;
    const postText = dataTitle || pageName;
    if (!urlInfo.postId && !urlInfo.postUrl && !postText) {
      skipped++;
      continue;
    }

    const keyPart = urlInfo.postId
      ? `post:${urlInfo.postId}`
      : urlInfo.postUrl
        ? `url:${urlInfo.postUrl.toLowerCase()}`
        : `raw:${hashStr(`${postText || ''}:${activityAt || i}`)}`;

    events.push({
      id: `arch_fb_like_${hashStr(keyPart)}`,
      platform: 'facebook',
      eventType: 'like',
      sourceOrigin: 'archive_import',
      accountUsername: null,
      accountDisplayName: actorName,
      postId: urlInfo.postId,
      postUrl: urlInfo.postUrl || rawUrl,
      postText,
      postAuthorHandle: urlInfo.authorHandle,
      postAuthorName: extractTargetAuthorFromTitle(dataTitle) || pageName,
      targetUsername: null,
      targetDisplayName: null,
      targetUrl: null,
      activityAt,
      capturedAt,
      sourceBrowser: 'facebook_archive',
      dedupeKey: `archive:facebook:like:${keyPart}`,
      rawMeta: JSON.stringify({
        platform: 'facebook',
        reactionType,
        targetKind: urlInfo.targetKind || 'post',
      }),
    });
  }

  return { events, skipped };
}

export function parseFacebookArchiveZipBytes(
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
  for (const name of entryNames) {
    if (classifyFacebookArchiveFileName(name) === 'account') {
      try {
        detectedFiles.push(name);
        const res = parseFacebookArchiveFileEntry(name, strFromU8(entries[name]), capturedAt);
        if (res.accountUsername) accountUsername = res.accountUsername;
        if (res.accountDisplayName) accountDisplayName = res.accountDisplayName;
      } catch (err) {
        errorCount++;
        errors.push(`${name}: ${err instanceof Error ? err.message : 'Failed to parse account file'}`);
      }
    }
  }

  for (const name of entryNames) {
    if (!name.toLowerCase().endsWith('.json')) continue;
    const kind = classifyFacebookArchiveFileName(name);
    if (kind === 'account') continue;
    try {
      const text = strFromU8(entries[name]);
      const res = parseFacebookArchiveFileEntry(name, text, capturedAt);
      if (res.events.length === 0 && res.skipped === 0 && !kind) continue;
      detectedFiles.push(name);
      skippedCount += res.skipped;
      for (const ev of res.events) {
        allEvents.push({
          ...ev,
          accountUsername: ev.accountUsername ?? accountUsername,
          accountDisplayName: ev.accountDisplayName ?? accountDisplayName,
        });
      }
    } catch (err) {
      if (kind) {
        errorCount++;
        errors.push(`${name}: ${err instanceof Error ? err.message : 'Invalid Facebook JSON'}`);
      }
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
  id: 'facebook',
  label: 'Facebook',
  hostPatterns: ['https://www.facebook.com/*', 'https://web.facebook.com/*'],
  archiveSupport: true,
  liveExtensionSupport: true,
  supportedEvents: [
    'like',
    'unlike',
    'bookmark',
    'unbookmark',
    'follow',
    'unfollow',
    'comment',
  ],
  archiveParser: {
    canHandleEntry: (fileName) => classifyFacebookArchiveFileName(fileName) !== null,
    parseZipBytes: parseFacebookArchiveZipBytes,
    parseFileEntry: parseFacebookArchiveFileEntry,
  },
});
