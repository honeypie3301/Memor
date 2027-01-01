import type {
  ActivityEvent,
  RebuildActionType,
  RebuildBudgetUsage,
  RebuildCounts,
  RebuildEta,
  RebuildItem,
  RebuildPacingPreset,
  RebuildPreview,
  RebuildScope,
} from '../types/activity';

export interface PacingPresetSpec {
  id: RebuildPacingPreset;
  label: string;
  spacingMs: Record<RebuildActionType, [number, number]>;
  caps: Record<RebuildActionType, { m15: number; h1: number; h24: number }>;
  breakEvery: [number, number];
  breakDurationMs: [number, number];
  retryBackoffMs: number[];
  maxAttempts: number;
}

export const IGNORE_GUARDRAILS_SETTLE_MS: Record<RebuildActionType, [number, number]> = {
  follow: [1500, 3000],
  bookmark: [1000, 2000],
  like: [1000, 2000],
};

export const DEFAULT_EXEC_MS = {
  follow: 5500,
  post: 4500,
};

export const REBUILD_PACING_CONFIG: Record<RebuildPacingPreset, PacingPresetSpec> = {
  standard: {
    id: 'standard',
    label: 'Standard Conservative',
    spacingMs: {
      follow: [18_000, 35_000],
      bookmark: [8_000, 16_000],
      like: [10_000, 20_000],
    },
    caps: {
      follow: { m15: 12, h1: 30, h24: 120 },
      bookmark: { m15: 25, h1: 60, h24: 250 },
      like: { m15: 20, h1: 50, h24: 200 },
    },
    breakEvery: [15, 22],
    breakDurationMs: [120_000, 240_000],
    retryBackoffMs: [15_000, 45_000, 120_000],
    maxAttempts: 3,
  },
  new_account: {
    id: 'new_account',
    label: 'New Account (Extra Gentle)',
    spacingMs: {
      follow: [45_000, 90_000],
      bookmark: [20_000, 40_000],
      like: [25_000, 50_000],
    },
    caps: {
      follow: { m15: 5, h1: 12, h24: 40 },
      bookmark: { m15: 12, h1: 25, h24: 100 },
      like: { m15: 10, h1: 20, h24: 80 },
    },
    breakEvery: [8, 12],
    breakDurationMs: [240_000, 480_000],
    retryBackoffMs: [30_000, 90_000, 240_000],
    maxAttempts: 2,
  },
};

export const DEFAULT_REBUILD_SCOPE: RebuildScope = {
  platform: 'x',
  foreground: false,
  includeFollows: true,
  includeBookmarks: true,
  includeLikes: true,
  includeLiveExtension: true,
  includeArchiveImport: true,
  sourceAccount: '',
};

const ACTION_ORDER: Record<RebuildActionType, number> = {
  follow: 0,
  bookmark: 1,
  like: 2,
};

function normalizeHandle(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
}

function normalizeXPostTarget(
  postId: string | null | undefined,
  postUrl: string | null | undefined,
  authorHandle: string | null | undefined
): { key: string; postId: string | null; url: string; handle: string | null } | null {
  const cleanId = String(postId || '').trim();
  const cleanUrl = String(postUrl || '').trim();
  const cleanHandle = normalizeHandle(authorHandle) || null;

  if (/^\d+$/.test(cleanId)) {
    const url = cleanHandle
      ? `https://x.com/${cleanHandle}/status/${cleanId}`
      : `https://x.com/i/status/${cleanId}`;
    return { key: `post:${cleanId}`, postId: cleanId, url, handle: cleanHandle };
  }

  const m = /(?:twitter\.com|x\.com)\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/i.exec(cleanUrl);
  if (m) {
    const h = m[1].toLowerCase() === 'i' ? cleanHandle : m[1].toLowerCase();
    const id = m[2];
    return {
      key: `post:${id}`,
      postId: id,
      url: h ? `https://x.com/${h}/status/${id}` : `https://x.com/i/status/${id}`,
      handle: h,
    };
  }

  if (cleanUrl && /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i.test(cleanUrl)) {
    const normalized = cleanUrl.replace(/^https?:\/\/(?:www\.)?twitter\.com/i, 'https://x.com').split('?')[0];
    return {
      key: `url:${normalized.toLowerCase()}`,
      postId: cleanId || null,
      url: normalized,
      handle: cleanHandle,
    };
  }

  return null;
}

