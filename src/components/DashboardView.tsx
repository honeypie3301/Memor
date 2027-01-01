import { ArrowUpRight } from 'lucide-react';
import { openExternalUrl } from '../desktopBridge';
import { getActivityDisplayText } from '../lib/activityStore';
import { getPlatformLabel } from '../lib/platforms/registry';
import type { ActivityEvent, ActivityStats } from '../types/activity';

export type WorkspaceSection = 'dashboard' | 'activity' | 'import' | 'rebuild' | 'extension' | 'settings';

interface DashboardViewProps {
  stats: ActivityStats;
  recentActivities: ActivityEvent[];
  onNavigate: (section: WorkspaceSection) => void;
}

const DASHBOARD_DATE_FMT = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function formatIso(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return DASHBOARD_DATE_FMT.format(d);
}

function formatEventLabel(type: ActivityEvent['eventType'], platform?: string): string {
  switch (type) {
    case 'like':
      return 'LIKED';
    case 'unlike':
      return 'UNLIKED';
    case 'dislike':
      return 'DISLIKED';
    case 'undislike':
      return 'UNDISLIKED';
    case 'bookmark':
      return 'BOOKMARKED';
    case 'unbookmark':
      return 'REMOVED BOOKMARK';
    case 'follow':
      return platform === 'youtube' ? 'SUBSCRIBED' : 'FOLLOWED';
    case 'unfollow':
      return platform === 'youtube' ? 'UNSUBSCRIBED' : 'UNFOLLOWED';
    case 'comment':
      return 'COMMENTED';
    case 'rating':
      return 'RATED';
    case 'review':
      return 'REVIEWED';
    case 'interest':
      return 'INTEREST';
    case 'collection':
      return 'COLLECTION';
    case 'share':
      return 'SHARED';
    case 'repost':
      return 'REPOSTED';
    case 'unrepost':
      return 'REMOVED REPOST';
    case 'track':
      return 'PLAYLIST TRACK';
  }
}

