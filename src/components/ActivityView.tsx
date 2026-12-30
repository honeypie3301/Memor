import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Download, Search, Trash2 } from 'lucide-react';
import { openExternalUrl } from '../desktopBridge';
import { ContextMenuItem } from './ContextMenu';
import { SharpCheckbox } from './SharpCheckbox';
import { SharpSelect } from './SharpSelect';
import { collectPlatformOptions, getPlatformLabel } from '../lib/platforms/registry';
import type { ActivityEvent, ActivityFilter, ActivityPage } from '../types/activity';

interface ActivityViewProps {
  pageData: ActivityPage;
  filter: ActivityFilter;
  loading: boolean;
  onFilterChange: (next: ActivityFilter) => void;
  onDeleteIds: (ids: string[]) => Promise<void>;
  onExport: (format: 'json' | 'csv') => Promise<void>;
  onOpenContextMenu: (x: number, y: number, items: ContextMenuItem[]) => void;
}

const TYPE_OPTIONS: Array<{ value: ActivityFilter['eventType']; label: string }> = [
  { value: 'all', label: 'All Types' },
  { value: 'like', label: 'Likes' },
  { value: 'unlike', label: 'Unlikes' },
  { value: 'bookmark', label: 'Bookmarks' },
  { value: 'unbookmark', label: 'Removed Bookmarks' },
  { value: 'follow', label: 'Follows' },
  { value: 'unfollow', label: 'Unfollows' },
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

function formatDate(iso: string | null): string {
  if (!iso) return 'Unknown timestamp';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ActivityView({
  pageData,
  filter,
  loading,
  onFilterChange,
  onDeleteIds,
  onExport,
  onOpenContextMenu,
}: ActivityViewProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [notice, setNotice] = useState<string | null>(null);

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
    setSelectedIds([]);
  }, [pageData.page, filter.platform, filter.eventType, filter.sourceOrigin, filter.search, filter.username]);

  const platformOptions = collectPlatformOptions(pageData.items);

  const visibleIds = pageData.items.map((item) => item.id);
  const allVisibleSelected =
    visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));

  const toggleSelectAll = (checked: boolean) => {
    setSelectedIds(checked ? visibleIds : []);
  };

  const toggleRow = (id: string, checked: boolean) => {
    setSelectedIds((prev) =>
      checked ? Array.from(new Set([...prev, id])) : prev.filter((item) => item !== id)
    );
  };

  const copyText = async (val: string, label: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setNotice(`Copied ${label}`);
      window.setTimeout(() => setNotice(null), 2200);
    } catch {
      setNotice(`Failed to copy ${label}`);
    }
  };

  const handleRowContextMenu = (e: React.MouseEvent, ev: ActivityEvent) => {
    e.preventDefault();
    const url = ev.postUrl || ev.targetUrl;
    const refId = ev.postId || ev.targetUsername;
    onOpenContextMenu(e.clientX, e.clientY, [
      {
        id: 'open-x',
        label: 'Open on X',
        disabled: !url,
        onSelect: () => {
          if (url) openExternalUrl(url);
        },
      },
      {
        id: 'copy-url',
        label: 'Copy URL',
        disabled: !url,
        onSelect: () => {
          if (url) copyText(url, 'URL');
        },
      },
      {
        id: 'copy-id',
        label: ev.postId ? 'Copy Post ID' : 'Copy Target Handle',
        disabled: !refId,
        onSelect: () => {
          if (refId) copyText(refId, ev.postId ? 'post ID' : 'handle');
        },
      },
      {
        id: 'delete-row',
        label: 'Delete Record',
        separatorBefore: true,
        onSelect: () => {
          void onDeleteIds([ev.id]);
        },
      },
    ]);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-800 pb-4">
        <div>
          <h2 className="font-editorial text-2xl font-normal tracking-[-0.02em] text-white">
            Activity Timeline
          </h2>
          <p className="mt-1 font-mono text-[11px] text-neutral-400 tabular-nums">
            {pageData.totalCount.toLocaleString()} matching records · Page {pageData.page} of{' '}
            {pageData.totalPages}
            {notice ? ` · ${notice}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {selectedIds.length > 0 && (
            <button
              type="button"
              onClick={() => onDeleteIds(selectedIds)}
              className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>Delete ({selectedIds.length})</span>
            </button>
          )}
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
          ariaLabel="Filter by activity type"
          value={filter.eventType}
          options={TYPE_OPTIONS}
          onChange={(eventType) => onFilterChange({ ...filter, eventType, page: 1 })}
        />

        <SharpSelect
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
          ariaLabel="Sort order"
          value={filter.sortOrder}
          options={SORT_OPTIONS}
          onChange={(sortOrder) => onFilterChange({ ...filter, sortOrder, page: 1 })}
        />
      </div>

      <div className="flex flex-wrap items-center gap-3 text-[11px]">
        <label className="flex items-center gap-2 text-neutral-400">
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
        <label className="flex items-center gap-2 text-neutral-400">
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
            className="h-7 px-2 border border-neutral-800 bg-black text-neutral-400 hover:border-neutral-500 hover:text-white cursor-pointer"
          >
            Clear Filters
          </button>
        )}
      </div>

      <div className="border border-neutral-800 bg-black">
        <div className="px-3 py-2 border-b border-neutral-800 bg-neutral-950 flex items-center justify-between gap-3">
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
            Right-click row for actions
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
        ) : (
          <div className="divide-y divide-neutral-900">
            {pageData.items.map((ev) => {
              const isSelected = selectedIds.includes(ev.id);
              const externalUrl = ev.postUrl || ev.targetUrl;
              const isFollow = ev.eventType === 'follow' || ev.eventType === 'unfollow';
              const actorText = isFollow
                ? `@${ev.targetUsername ?? 'unknown'}`
                : ev.postAuthorHandle
                  ? `@${ev.postAuthorHandle}`
                  : ev.postId
                    ? `Post ${ev.postId}`
                    : 'Unknown target';

              return (
                <div
                  key={ev.id}
                  onContextMenu={(e) => handleRowContextMenu(e, ev)}
                  className={`cv-row px-3 py-2.5 flex items-start gap-3 transition-colors ${
                    isSelected
                      ? 'bg-neutral-900 text-white'
                      : 'bg-black text-neutral-300 hover:bg-neutral-950 hover:text-white'
                  }`}
                >
                  <div className="pt-0.5">
                    <SharpCheckbox
                      checked={isSelected}
                      onChange={(c) => toggleRow(ev.id, c)}
                      ariaLabel={`Select activity ${ev.id}`}
                    />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 font-mono text-[10.5px] text-neutral-400">
                      <span className="uppercase text-white font-medium">{ev.eventType}</span>
                      <span aria-hidden="true">·</span>
                      <span>{getPlatformLabel(ev.platform)}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-neutral-200">{actorText}</span>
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
                    </div>

                    <p className="mt-1 text-[12.5px] leading-snug text-neutral-200 break-words">
                      {ev.postText ??
                        (ev.targetDisplayName
                          ? `${ev.targetDisplayName} (@${ev.targetUsername ?? 'unknown'})`
                          : ev.targetUrl ?? 'No post text captured.')}
                    </p>
                  </div>

                  <div className="shrink-0 flex flex-col items-end gap-1">
                    <span className="font-mono text-[10.5px] text-neutral-500 tabular-nums">
                      {ev.activityAt ? formatDate(ev.activityAt) : 'Timestamp unknown'}
                    </span>
                    <span className="font-mono text-[10px] text-neutral-600 tabular-nums">
                      {ev.activityAt
                        ? 'Observed'
                        : `Imported ${formatDate(ev.capturedAt)}`}
                    </span>
                    {externalUrl && (
                      <button
                        type="button"
                        onClick={() => openExternalUrl(externalUrl)}
                        className="mt-0.5 inline-flex items-center gap-1 font-mono text-[10.5px] text-neutral-400 hover:text-white cursor-pointer"
                      >
                        <span>Open on X</span>
                        <ArrowUpRight className="w-3 h-3" strokeWidth={1.6} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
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