function eventSortTimestamp(ev: ActivityEvent): number {
  const raw = ev.activityAt || ev.capturedAt;
  const t = Date.parse(raw);
  return Number.isNaN(t) ? 0 : t;
}

function isEventNewer(candidate: ActivityEvent, existing: ActivityEvent): boolean {
  const cHasActivityAt = Boolean(candidate.activityAt);
  const eHasActivityAt = Boolean(existing.activityAt);
  const cTime = eventSortTimestamp(candidate);
  const eTime = eventSortTimestamp(existing);

  if (cHasActivityAt && !eHasActivityAt) {
    return true;
  }
  if (!cHasActivityAt && eHasActivityAt) {
    return false;
  }
  if (cTime !== eTime) {
    return cTime > eTime;
  }
  if (candidate.sourceOrigin === 'live_extension' && existing.sourceOrigin !== 'live_extension') {
    return true;
  }
  if (candidate.sourceOrigin !== 'live_extension' && existing.sourceOrigin === 'live_extension') {
    return false;
  }
  return candidate.id > existing.id;
}

export function emptyRebuildCounts(): RebuildCounts {
  return {
    totalCount: 0,
    pendingCount: 0,
    attemptingCount: 0,
    completedCount: 0,
    alreadyAppliedCount: 0,
    unavailableCount: 0,
    failedCount: 0,
    skippedCount: 0,
    followCount: 0,
    bookmarkCount: 0,
    likeCount: 0,
  };
}

export function computeRebuildCounts(items: RebuildItem[]): RebuildCounts {
  const counts = emptyRebuildCounts();
  counts.totalCount = items.length;
  for (const item of items) {
    if (item.actionType === 'follow') counts.followCount++;
    else if (item.actionType === 'bookmark') counts.bookmarkCount++;
    else if (item.actionType === 'like') counts.likeCount++;

    switch (item.status) {
      case 'pending':
        counts.pendingCount++;
        break;
      case 'attempting':
        counts.attemptingCount++;
        break;
      case 'completed':
        counts.completedCount++;
        break;
      case 'already_applied':
        counts.alreadyAppliedCount++;
        break;
      case 'unavailable':
        counts.unavailableCount++;
        break;
      case 'failed':
        counts.failedCount++;
        break;
      case 'skipped':
        counts.skippedCount++;
        break;
    }
  }
  return counts;
}

function isRestorationTarget(platform: string, follow: boolean, raw: string): boolean {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== 'https:') return false;
  const { hostname, pathname } = url;
  if (platform === 'instagram') return hostname === 'www.instagram.com' &&
    (follow ? /^\/[\w.]+\/?$/ : /^\/(?:p|reel|tv)\/[\w-]+\/?$/).test(pathname);
  if (platform === 'discord') return follow && hostname === 'discord.com' && /^\/users\/\d{1,20}$/.test(pathname);
  if (platform === 'bsky') return hostname === 'bsky.app' && (follow ? /^\/profile\/[^/]+$/ : /^\/profile\/[^/]+\/post\/[^/]+$/).test(pathname);
  if (platform === 'youtube') {
    return hostname === 'www.youtube.com' && (follow ? /^\/(?:@|channel\/)/.test(pathname)
      : (pathname === '/watch' && url.searchParams.has('v')) || pathname.startsWith('/shorts/'));
  }
  return platform === 'facebook' && ['www.facebook.com', 'web.facebook.com', 'facebook.com'].includes(hostname) &&
    pathname !== '/' && pathname !== '/l.php';
}