export function DashboardView({ stats, recentActivities, onNavigate }: DashboardViewProps) {
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-800 pb-4">
        <div>
          <h2 className="font-editorial text-2xl font-normal tracking-[-0.02em] text-white">
            Dashboard
          </h2>
          <p className="mt-1 text-xs text-neutral-400">
            Local SQLite activity summary and synchronization status.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => onNavigate('import')}
            className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            Import Archive
          </button>
          <button
            type="button"
            onClick={() => onNavigate('activity')}
            className="h-8 px-3 border border-white bg-white text-black text-xs font-medium hover:bg-neutral-200 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Browse Activity
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 border border-neutral-800 bg-black divide-y sm:divide-y-0 sm:grid-flow-row">
        <div className="p-4 border-b border-neutral-800 sm:border-r">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Total Likes
          </div>
          <div className="mt-2 font-mono text-2xl text-white tabular-nums">
            {stats.totalLikes.toLocaleString()}
          </div>
          <div className="mt-1 font-mono text-[11px] text-neutral-500 tabular-nums">
            {stats.totalDislikes > 0
              ? `${stats.totalUnlikes.toLocaleString()} unlikes · ${stats.totalDislikes.toLocaleString()} dislikes`
              : `${stats.totalUnlikes.toLocaleString()} unlikes logged`}
          </div>
        </div>

        <div className="p-4 border-b border-neutral-800 lg:border-r">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Total Bookmarks
          </div>
          <div className="mt-2 font-mono text-2xl text-white tabular-nums">
            {stats.totalBookmarks.toLocaleString()}
          </div>
          <div className="mt-1 font-mono text-[11px] text-neutral-500 tabular-nums">
            {stats.totalUnbookmarks.toLocaleString()} removed bookmarks
          </div>
        </div>

        <div className="p-4 border-b border-neutral-800 sm:border-r lg:border-r-0">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Total Follows
          </div>
          <div className="mt-2 font-mono text-2xl text-white tabular-nums">
            {stats.totalFollows.toLocaleString()}
          </div>
          <div className="mt-1 font-mono text-[11px] text-neutral-500 tabular-nums">
            {stats.totalComments > 0
              ? `${stats.totalUnfollows.toLocaleString()} unfollows · ${stats.totalComments.toLocaleString()} comments`
              : `${stats.totalUnfollows.toLocaleString()} unfollows logged`}
          </div>
        </div>

        <div className="p-4 border-b sm:border-b-0 lg:border-r border-neutral-800">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Pending Sync Queue
          </div>
          <div className="mt-2 font-mono text-2xl text-white tabular-nums">
            {stats.pendingSyncCount.toLocaleString()}
          </div>
          <div className="mt-1 font-mono text-[11px] text-neutral-500">
            {stats.lastBrowser ? `Last browser: ${stats.lastBrowser}` : 'Waiting for extension'}
          </div>
        </div>

        <div className="p-4 border-b sm:border-b-0 sm:border-r border-neutral-800">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Last Sync Time
          </div>
          <div className="mt-2 font-mono text-sm text-white tabular-nums truncate">
            {formatIso(stats.lastSyncAt)}
          </div>
          <div className="mt-1 font-mono text-[11px] text-neutral-500">
            Localhost bridge 127.0.0.1
          </div>
        </div>

        <div className="p-4">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Archive vs Live
          </div>
          <div className="mt-2 font-mono text-sm text-white tabular-nums">
            {stats.liveRecords.toLocaleString()} live · {stats.archiveRecords.toLocaleString()} archive
          </div>
          <div className="mt-1 font-mono text-[11px] text-neutral-500 tabular-nums">
            {stats.totalRecords.toLocaleString()} total stored records
          </div>
        </div>
      </div>

      <section className="border border-neutral-800 bg-black">
        <div className="flex items-center justify-between px-4 py-3 border-b border-neutral-800 bg-neutral-950">
          <h3 className="text-xs font-medium text-neutral-200">Recent Activity</h3>
          <button
            type="button"
            onClick={() => onNavigate('activity')}
            className="text-[11px] text-neutral-400 hover:text-white cursor-pointer whitespace-nowrap"
          >
            View All
          </button>
        </div>

        {recentActivities.length === 0 ? (
          <div className="py-12 px-6 text-center">
            <h4 className="font-editorial text-2xl text-white">No Activity Recorded Yet</h4>
            <p className="mt-2 text-xs text-neutral-400 max-w-md mx-auto leading-relaxed">
              Install the browser extension for X, Bluesky, YouTube, and Facebook or import an X or Facebook archive ZIP to populate your local database.
            </p>
            <div className="mt-5 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('extension')}
                className="h-8 px-3 border border-white bg-white text-black text-xs font-medium hover:bg-neutral-200 cursor-pointer"
              >
                Setup Extension
              </button>
              <button
                type="button"
                onClick={() => onNavigate('import')}
                className="h-8 px-3 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer"
              >
                Import Archive
              </button>
            </div>
          </div>
        ) : (
          <div className="divide-y divide-neutral-900">
            {recentActivities.map((ev) => {
              const externalUrl = ev.postUrl || ev.targetUrl;
              const platformLabel = getPlatformLabel(ev.platform);
              const subject =
                ev.eventType === 'follow' || ev.eventType === 'unfollow'
                  ? `@${ev.targetUsername ?? 'unknown'}`
                  : ev.postAuthorHandle
                    ? `@${ev.postAuthorHandle}`
                    : ev.postAuthorName
                      ? ev.postAuthorName
                      : ev.postId
                        ? `Post ${ev.postId}`
                        : `${platformLabel} Post`;

              return (
                <div
                  key={ev.id}
                  className="cv-row px-4 py-2 flex items-start justify-between gap-4 bg-black hover:bg-neutral-950"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-neutral-400">
                      <span className="text-white font-medium">
                        {formatEventLabel(ev.eventType, ev.platform)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{platformLabel}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-neutral-200">{subject}</span>
                      <span aria-hidden="true">·</span>
                      <span>{ev.sourceOrigin === 'archive_import' ? 'Archive Import' : 'Live Extension'}</span>
                      {ev.sourceBrowser && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{ev.sourceBrowser}</span>
                        </>
                      )}
                    </div>
                    <p
                      dir="auto"
                      className="mt-0.5 text-[12px] text-neutral-300 line-clamp-2 leading-snug"
                    >
                      {getActivityDisplayText(ev)}
                    </p>
                  </div>
                  <div className="shrink-0 flex flex-col items-end gap-1">
                    <span className="font-mono text-[10px] text-neutral-500 tabular-nums">
                      {ev.activityAt ? formatIso(ev.activityAt) : 'Unknown date'}
                    </span>
                    {externalUrl && (
                      <button
                        type="button"
                        aria-label={`Open on ${platformLabel}`}
                        onClick={() => openExternalUrl(externalUrl)}
                        className="inline-flex items-center gap-1 font-mono text-[10px] text-neutral-400 hover:text-white cursor-pointer"
                      >
                        <span>Open</span>
                        <ArrowUpRight className="w-3 h-3" strokeWidth={1.6} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
