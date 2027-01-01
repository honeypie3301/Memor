import { DiscordMessageActions } from './DiscordMessageActions';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpRight,
  CopyCheck,
  Download,
  LayoutGrid,
  Rows3,
  Search,
  Table2,
  Trash2,
} from 'lucide-react';
import { openExternalUrl } from '../desktopBridge';
import { getActivityDisplayText, parseRawMeta } from '../lib/activityStore';
import { collectPlatformOptions, getPlatformLabel } from '../lib/platforms/registry';
import type {
  ActivityDensity,
  ActivityEvent,
  ActivityFilter,
  ActivityLayoutMode,
  ActivityPage,
  ActivityViewOptions,
  DeduplicateResult,
} from '../types/activity';
import { ContextMenuItem } from './ContextMenu';
import { SharpCheckbox } from './SharpCheckbox';
import { SharpSelect } from './SharpSelect';

interface ActivityViewProps {
  pageData: ActivityPage;
  filter: ActivityFilter;
  viewOptions: ActivityViewOptions;
  loading: boolean;
  onFilterChange: (next: ActivityFilter) => void;
  onViewOptionsChange: (next: ActivityViewOptions) => void;
  onDeleteIds: (ids: string[]) => Promise<void>;
  onUndoDelete: () => Promise<void>;
  undoDeleteCount: number;
  localDeleteBusy: boolean;
  localDeleteStatus: string;
  onDeduplicate: () => Promise<DeduplicateResult>;
  onExport: (format: 'json' | 'csv') => Promise<void>;
  onOpenContextMenu: (x: number, y: number, items: ContextMenuItem[]) => void;
}

const TYPE_OPTIONS: Array<{ value: ActivityFilter['eventType']; label: string }> = [
  { value: 'all', label: 'All Types' },
  { value: 'like', label: 'Likes' },
  { value: 'unlike', label: 'Unlikes' },
  { value: 'dislike', label: 'Dislikes' },
  { value: 'undislike', label: 'Undislikes' },
  { value: 'rating', label: 'Ratings' },
  { value: 'review', label: 'Reviews' },
  { value: 'interest', label: 'Interests' },
  { value: 'collection', label: 'Collections' },
  { value: 'share', label: 'Shares' },
  { value: 'repost', label: 'Reposts' },
  { value: 'unrepost', label: 'Removed reposts' },
  { value: 'track', label: 'Playlist tracks' },
  { value: 'bookmark', label: 'Bookmarks' },
  { value: 'unbookmark', label: 'Removed Bookmarks' },
  { value: 'follow', label: 'Follows / Subscribes' },
  { value: 'unfollow', label: 'Unfollows / Unsubscribes' },
  { value: 'comment', label: 'Comments' },
];

const ORIGIN_OPTIONS: Array<{ value: ActivityFilter['sourceOrigin']; label: string }> = [
  { value: 'all', label: 'All Sources' },
  { value: 'live_extension', label: 'Live Extension' },
  { value: 'archive_import', label: 'Archive Import' },
];

const SORT_OPTIONS: Array<{ value: ActivityFilter['sortOrder']; label: string }> = [
  { value: 'newest', label: 'Newest First' },
  { value: 'oldest', label: 'Oldest First' },
];

const LAYOUT_MODES: Array<{ id: ActivityLayoutMode; label: string; icon: typeof Rows3 }> = [
  { id: 'list', label: 'List', icon: Rows3 },
  { id: 'table', label: 'Table', icon: Table2 },
  { id: 'cards', label: 'Cards', icon: LayoutGrid },
];

const DENSITY_OPTIONS: Array<{ id: ActivityDensity; label: string }> = [
  { id: 'ultra', label: 'Ultra' },
  { id: 'compact', label: 'Compact' },
  { id: 'standard', label: 'Standard' },
];

const COMPACT_DATE_FMT = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