export function buildRebuildQueueFromEvents(
  events: ActivityEvent[],
  scope: RebuildScope,
  preset: RebuildPacingPreset = 'standard',
  ignoreRateLimitGuardrails = false,
  nowMs: number = Date.now()
): RebuildPreview {
  const platform = scope.platform ?? 'x';
  const sourceAccountsSet = new Set<string>();
  const sourceAccountFilter = normalizeHandle(scope.sourceAccount);

  for (const ev of events) {
    if ((ev.platform || 'x') !== platform) continue;
    const acc = normalizeHandle(ev.accountUsername);
    if (acc) sourceAccountsSet.add(acc);
  }

  interface ReducedEntry {
    actionType: RebuildActionType;
    positive: boolean;
    targetKey: string;
    targetHandle: string | null;
    postId: string | null;
    targetUrl: string;
    latestEvent: ActivityEvent;
    eventCount: number;
  }

  const reduced = new Map<string, ReducedEntry>();
  let totalMatchedEvents = 0;

  for (const ev of events) {
    if ((ev.platform || 'x') !== platform) continue;
    if (ev.sourceOrigin === 'live_extension' && !scope.includeLiveExtension) continue;
    if (ev.sourceOrigin === 'archive_import' && !scope.includeArchiveImport) continue;
    if (sourceAccountFilter && normalizeHandle(ev.accountUsername) !== sourceAccountFilter) continue;

    let actionType: RebuildActionType | null = null;
    let positive = false;
    let targetKey = '';
    let targetHandle: string | null = null;
    let postId: string | null = null;
    let targetUrl = '';

    if (platform !== 'x') {
      const follow = ev.eventType === 'follow' || ev.eventType === 'unfollow';
      const bookmark = ev.eventType === 'bookmark' || ev.eventType === 'unbookmark';
      const like = ev.eventType === 'like' || ev.eventType === 'unlike';
      if (!((follow && scope.includeFollows) || (bookmark && scope.includeBookmarks) || (like && scope.includeLikes))) continue;
      const url = follow ? ev.targetUrl : ev.postUrl;
      if (!url || !isRestorationTarget(platform, follow, url)) continue;
      actionType = follow ? 'follow' : bookmark ? 'bookmark' : 'like';
      positive = ev.eventType === actionType;
      targetUrl = url;
      targetHandle = follow ? normalizeHandle(ev.targetUsername) || null : null;
      postId = platform === 'discord' ? url.split('/').pop() ?? null : follow ? null : ev.postId;
      targetKey = `${actionType}:${postId || url}`;
    } else if (ev.eventType === 'follow' || ev.eventType === 'unfollow') {
      if (!scope.includeFollows) continue;
      const handle = normalizeHandle(ev.targetUsername) || normalizeHandle(ev.targetUrl?.split('/').pop());
      if (!handle) continue;
      actionType = 'follow';
      positive = ev.eventType === 'follow';
      targetKey = `follow:${handle}`;
      targetHandle = handle;
      targetUrl = `https://x.com/${handle}`;
    } else if (ev.eventType === 'bookmark' || ev.eventType === 'unbookmark') {
      if (!scope.includeBookmarks) continue;
      const target = normalizeXPostTarget(ev.postId, ev.postUrl, ev.postAuthorHandle);
      if (!target) continue;
      actionType = 'bookmark';
      positive = ev.eventType === 'bookmark';
      targetKey = `bookmark:${target.key}`;
      targetHandle = target.handle;
      postId = target.postId;
      targetUrl = target.url;
    } else if (ev.eventType === 'like' || ev.eventType === 'unlike') {
      if (!scope.includeLikes) continue;
      const target = normalizeXPostTarget(ev.postId, ev.postUrl, ev.postAuthorHandle);
      if (!target) continue;
      actionType = 'like';
      positive = ev.eventType === 'like';
      targetKey = `like:${target.key}`;
      targetHandle = target.handle;
      postId = target.postId;
      targetUrl = target.url;
    } else {
      continue;
    }

    totalMatchedEvents++;
    const existing = reduced.get(targetKey);
    if (!existing) {
      reduced.set(targetKey, {
        actionType,
        positive,
        targetKey,
        targetHandle,
        postId,
        targetUrl,
        latestEvent: ev,
        eventCount: 1,
      });
    } else {
      existing.eventCount++;
      if (isEventNewer(ev, existing.latestEvent)) {
        existing.positive = positive;
        existing.latestEvent = ev;
        existing.targetHandle = targetHandle || existing.targetHandle;
        existing.postId = postId || existing.postId;
        existing.targetUrl = targetUrl || existing.targetUrl;
      }
    }
  }

  let cancelledByUndoCount = 0;
  const survivors: ReducedEntry[] = [];
  for (const entry of reduced.values()) {
    if (entry.positive) {
      survivors.push(entry);
    } else {
      cancelledByUndoCount++;
    }
  }

  survivors.sort((a, b) => {
    const orderDiff = ACTION_ORDER[a.actionType] - ACTION_ORDER[b.actionType];
    if (orderDiff !== 0) return orderDiff;
    const tDiff = eventSortTimestamp(b.latestEvent) - eventSortTimestamp(a.latestEvent);
    if (tDiff !== 0) return tDiff;
    return a.targetKey.localeCompare(b.targetKey);
  });

  const nowIso = new Date(nowMs).toISOString();
  const items: RebuildItem[] = survivors.map((entry, idx) => ({
    id: `preview_${idx + 1}_${entry.targetKey}`,
    runId: 'preview',
    seqOrder: idx + 1,
    actionType: entry.actionType,
    targetKey: entry.targetKey,
    targetHandle: entry.targetHandle,
    postId: entry.postId,
    targetUrl: entry.targetUrl,
    sourceOrigin: entry.latestEvent.sourceOrigin,
    sourceEventAt: entry.latestEvent.activityAt ?? entry.latestEvent.capturedAt,
    status: 'pending',
    attemptCount: 0,
    durationMs: null,
    lastError: null,
    verifiedAt: null,
    updatedAt: nowIso,
  }));

  const deduplicatedCount = Math.max(0, totalMatchedEvents - reduced.size);
  const counts = computeRebuildCounts(items);
  const eta = estimateRebuildEta({
    remainingActionTypes: items.map((i) => i.actionType),
    verifiedTimestampsByType: { follow: [], bookmark: [], like: [] },
    preset,
    ignoreRateLimitGuardrails,
    nowMs,
  });

  return {
    items,
    counts,
    cancelledByUndoCount,
    deduplicatedCount,
    availableSourceAccounts: Array.from(sourceAccountsSet).sort(),
    eta,
  };
}

