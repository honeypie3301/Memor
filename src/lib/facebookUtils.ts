const FB_HOSTS = new Set([
  'facebook.com',
  'www.facebook.com',
  'web.facebook.com',
  'm.facebook.com',
  'mbasic.facebook.com',
  'fb.com',
  'www.fb.com',
]);

const FB_KEPT_QUERY_PARAMS = [
  'story_fbid',
  'fbid',
  'v',
  'id',
  'set',
  'comment_id',
  'reply_comment_id',
  'multi_permalinks',
] as const;

const FB_RESERVED_SEGMENTS = new Set([
  'watch',
  'reel',
  'reels',
  'photo',
  'photos',
  'videos',
  'permalink.php',
  'story.php',
  'profile.php',
  'groups',
  'pages',
  'events',
  'saved',
  'bookmarks',
  'friends',
  'following',
  'marketplace',
  'gaming',
  'stories',
  'share',
  'sharer.php',
  'allactivity',
  'hashtag',
  'search',
]);

export type FacebookReactionType =
  | 'like'
  | 'love'
  | 'care'
  | 'haha'
  | 'wow'
  | 'sad'
  | 'angry';

const REACTION_NAMES: readonly FacebookReactionType[] = [
  'like',
  'love',
  'care',
  'haha',
  'wow',
  'sad',
  'angry',
];

export function decodeFacebookMojibake(value: string): string {
  if (!value) return value;
  let hasHighByte = false;
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0xff) {
      return value;
    }
    if (code >= 0x80) {
      hasHighByte = true;
    }
    bytes[i] = code;
  }
  if (!hasHighByte) return value;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return value;
  }
}

export function normalizeFacebookReaction(raw: string | null | undefined): FacebookReactionType | null {
  if (!raw) return null;
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  for (const name of REACTION_NAMES) {
    if (lower === name || lower.includes(name)) {
      return name;
    }
  }
  return null;
}

export interface ParsedFacebookUrl {
  postId: string | null;
  postUrl: string | null;
  authorHandle: string | null;
  targetKind: 'post' | 'reel' | 'photo' | 'video' | 'group_post' | 'page' | null;
}

export function parseFacebookUrl(href: string | null | undefined): ParsedFacebookUrl {
  const empty: ParsedFacebookUrl = {
    postId: null,
    postUrl: null,
    authorHandle: null,
    targetKind: null,
  };
  if (!href || typeof href !== 'string') return empty;

  let parsed: URL;
  try {
    parsed = new URL(href.trim(), 'https://www.facebook.com');
  } catch {
    return empty;
  }

  const host = parsed.hostname.toLowerCase();
  if (host === 'l.facebook.com' || host === 'lm.facebook.com') {
    return empty;
  }
  if (!FB_HOSTS.has(host) && !host.endsWith('.facebook.com')) {
    return empty;
  }

  const cleanParams = new URLSearchParams();
  for (const key of FB_KEPT_QUERY_PARAMS) {
    const val = parsed.searchParams.get(key);
    if (val) cleanParams.set(key, val);
  }
  const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
  const qs = cleanParams.toString();
  const cleanUrl = `https://www.facebook.com${pathname}${qs ? `?${qs}` : ''}`;

  const segments = pathname.split('/').filter(Boolean);
  let authorHandle: string | null = null;
  let postId: string | null = null;
  let targetKind: ParsedFacebookUrl['targetKind'] = null;

  const storyFbid = parsed.searchParams.get('story_fbid');
  const fbid = parsed.searchParams.get('fbid');
  const watchV = parsed.searchParams.get('v');
  const commentId = parsed.searchParams.get('reply_comment_id') || parsed.searchParams.get('comment_id');

  if (storyFbid) {
    postId = storyFbid;
    targetKind = 'post';
  } else if (fbid) {
    postId = fbid;
    targetKind = pathname.includes('photo') ? 'photo' : 'post';
  } else if (watchV && (pathname === '/watch' || pathname === '/video.php')) {
    postId = watchV;
    targetKind = 'video';
  } else if (segments.length >= 2 && segments[0] === 'reel') {
    postId = segments[1];
    targetKind = 'reel';
  } else if (segments.length >= 4 && segments[0] === 'groups' && (segments[2] === 'posts' || segments[2] === 'permalink')) {
    postId = segments[3];
    authorHandle = `groups/${segments[1]}`;
    targetKind = 'group_post';
  } else if (segments.length >= 3 && (segments[1] === 'posts' || segments[1] === 'videos')) {
    authorHandle = FB_RESERVED_SEGMENTS.has(segments[0].toLowerCase()) ? null : segments[0];
    postId = segments[2];
    targetKind = segments[1] === 'videos' ? 'video' : 'post';
  } else if (segments.length >= 2 && segments[0] === 'share' && (segments[1] === 'p' || segments[1] === 'r' || segments[1] === 'v') && segments[2]) {
    postId = segments[2];
    targetKind = segments[1] === 'r' ? 'reel' : segments[1] === 'v' ? 'video' : 'post';
  } else if (segments.length >= 3 && segments[1] === 'photos') {
    authorHandle = FB_RESERVED_SEGMENTS.has(segments[0].toLowerCase()) ? null : segments[0];
    postId = segments[segments.length - 1];
    targetKind = 'photo';
  } else if (segments.length === 1 && !FB_RESERVED_SEGMENTS.has(segments[0].toLowerCase())) {
    authorHandle = segments[0];
    targetKind = 'page';
  } else if (pathname === '/profile.php' && parsed.searchParams.get('id')) {
    authorHandle = parsed.searchParams.get('id');
    targetKind = 'page';
  }

  if (commentId && postId) {
    postId = `${postId}#${commentId}`;
  }

  return {
    postId,
    postUrl: cleanUrl,
    authorHandle,
    targetKind,
  };
}

export function extractFacebookFollowTarget(
  targetUsername: string | null | undefined,
  targetUrl: string | null | undefined
): { targetUsername: string | null; targetUrl: string | null } {
  const direct = targetUsername?.trim().replace(/^@+/, '');
  if (targetUrl) {
    const parsed = parseFacebookUrl(targetUrl);
    if (parsed.postUrl && parsed.authorHandle) {
      return {
        targetUsername: direct || parsed.authorHandle,
        targetUrl: parsed.postUrl,
      };
    }
    if (parsed.postUrl) {
      return {
        targetUsername: direct || null,
        targetUrl: parsed.postUrl,
      };
    }
  }
  if (direct) {
    const isNumeric = /^\d{5,}$/.test(direct);
    return {
      targetUsername: direct,
      targetUrl: isNumeric
        ? `https://www.facebook.com/profile.php?id=${direct}`
        : `https://www.facebook.com/${direct}`,
    };
  }
  return { targetUsername: null, targetUrl: targetUrl?.trim() || null };
}