const FULL_DATE_FMT = new Intl.DateTimeFormat(undefined, {
  year: 'numeric',
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function formatDate(iso: string | null, compact = false): string {
  if (!iso) return compact ? 'Unknown' : 'Unknown timestamp';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (compact ? COMPACT_DATE_FMT : FULL_DATE_FMT).format(d);
}

function formatEventTypeLabel(ev: ActivityEvent, meta: ReturnType<typeof parseRawMeta>): string {
  const { reactionType, discordAction } = meta;
  if (ev.platform === 'discord' && discordAction) {
    const labels: Record<string, string> = {
      message: 'message', edit: 'message edited', delete: 'message deleted',
      friend: 'friend added', unfriend: 'friend removed', reaction: 'reacted', unreaction: 'reaction removed',
    };
    if (Object.hasOwn(labels, discordAction)) return labels[discordAction];
  }
  if (ev.platform === 'github') {
    if (ev.eventType === 'bookmark') return 'starred';
    if (ev.eventType === 'unbookmark') return 'unstarred';
    if (ev.eventType === 'follow') return 'watched';
    if (ev.eventType === 'unfollow') return 'unwatched';
  }
  if (ev.platform === 'reddit') {
    if (ev.eventType === 'like') return 'upvoted';
    if (ev.eventType === 'unlike') return 'upvote removed';
    if (ev.eventType === 'dislike') return 'downvoted';
    if (ev.eventType === 'undislike') return 'downvote removed';
    if (ev.eventType === 'bookmark') return 'saved';
    if (ev.eventType === 'unbookmark') return 'unsaved';
  }
  if (ev.platform === 'youtube') {
    if (ev.eventType === 'follow') return 'subscribed';
    if (ev.eventType === 'unfollow') return 'unsubscribed';
  }
  if (ev.platform === 'facebook' && ev.eventType === 'like' && reactionType && reactionType !== 'like') {
    return `like (${reactionType})`;
  }
  return ev.eventType;
}

function getActorText(ev: ActivityEvent): string {
  const isFollow = ev.eventType === 'follow' || ev.eventType === 'unfollow';
  if (isFollow) return `@${ev.targetUsername ?? 'unknown'}`;
  if (ev.postAuthorHandle) return `@${ev.postAuthorHandle}`;
  if (ev.postAuthorName) return ev.postAuthorName;
  if (ev.postId) return `#${ev.postId}`;
  return 'Unknown target';
}

interface PreparedActivity {
  ev: ActivityEvent;
  externalUrl: string | null;
  meta: ReturnType<typeof parseRawMeta>;
  actorText: string;
  bodyText: string;
  platformLabel: string;
  eventLabel: string;
  compactEffectiveDate: string;
  fullEffectiveDate: string;
  compactCapturedDate: string;
}

interface ActivityRowProps {
  item: PreparedActivity;
  isSelected: boolean;
  showMeta: boolean;
  truncateText: boolean;
  onToggleRow: (id: string, checked: boolean, shiftKey: boolean) => void;
  onContextMenu: (e: React.MouseEvent, ev: ActivityEvent) => void;
}

const ActivityTableRow = memo(function ActivityTableRow({
  item,
  isSelected,
  showMeta,
  truncateText,
  tableCellPad,
  onToggleRow,
  onContextMenu,
}: ActivityRowProps & { tableCellPad: string }) {
  const { ev, externalUrl, meta, actorText, bodyText, platformLabel, eventLabel, compactEffectiveDate } = item;

  return (
    <tr
      onContextMenu={(e) => onContextMenu(e, ev)}
      className={`cv-row ${
        isSelected
          ? 'bg-neutral-900 text-white'
          : 'bg-black text-neutral-300 hover:bg-neutral-950 hover:text-white'
      }`}
    >
      <td className={`${tableCellPad} align-top`}>
        <SharpCheckbox
          checked={isSelected}
          onChange={(checked, shiftKey) => onToggleRow(ev.id, checked, shiftKey)}
          ariaLabel={`Select activity ${ev.id}`}
        />
      </td>
      <td className={`${tableCellPad} align-top font-mono text-[10.5px] uppercase text-white whitespace-nowrap`}>
        {eventLabel}
      </td>
      <td className={`${tableCellPad} align-top font-mono text-[10.5px] text-neutral-400 whitespace-nowrap`}>
        {platformLabel}
      </td>
      <td className={`${tableCellPad} align-top font-mono text-[11px] text-neutral-200 whitespace-nowrap`}>
        {actorText}
      </td>
      <td className={`${tableCellPad} align-top max-w-md`}>
        <p
          dir="auto"
          className={`text-[12px] leading-snug text-neutral-200 ${
            truncateText ? 'truncate' : 'break-words'
          }`}
        >
          {bodyText}
        </p>
        {showMeta && (meta.hasMedia || meta.quotedPostUrl || ev.sourceBrowser) && (
          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-neutral-500">
            <span>{ev.sourceOrigin === 'archive_import' ? 'Archive' : 'Live'}</span>
            {ev.sourceBrowser && (
              <>
                <span aria-hidden="true">·</span>
                <span>{ev.sourceBrowser}</span>
              </>
            )}
            {meta.hasMedia && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-neutral-300">Media</span>
              </>
            )}
            {meta.quotedPostUrl && (
              <>
                <span aria-hidden="true">·</span>
                <button
                  type="button"
                  onClick={() => openExternalUrl(meta.quotedPostUrl!)}
                  className="inline-flex items-center gap-0.5 text-neutral-300 hover:text-white cursor-pointer"
                >
                  <span>Quote</span>
                  <ArrowUpRight className="w-2.5 h-2.5" strokeWidth={1.7} />
                </button>
              </>
            )}
          </div>
        )}
      </td>
      <td className={`${tableCellPad} align-top font-mono text-[10.5px] text-neutral-500 tabular-nums whitespace-nowrap text-right`}>
        {compactEffectiveDate}
      </td>
      <td className={`${tableCellPad} align-top text-right whitespace-nowrap`}>
        {externalUrl ? (
          <button
            type="button"
            aria-label={`Open on ${platformLabel}`}
            onClick={() => openExternalUrl(externalUrl)}
            className="inline-flex items-center gap-1 font-mono text-[10.5px] text-neutral-400 hover:text-white cursor-pointer"
          >
            <span>Open</span>
            <ArrowUpRight className="w-3 h-3" strokeWidth={1.6} />
          </button>
        ) : (
          <span className="font-mono text-[10.5px] text-neutral-700">—</span>
        )}
      </td>
    </tr>
  );
});

const ActivityCardItem = memo(function ActivityCardItem({
  item,
  isSelected,
  showMeta,
  truncateText,
  cardPad,
  onToggleRow,
  onContextMenu,
}: ActivityRowProps & { cardPad: string }) {
  const { ev, externalUrl, meta, actorText, bodyText, platformLabel, eventLabel, compactEffectiveDate, compactCapturedDate } = item;

  return (
    <article
      onContextMenu={(e) => onContextMenu(e, ev)}
      className={`cv-row ${cardPad} border border-neutral-800 flex flex-col justify-between gap-2 ${
        isSelected
          ? 'bg-neutral-900 text-white border-neutral-600'
          : 'bg-black text-neutral-300 hover:bg-neutral-950 hover:text-white'
      }`}
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <SharpCheckbox
              checked={isSelected}
              onChange={(checked, shiftKey) => onToggleRow(ev.id, checked, shiftKey)}
              ariaLabel={`Select activity ${ev.id}`}
            />
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-neutral-400 min-w-0">
              <span className="uppercase text-white font-medium">{eventLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{platformLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="text-neutral-200 truncate">{actorText}</span>
            </div>
          </div>
          {externalUrl && (
            <button
              type="button"
              aria-label={`Open on ${platformLabel}`}
              onClick={() => openExternalUrl(externalUrl)}
              className="shrink-0 inline-flex items-center gap-0.5 font-mono text-[10px] text-neutral-400 hover:text-white cursor-pointer"
            >
              <span>Open</span>
              <ArrowUpRight className="w-3 h-3" strokeWidth={1.6} />
            </button>
          )}
        </div>

        <p
          dir="auto"
          className={`mt-1.5 text-[12px] leading-snug text-neutral-200 ${
            truncateText ? 'truncate' : 'line-clamp-3 break-words'
          }`}
        >
          {bodyText}
        </p>
      </div>

      <div className="pt-1.5 border-t border-neutral-900 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-neutral-500">
        <div className="flex flex-wrap items-center gap-1.5">
          {showMeta && (
            <>
              <span>{ev.sourceOrigin === 'archive_import' ? 'Archive' : 'Live'}</span>
              {meta.hasMedia && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-neutral-300">Media</span>
                </>
              )}
              {meta.quotedPostUrl && (
                <>
                  <span aria-hidden="true">·</span>
                  <button
                    type="button"
                    onClick={() => openExternalUrl(meta.quotedPostUrl!)}
                    className="inline-flex items-center gap-0.5 text-neutral-300 hover:text-white cursor-pointer"
                  >
                    <span>Quote</span>
                    <ArrowUpRight className="w-2.5 h-2.5" strokeWidth={1.7} />
                  </button>
                </>
              )}
            </>
          )}
        </div>
        <span className="tabular-nums">
          {ev.activityAt ? compactEffectiveDate : `Imported ${compactCapturedDate}`}
        </span>
      </div>
    </article>
  );
});

const ActivityListRow = memo(function ActivityListRow({
  item,
  isSelected,
  showMeta,
  truncateText,
  isUltra,
  isCompact,
  rowPadClass,
  onToggleRow,
  onContextMenu,
}: ActivityRowProps & { isUltra: boolean; isCompact: boolean; rowPadClass: string }) {
  const { ev, externalUrl, meta, actorText, bodyText, platformLabel, eventLabel, compactEffectiveDate, fullEffectiveDate, compactCapturedDate } = item;

  return (
    <div
      onContextMenu={(e) => onContextMenu(e, ev)}
      className={`cv-row ${rowPadClass} flex ${isUltra ? 'items-center' : 'items-start'} ${
        isSelected
          ? 'bg-neutral-900 text-white'
          : 'bg-black text-neutral-300 hover:bg-neutral-950 hover:text-white'
      }`}
    >
      <div className={isUltra ? '' : 'pt-0.5'}>
        <SharpCheckbox
          checked={isSelected}
          onChange={(checked, shiftKey) => onToggleRow(ev.id, checked, shiftKey)}
          ariaLabel={`Select activity ${ev.id}`}
        />
      </div>

      {isUltra ? (
        <>
          <div className="min-w-0 flex-1 flex items-center gap-2">
            <span className="font-mono text-[10px] uppercase text-white font-medium shrink-0">
              {eventLabel}
            </span>
            <span className="font-mono text-[10px] text-neutral-500 shrink-0">
              {platformLabel}
            </span>
            <span className="font-mono text-[10.5px] text-neutral-300 shrink-0">
              {actorText}
            </span>
            {showMeta && meta.hasMedia && (
              <span className="font-mono text-[10px] text-neutral-400 shrink-0">· Media</span>
            )}
            {showMeta && meta.quotedPostUrl && (
              <button
                type="button"
                onClick={() => openExternalUrl(meta.quotedPostUrl!)}
                className="font-mono text-[10px] text-neutral-400 hover:text-white inline-flex items-center gap-0.5 shrink-0 cursor-pointer"
              >
                <span>· Quote</span>
                <ArrowUpRight className="w-2.5 h-2.5" strokeWidth={1.7} />
              </button>
            )}
            <span
              dir="auto"
              className="text-[12px] text-neutral-300 truncate min-w-0 flex-1"
            >
              {bodyText}
            </span>
          </div>
          <div className="shrink-0 flex items-center gap-3 font-mono text-[10px] text-neutral-500 tabular-nums">
            <span className="hidden sm:inline">{compactEffectiveDate}</span>
            {externalUrl && (
              <button
                type="button"
                aria-label={`Open on ${platformLabel}`}
                onClick={() => openExternalUrl(externalUrl)}
                className="inline-flex items-center gap-0.5 text-neutral-400 hover:text-white cursor-pointer"
              >
                <span>Open</span>
                <ArrowUpRight className="w-3 h-3" strokeWidth={1.6} />
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-neutral-400">
              <span className="uppercase text-white font-medium">{eventLabel}</span>
              <span aria-hidden="true">·</span>
              <span>{platformLabel}</span>
              <span aria-hidden="true">·</span>
              <span className="text-neutral-200">{actorText}</span>
              {showMeta && (
                <>
                  <span aria-hidden="true">·</span>
                  <span>
                    {ev.sourceOrigin === 'archive_import' ? 'Archive Import' : 'Live Extension'}
                  </span>
                  {ev.sourceBrowser && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{ev.sourceBrowser}</span>
                    </>
                  )}
                  {ev.postId && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-neutral-500">#{ev.postId}</span>
                    </>
                  )}
                  {meta.hasMedia && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-neutral-300">Media</span>
                    </>
                  )}
                  {meta.quotedPostUrl && (
                    <>
                      <span aria-hidden="true">·</span>
                      <button
                        type="button"
                        onClick={() => openExternalUrl(meta.quotedPostUrl!)}
                        className="inline-flex items-center gap-0.5 text-neutral-300 hover:text-white cursor-pointer"
                      >
                        <span>Quote</span>
                        <ArrowUpRight className="w-2.5 h-2.5" strokeWidth={1.7} />
                      </button>
                    </>
                  )}
                </>
              )}
            </div>

            <p
              dir="auto"
              className={`mt-0.5 text-[12px] leading-snug text-neutral-200 ${
                truncateText ? 'truncate' : 'break-words'
              }`}
            >
              {bodyText}
            </p>
          </div>

          <div className="shrink-0 flex flex-col items-end gap-0.5">
            <span className="font-mono text-[10px] text-neutral-500 tabular-nums">
              {ev.activityAt
                ? isCompact
                  ? compactEffectiveDate
                  : fullEffectiveDate
                : 'Timestamp unknown'}
            </span>
            {!isCompact && (
              <span className="font-mono text-[10px] text-neutral-600 tabular-nums">
                {ev.activityAt ? 'Observed' : `Imported ${compactCapturedDate}`}
              </span>
            )}
            {externalUrl && (
              <button
                type="button"
                aria-label={`Open on ${platformLabel}`}
                onClick={() => openExternalUrl(externalUrl)}
                className="inline-flex items-center gap-1 font-mono text-[10px] text-neutral-400 hover:text-white cursor-pointer"
              >
                <span>{isCompact ? 'Open' : `Open on ${platformLabel}`}</span>
                <ArrowUpRight className="w-3 h-3" strokeWidth={1.6} />
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
});

export function ActivityView({
  pageData,
  filter,
  viewOptions,
  loading,
  onFilterChange,
  onViewOptionsChange,
  onDeleteIds,
  onUndoDelete,
  undoDeleteCount,
  localDeleteBusy,
  localDeleteStatus,
  onDeduplicate,
  onExport,
  onOpenContextMenu,
}: ActivityViewProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const selectionAnchor = useRef<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [deduping, setDeduping] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  useEffect(() => {
    selectionAnchor.current = null;
    setSelectedIds([]);
  }, [pageData.page, filter.platform, filter.eventType, filter.sourceOrigin, filter.search, filter.username, filter.dateFrom, filter.dateTo, filter.sortOrder]);

  useEffect(() => {
    const idSet = new Set(pageData.items.map((item) => item.id));
    setSelectedIds((prev) => {
      if (prev.length === 0) return prev;
      const next = prev.filter((id) => idSet.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [pageData.items]);

  const onOpenContextMenuRef = useRef(onOpenContextMenu);
  onOpenContextMenuRef.current = onOpenContextMenu;
  const onDeleteIdsRef = useRef(onDeleteIds);
  onDeleteIdsRef.current = onDeleteIds;

  const platformOptions = useMemo(
    () => collectPlatformOptions(pageData.items),
    [pageData.items]
  );

  const preparedItems = useMemo<PreparedActivity[]>(
    () =>
      pageData.items.map((ev) => {
        const meta = parseRawMeta(ev.rawMeta);
        return {
          ev,
          externalUrl: ev.postUrl || ev.targetUrl,
          meta,
          actorText: getActorText(ev),
          bodyText: getActivityDisplayText(ev),
          platformLabel: [getPlatformLabel(ev.platform), meta.discordLocation].filter(Boolean).join(' · '),
          eventLabel: formatEventTypeLabel(ev, meta),
          compactEffectiveDate: formatDate(ev.activityAt ?? ev.capturedAt, true),
          fullEffectiveDate: formatDate(ev.activityAt ?? ev.capturedAt, false),
          compactCapturedDate: formatDate(ev.capturedAt, true),
        };
      }),
    [pageData.items]
  );

  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const visibleIds = useMemo(() => pageData.items.map((item) => item.id), [pageData.items]);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedIdSet.has(id));

  const toggleSelectAll = useCallback(
    (checked: boolean) => {
      selectionAnchor.current = null;
      setSelectedIds(checked ? visibleIds : []);
    },
    [visibleIds]
  );

  const toggleRow = useCallback((id: string, checked: boolean, shiftKey: boolean) => {
    const anchorIndex = selectionAnchor.current === null ? -1 : visibleIds.indexOf(selectionAnchor.current);
    const clickedIndex = visibleIds.indexOf(id);
    const range = shiftKey && anchorIndex >= 0 && clickedIndex >= 0
      ? visibleIds.slice(Math.min(anchorIndex, clickedIndex), Math.max(anchorIndex, clickedIndex) + 1)
      : [id];
    if (!shiftKey || anchorIndex < 0) selectionAnchor.current = id;
    setSelectedIds((previous) => {
      const selected = new Set(previous);
      for (const recordId of range) {
        if (checked) selected.add(recordId);
        else selected.delete(recordId);
      }
      return [...selected];
    });
  }, [visibleIds]);

  const copyText = useCallback(async (val: string, label: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setNotice(`Copied ${label}`);
      window.setTimeout(() => setNotice(null), 2200);
    } catch {
      setNotice(`Failed to copy ${label}`);
    }
  }, []);

  const handleRowContextMenu = useCallback(
    (e: React.MouseEvent, ev: ActivityEvent) => {
      e.preventDefault();
      const url = ev.postUrl || ev.targetUrl;
      const refId = ev.postId || ev.targetUsername;
      const platformLabel = getPlatformLabel(ev.platform);
      onOpenContextMenuRef.current(e.clientX, e.clientY, [
        {
          id: 'open-platform',
          label: `Open on ${platformLabel}`,
          disabled: !url,
          onSelect: () => {
            if (url) void openExternalUrl(url);
          },
        },
        {
          id: 'copy-url',
          label: 'Copy URL',
          disabled: !url,
          onSelect: () => {
            if (url) void copyText(url, 'URL');
          },
        },
        {
          id: 'copy-id',
          label: ev.postId ? 'Copy Post ID' : 'Copy Target Handle',
          disabled: !refId,
          onSelect: () => {
            if (refId) void copyText(refId, ev.postId ? 'post ID' : 'handle');
          },
        },
        {
          id: 'delete-row',
          label: 'Delete record locally',
          separatorBefore: true,
          onSelect: () => {
            void onDeleteIdsRef.current([ev.id]);
          },
        },
      ]);
    },
    [copyText]
  );

  const isUltra = viewOptions.density === 'ultra';
  const isCompact = viewOptions.density === 'compact';

  const rowPadClass = isUltra
    ? 'px-2.5 py-1 gap-2'
    : isCompact
      ? 'px-3 py-1.5 gap-2.5'
      : 'px-3.5 py-3 gap-3';

  const tableCellPad = isUltra ? 'px-2 py-1' : isCompact ? 'px-2.5 py-1.5' : 'px-3 py-2.5';
  const cardPad = isUltra ? 'p-2.5' : isCompact ? 'p-3' : 'p-4';

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-800 pb-3">
        <div>
          <h2 className="font-editorial text-2xl font-normal tracking-[-0.02em] text-white">
            Activity Timeline
          </h2>
          <p className="mt-0.5 font-mono text-[11px] text-neutral-400 tabular-nums">
            {pageData.totalCount.toLocaleString()} matching records · Page {pageData.page} of{' '}
            {pageData.totalPages}
            {notice ? ` · ${notice}` : ''}
            {localDeleteStatus && <span role="status"> · {localDeleteStatus}</span>}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {undoDeleteCount > 0 && (
            <button type="button" disabled={localDeleteBusy} onClick={() => void onUndoDelete()}
              className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white disabled:opacity-40 cursor-pointer">
              Undo local delete ({undoDeleteCount})
            </button>
          )}
          {selectedIds.length > 0 && (
            <button
              type="button"
              disabled={localDeleteBusy}
              onClick={() => void onDeleteIds(selectedIds)}
              className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>Delete locally ({selectedIds.length})</span>
            </button>
          )}
          <button
            type="button"
            disabled={deduping}
            onClick={async () => {
              setDeduping(true);
              try {
                const res = await onDeduplicate();
                setNotice(
                  res.deletedCount > 0
                    ? `Removed ${res.deletedCount.toLocaleString()} duplicate${res.deletedCount === 1 ? '' : 's'} (${res.scannedRows.toLocaleString()} scanned in ${res.elapsedMs} ms)`
                    : `No duplicates found (${res.scannedRows.toLocaleString()} scanned in ${res.elapsedMs} ms)`
                );
              } catch (err) {
                setNotice(err instanceof Error ? err.message : String(err));
              } finally {
                setDeduping(false);
              }
            }}
            className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <CopyCheck className="w-3.5 h-3.5" strokeWidth={1.6} />
            <span>{deduping ? 'Removing...' : 'Remove Duplicates'}</span>
          </button>
          <button
            type="button"
            onClick={() => onExport('csv')}
            className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
            <span>Export CSV</span>
          </button>
          <button
            type="button"
            onClick={() => onExport('json')}
            className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
            <span>Export JSON</span>
          </button>
        </div>
      </div>

      <DiscordMessageActions events={pageData.items.filter((event) => selectedIdSet.has(event.id))} />

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-6 gap-2">
        <div className="relative xl:col-span-2">
          <Search
            className="w-3.5 h-3.5 text-neutral-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
            strokeWidth={1.6}
          />
          <input
            ref={searchInputRef}
            type="text"
            value={filter.search}
            spellCheck={false}
            aria-label="Search activities"
            placeholder="Search post text, handle, ID... (Ctrl+F)"
            onChange={(e) =>
              onFilterChange({ ...filter, search: e.target.value, page: 1 })
            }
            className="w-full h-8 pl-8 pr-2.5 border border-neutral-800 bg-black text-xs text-white placeholder:text-neutral-600 focus:border-neutral-500 focus:outline-none"
          />
        </div>

        <SharpSelect
          size="md"
          ariaLabel="Filter by activity type"
          value={filter.eventType}
          options={TYPE_OPTIONS}
          onChange={(eventType) => onFilterChange({ ...filter, eventType, page: 1 })}
        />

        <SharpSelect
          size="md"
          ariaLabel="Filter by source origin"
          value={filter.sourceOrigin}
          options={ORIGIN_OPTIONS}
          onChange={(sourceOrigin) => onFilterChange({ ...filter, sourceOrigin, page: 1 })}
        />

        <input
          type="text"
          value={filter.username}
          spellCheck={false}
          aria-label="Filter by username"
          placeholder="Filter @username"
          onChange={(e) =>
            onFilterChange({ ...filter, username: e.target.value, page: 1 })
          }
          className="w-full h-8 px-2.5 border border-neutral-800 bg-black font-mono text-[11px] text-white placeholder:text-neutral-600 focus:border-neutral-500 focus:outline-none"
        />

        <SharpSelect
          size="md"
          ariaLabel="Sort order"
          value={filter.sortOrder}
          options={SORT_OPTIONS}
          onChange={(sortOrder) => onFilterChange({ ...filter, sortOrder, page: 1 })}
        />
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2.5 text-[11px]">
        <div className="flex flex-wrap items-center gap-2.5">
          <label className="flex items-center gap-1.5 text-neutral-400">
            <span>From</span>
            <input
              type="date"
              value={filter.dateFrom}
              onChange={(e) =>
                onFilterChange({ ...filter, dateFrom: e.target.value, page: 1 })
              }
              className="h-7 px-2 border border-neutral-800 bg-black font-mono text-[11px] text-white focus:border-neutral-500 focus:outline-none"
            />
          </label>
          <label className="flex items-center gap-1.5 text-neutral-400">
            <span>To</span>
            <input
              type="date"
              value={filter.dateTo}
              onChange={(e) =>
                onFilterChange({ ...filter, dateTo: e.target.value, page: 1 })
              }
              className="h-7 px-2 border border-neutral-800 bg-black font-mono text-[11px] text-white focus:border-neutral-500 focus:outline-none"
            />
          </label>
          <SharpSelect
            ariaLabel="Filter by platform"
            value={filter.platform ?? 'all'}
            options={platformOptions}
            onChange={(platform) => onFilterChange({ ...filter, platform, page: 1 })}
          />
          {(filter.search ||
            (filter.platform && filter.platform !== 'all') ||
            filter.eventType !== 'all' ||
            filter.sourceOrigin !== 'all' ||
            filter.username ||
            filter.dateFrom ||
            filter.dateTo) && (
            <button
              type="button"
              onClick={() =>
                onFilterChange({
                  ...filter,
                  search: '',
                  platform: 'all',
                  eventType: 'all',
                  sourceOrigin: 'all',
                  username: '',
                  dateFrom: '',
                  dateTo: '',
                  page: 1,
                })
              }
              className="h-7 px-2 border border-neutral-800 bg-black text-neutral-400 hover:border-neutral-500 hover:text-white cursor-pointer whitespace-nowrap"
            >
              Clear Filters
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Activity layout mode" className="inline-flex border border-neutral-800 bg-black divide-x divide-neutral-800">
            {LAYOUT_MODES.map((mode) => {
              const Icon = mode.icon;
              const active = viewOptions.layoutMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onViewOptionsChange({ ...viewOptions, layoutMode: mode.id })}
                  className={`h-7 px-2 inline-flex items-center gap-1 font-mono text-[10.5px] whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-white text-black font-medium'
                      : 'bg-black text-neutral-400 hover:text-white'
                  }`}
                >
                  <Icon className="w-3 h-3" strokeWidth={1.7} />
                  <span>{mode.label}</span>
                </button>
              );
            })}
          </div>

          <div role="group" aria-label="Row density" className="inline-flex border border-neutral-800 bg-black divide-x divide-neutral-800">
            {DENSITY_OPTIONS.map((opt) => {
              const active = viewOptions.density === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onViewOptionsChange({ ...viewOptions, density: opt.id })}
                  className={`h-7 px-2 font-mono text-[10.5px] whitespace-nowrap cursor-pointer ${
                    active
                      ? 'bg-neutral-200 text-black font-medium'
                      : 'bg-black text-neutral-400 hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            aria-pressed={viewOptions.showMeta}
            onClick={() =>
              onViewOptionsChange({ ...viewOptions, showMeta: !viewOptions.showMeta })
            }
            className={`h-7 px-2 border font-mono text-[10.5px] whitespace-nowrap cursor-pointer ${
              viewOptions.showMeta
                ? 'border-neutral-600 bg-neutral-900 text-white'
                : 'border-neutral-800 bg-black text-neutral-500 hover:text-white'
            }`}
          >
            Meta
          </button>

          <button
            type="button"
            aria-pressed={viewOptions.truncateText}
            onClick={() =>
              onViewOptionsChange({ ...viewOptions, truncateText: !viewOptions.truncateText })
            }
            className={`h-7 px-2 border font-mono text-[10.5px] whitespace-nowrap cursor-pointer ${
              viewOptions.truncateText
                ? 'border-neutral-600 bg-neutral-900 text-white'
                : 'border-neutral-800 bg-black text-neutral-500 hover:text-white'
            }`}
          >
            1-Line
          </button>
        </div>
      </div>

      <div className="border border-neutral-800 bg-black">
        <div className="px-3 py-1.5 border-b border-neutral-800 bg-neutral-950 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <SharpCheckbox
              checked={allVisibleSelected}
              onChange={toggleSelectAll}
              ariaLabel="Select all visible activities"
            />
            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
              {selectedIds.length > 0
                ? `${selectedIds.length} selected`
                : 'Select visible rows'}
            </span>
          </div>
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">
            Right-click record for actions
          </span>
        </div>

        {loading ? (
          <div className="py-12 text-center font-mono text-xs text-neutral-500">
            Loading activities...
          </div>
        ) : pageData.items.length === 0 ? (
          <div className="py-12 px-6 text-center">
            <h3 className="font-editorial text-2xl text-white">No Matching Activities</h3>
            <p className="mt-2 text-xs text-neutral-400">
              Adjust your search or filters, or import an archive to add records.
            </p>
          </div>
        ) : viewOptions.layoutMode === 'table' ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-800 bg-neutral-950 font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                  <th className={`${tableCellPad} w-8`} aria-label="Select" />
                  <th className={`${tableCellPad} whitespace-nowrap`}>Type</th>
                  <th className={`${tableCellPad} whitespace-nowrap`}>Platform</th>
                  <th className={`${tableCellPad} whitespace-nowrap`}>Actor</th>
                  <th className={tableCellPad}>Content</th>
                  <th className={`${tableCellPad} whitespace-nowrap text-right`}>Time</th>
                  <th className={`${tableCellPad} whitespace-nowrap text-right`}>Link</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-900">
                {preparedItems.map((item) => (
                  <ActivityTableRow
                    key={item.ev.id}
                    item={item}
                    isSelected={selectedIdSet.has(item.ev.id)}
                    showMeta={viewOptions.showMeta}
                    truncateText={viewOptions.truncateText}
                    tableCellPad={tableCellPad}
                    onToggleRow={toggleRow}
                    onContextMenu={handleRowContextMenu}
                  />
                ))}
              </tbody>
            </table>
          </div>
        ) : viewOptions.layoutMode === 'cards' ? (
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2 p-2 bg-[#050505]">
            {preparedItems.map((item) => (
              <ActivityCardItem
                key={item.ev.id}
                item={item}
                isSelected={selectedIdSet.has(item.ev.id)}
                showMeta={viewOptions.showMeta}
                truncateText={viewOptions.truncateText}
                cardPad={cardPad}
                onToggleRow={toggleRow}
                onContextMenu={handleRowContextMenu}
              />
            ))}
          </div>
        ) : (
          <div className="divide-y divide-neutral-900">
            {preparedItems.map((item) => (
              <ActivityListRow
                key={item.ev.id}
                item={item}
                isSelected={selectedIdSet.has(item.ev.id)}
                showMeta={viewOptions.showMeta}
                truncateText={viewOptions.truncateText}
                isUltra={isUltra}
                isCompact={isCompact}
                rowPadClass={rowPadClass}
                onToggleRow={toggleRow}
                onContextMenu={handleRowContextMenu}
              />
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between pt-1">
        <span className="font-mono text-[11px] text-neutral-500 tabular-nums">
          Showing {pageData.items.length} of {pageData.totalCount.toLocaleString()}
        </span>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={pageData.page <= 1}
            onClick={() => onFilterChange({ ...filter, page: Math.max(1, pageData.page - 1) })}
            className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white disabled:opacity-40 cursor-pointer"
          >
            Previous
          </button>
          <span className="font-mono text-[11px] text-neutral-300 tabular-nums px-2">
            {pageData.page} / {pageData.totalPages}
          </span>
          <button
            type="button"
            disabled={pageData.page >= pageData.totalPages}
            onClick={() =>
              onFilterChange({
                ...filter,
                page: Math.min(pageData.totalPages, pageData.page + 1),
              })
            }
            className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white disabled:opacity-40 cursor-pointer"
          >
            Next
          </button>
        </div>
      </div>
    </div>
  );
}