export function computeRollingBudgetUsage(
  verifiedTimestampsByType: Record<RebuildActionType, number[]>,
  nowMs: number,
  preset: RebuildPacingPreset
): RebuildBudgetUsage {
  const spec = REBUILD_PACING_CONFIG[preset];
  const countInWindow = (arr: number[], windowMs: number) =>
    arr.filter((ts) => ts <= nowMs && nowMs - ts < windowMs).length;
  const makeFor = (type: RebuildActionType) => {
    const arr = verifiedTimestampsByType[type] || [];
    return {
      m15: { used: countInWindow(arr, 15 * 60_000), cap: spec.caps[type].m15 },
      h1: { used: countInWindow(arr, 60 * 60_000), cap: spec.caps[type].h1 },
      h24: { used: countInWindow(arr, 24 * 60 * 60_000), cap: spec.caps[type].h24 },
    };
  };
  return {
    follow: makeFor('follow'),
    bookmark: makeFor('bookmark'),
    like: makeFor('like'),
  };
}

function midpoint(pair: [number, number]): number {
  return Math.round((pair[0] + pair[1]) / 2);
}

export interface EtaInput {
  remainingActionTypes: RebuildActionType[];
  verifiedTimestampsByType: Record<RebuildActionType, number[]>;
  preset: RebuildPacingPreset;
  ignoreRateLimitGuardrails: boolean;
  nowMs?: number;
  avgFollowMs?: number;
  avgPostMs?: number;
  actionsSinceBreak?: number;
}

