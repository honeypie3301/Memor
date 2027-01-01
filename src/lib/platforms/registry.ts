import type {
  ActivityEvent,
  PlatformId,
  SocialPlatformDescriptor,
} from '../../types/activity';
import type { ParsedArchiveResult } from '../archiveParser';

export interface PlatformArchiveParser {
  canHandleEntry: (fileName: string) => boolean;
  parseZipBytes?: (zipBytes: Uint8Array, capturedAt?: string) => ParsedArchiveResult;
  parseFileEntry?: (
    fileName: string,
    content: string,
    capturedAt?: string
  ) => { events: ActivityEvent[]; skipped: number };
}

export interface RegisteredSocialPlatform extends SocialPlatformDescriptor {
  archiveParser?: PlatformArchiveParser;
}

const platformRegistry = new Map<string, RegisteredSocialPlatform>();

export function registerSocialPlatform(platform: RegisteredSocialPlatform): void {
  const key = platform.id.toLowerCase();
  const existing = platformRegistry.get(key);
  platformRegistry.set(key, existing ? { ...existing, ...platform } : platform);
}

export function normalizePlatformId(id: PlatformId | undefined | null): string {
  const raw = (id || 'x').trim().toLowerCase();
  if (!raw || raw === 'twitter') return 'x';
  if (
    raw === 'fb' ||
    raw === 'fb.com' ||
    raw === 'facebook.com' ||
    raw === 'www.facebook.com' ||
    raw === 'web.facebook.com' ||
    raw === 'm.facebook.com'
  ) {
    return 'facebook';
  }
  return raw;
}

registerSocialPlatform({
  id: 'x',
  label: 'X (Twitter)',
  hostPatterns: ['https://x.com/*', 'https://twitter.com/*'],
  archiveSupport: true,
  liveExtensionSupport: true,
  supportedEvents: ['like', 'unlike', 'bookmark', 'unbookmark', 'follow', 'unfollow'],
});

registerSocialPlatform({
  id: 'bsky',
  label: 'Bluesky',
  hostPatterns: ['https://bsky.app/*'],
  archiveSupport: false,
  liveExtensionSupport: true,
  supportedEvents: ['like', 'unlike', 'bookmark', 'unbookmark', 'follow', 'unfollow'],
});

registerSocialPlatform({
  id: 'youtube',
  label: 'YouTube',
  hostPatterns: ['https://www.youtube.com/*'],
  archiveSupport: false,
  liveExtensionSupport: true,
  supportedEvents: [
    'like',
    'unlike',
    'dislike',
    'undislike',
    'bookmark',
    'unbookmark',
    'follow',
    'unfollow',
    'comment',
  ],
});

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
});

registerSocialPlatform({
  id: 'discord',
  label: 'Discord',
  hostPatterns: ['https://discord.com/*'],
  archiveSupport: true,
  liveExtensionSupport: true,
  supportedEvents: ['comment', 'like', 'unlike', 'follow', 'unfollow'],
});

registerSocialPlatform({
  id: 'github',
  label: 'GitHub',
  hostPatterns: ['https://github.com/*'],
  archiveSupport: false,
  liveExtensionSupport: true,
  supportedEvents: ['bookmark', 'unbookmark', 'follow', 'unfollow'],
});

registerSocialPlatform({
  id: 'reddit',
  label: 'Reddit',
  hostPatterns: ['https://www.reddit.com/*', 'https://old.reddit.com/*', 'https://reddit.com/*'],
  archiveSupport: false,
  liveExtensionSupport: true,
  supportedEvents: ['bookmark', 'unbookmark', 'like', 'unlike', 'dislike', 'undislike', 'comment'],
});

registerSocialPlatform({
  id: 'instagram', label: 'Instagram', hostPatterns: ['https://instagram.com/*', 'https://www.instagram.com/*'],
  archiveSupport: false, liveExtensionSupport: true,
  supportedEvents: ['like', 'bookmark', 'follow', 'comment', 'collection', 'share', 'repost', 'unrepost'],
});
registerSocialPlatform({
  id: 'pinterest', label: 'Pinterest', hostPatterns: ['https://*.pinterest.com/*'],
  archiveSupport: false, liveExtensionSupport: true,
  supportedEvents: ['bookmark', 'follow', 'collection'],
});
registerSocialPlatform({
  id: 'imdb', label: 'IMDb', hostPatterns: ['https://imdb.com/*', 'https://www.imdb.com/*'],
  archiveSupport: false, liveExtensionSupport: true,
  supportedEvents: ['rating', 'bookmark', 'interest', 'review', 'collection'],
});

registerSocialPlatform({
  id: 'spotify', label: 'Spotify', hostPatterns: ['https://open.spotify.com/*'],
  archiveSupport: false, liveExtensionSupport: true,
  supportedEvents: ['collection', 'track'],
});

export function getRegisteredPlatforms(): RegisteredSocialPlatform[] {
  return Array.from(platformRegistry.values());
}

export function getSocialPlatform(id: PlatformId | undefined): RegisteredSocialPlatform | undefined {
  if (!id) return platformRegistry.get('x');
  return platformRegistry.get(normalizePlatformId(id));
}

export function getPlatformLabel(id: PlatformId | undefined): string {
  const key = normalizePlatformId(id);
  const found = platformRegistry.get(key);
  if (found) return found.label;
  return key.toUpperCase();
}

export function collectPlatformOptions(events: ActivityEvent[]): Array<{ value: string; label: string }> {
  const seen = new Set<string>(getRegisteredPlatforms().map((p) => p.id));
  for (const ev of events) {
    if (ev.platform) seen.add(normalizePlatformId(ev.platform));
  }
  return [
    { value: 'all', label: 'All Platforms' },
    ...Array.from(seen).map((id) => ({ value: id, label: getPlatformLabel(id) })),
  ];
}