export function estimateRebuildEta({
  remainingActionTypes,
  verifiedTimestampsByType,
  preset,
  ignoreRateLimitGuardrails,
  nowMs = Date.now(),
  avgFollowMs = DEFAULT_EXEC_MS.follow,
  avgPostMs = DEFAULT_EXEC_MS.post,
  actionsSinceBreak = 0,
}: EtaInput): RebuildEta {
  const followExec = Math.max(1500, Math.round(avgFollowMs || DEFAULT_EXEC_MS.follow));
  const postExec = Math.max(1500, Math.round(avgPostMs || DEFAULT_EXEC_MS.post));

  if (remainingActionTypes.length === 0) {
    return {
      totalMs: 0,
      activeMs: 0,
      cooldownMs: 0,
      finishAtIso: new Date(nowMs).toISOString(),
      avgFollowMs: followExec,
      avgPostMs: postExec,
      remainingItems: 0,
    };
  }

  let activeMs = 0;
  let cooldownMs = 0;

  if (ignoreRateLimitGuardrails) {
    for (let i = 0; i < remainingActionTypes.length; i++) {
      const action = remainingActionTypes[i];
      activeMs += action === 'follow' ? followExec : postExec;
      if (i + 1 < remainingActionTypes.length) {
        activeMs += midpoint(IGNORE_GUARDRAILS_SETTLE_MS[action]);
      }
    }
    const totalMs = activeMs;
    return {
      totalMs,
      activeMs,
      cooldownMs: 0,
      finishAtIso: new Date(nowMs + totalMs).toISOString(),
      avgFollowMs: followExec,
      avgPostMs: postExec,
      remainingItems: remainingActionTypes.length,
    };
  }

  const spec = REBUILD_PACING_CONFIG[preset];
  const breakEveryMid = midpoint(spec.breakEvery);
  const breakDurMid = midpoint(spec.breakDurationMs);
  const histories: Record<RebuildActionType, number[]> = {
    follow: [...(verifiedTimestampsByType.follow || [])].sort((a, b) => a - b),
    bookmark: [...(verifiedTimestampsByType.bookmark || [])].sort((a, b) => a - b),
    like: [...(verifiedTimestampsByType.like || [])].sort((a, b) => a - b),
  };

  let simNow = nowMs;
  let sinceBreak = actionsSinceBreak;
  const windows: Array<{ key: 'm15' | 'h1' | 'h24'; ms: number }> = [
    { key: 'm15', ms: 15 * 60_000 },
    { key: 'h1', ms: 60 * 60_000 },
    { key: 'h24', ms: 24 * 60 * 60_000 },
  ];

  for (let i = 0; i < remainingActionTypes.length; i++) {
    const action = remainingActionTypes[i];
    const hist = histories[action];
    const caps = spec.caps[action];

    let waitUntil = simNow;
    for (const w of windows) {
      const activeInWindow = hist.filter((ts) => simNow - ts < w.ms);
      if (activeInWindow.length >= caps[w.key]) {
        const earliestToExpire = activeInWindow[activeInWindow.length - caps[w.key]];
        const unlockAt = earliestToExpire + w.ms;
        if (unlockAt > waitUntil) {
          waitUntil = unlockAt;
        }
      }
    }

    if (waitUntil > simNow) {
      cooldownMs += waitUntil - simNow;
      simNow = waitUntil;
    }

    const execDuration = action === 'follow' ? followExec : postExec;
    activeMs += execDuration;
    simNow += execDuration;
    hist.push(simNow);
    sinceBreak += 1;

    if (i + 1 < remainingActionTypes.length) {
      const spacing = midpoint(spec.spacingMs[action]);
      cooldownMs += spacing;
      simNow += spacing;

      if (sinceBreak >= breakEveryMid) {
        cooldownMs += breakDurMid;
        simNow += breakDurMid;
        sinceBreak = 0;
      }
    }
  }

  const totalMs = activeMs + cooldownMs;
  return {
    totalMs,
    activeMs,
    cooldownMs,
    finishAtIso: new Date(nowMs + totalMs).toISOString(),
    avgFollowMs: followExec,
    avgPostMs: postExec,
    remainingItems: remainingActionTypes.length,
  };
}

export function formatEtaDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0s';
  const totalSec = Math.ceil(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;

  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${seconds}s`;
  return `${seconds}s`;
}
