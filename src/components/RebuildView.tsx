import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { desktopBridge, openExternalUrl } from '../desktopBridge';
import {
  DEFAULT_REBUILD_SCOPE,
  REBUILD_PACING_CONFIG,
  formatEtaDuration,
} from '../lib/rebuildLogic';
import { REQUIRED_EXTENSION_VERSION, isVersionOlder } from '../lib/buildInfo';
import { getPlatformLabel } from '../lib/platforms/registry';
import { SharpCheckbox } from './SharpCheckbox';
import { SharpSelect, type SelectOption } from './SharpSelect';
import type {
  RebuildActionType,
  RebuildItemStatus,
  RebuildPacingPreset,
  RebuildPreview,
  RebuildScope,
  RebuildState,
} from '../types/activity';

interface RebuildViewProps {
  onRefreshParent?: () => Promise<void>;
}

const ITEMS_PER_PAGE = 25;

const TIME_FMT = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

function formatTimestamp(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return TIME_FMT.format(d);
}

function formatRunStatusLabel(status: string): string {
  switch (status) {
    case 'running':
      return 'RUNNING';
    case 'cooling_down':
      return 'COOLING DOWN';
    case 'paused':
      return 'PAUSED';
    case 'completed':
      return 'COMPLETED';
    case 'cancelled':
      return 'CANCELLED';
    default:
      return status.toUpperCase();
  }
}

function formatItemStatusLabel(status: RebuildItemStatus): string {
  switch (status) {
    case 'pending':
      return 'PENDING';
    case 'attempting':
      return 'ATTEMPTING';
    case 'completed':
      return 'COMPLETED';
    case 'already_applied':
      return 'ALREADY APPLIED';
    case 'unavailable':
      return 'UNAVAILABLE';
    case 'failed':
      return 'FAILED';
    case 'skipped':
      return 'SKIPPED';
  }
}

function itemStatusClass(status: RebuildItemStatus): string {
  switch (status) {
    case 'completed':
      return 'text-white font-medium';
    case 'already_applied':
      return 'text-neutral-300';
    case 'attempting':
      return 'text-white underline';
    case 'unavailable':
      return 'text-neutral-500';
    case 'failed':
      return 'text-red-400';
    default:
      return 'text-neutral-400';
  }
}

const ACTION_LABELS: Record<RebuildActionType, string> = {
  follow: 'Follows',
  bookmark: 'Bookmarks',
  like: 'Likes',
};

const PACING_OPTIONS: SelectOption<RebuildPacingPreset>[] = [
  { value: 'standard', label: 'Standard Conservative' },
  { value: 'new_account', label: 'New Account (Extra Gentle)' },
];

const STATUS_FILTER_OPTIONS: SelectOption<'all' | RebuildItemStatus>[] = [
  { value: 'all', label: 'All Statuses' },
  { value: 'pending', label: 'Pending' },
  { value: 'attempting', label: 'Attempting' },
  { value: 'completed', label: 'Completed' },
  { value: 'already_applied', label: 'Already Applied' },
  { value: 'unavailable', label: 'Unavailable' },
  { value: 'failed', label: 'Failed' },
  { value: 'skipped', label: 'Skipped' },
];

export function RebuildView({ onRefreshParent }: RebuildViewProps) {
  const [scope, setScope] = useState<RebuildScope>(DEFAULT_REBUILD_SCOPE);
  const [pacingPreset, setPacingPreset] = useState<RebuildPacingPreset>('standard');
  const [ignoreGuardrails, setIgnoreGuardrails] = useState<boolean>(false);
  const [preview, setPreview] = useState<RebuildPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  const [state, setState] = useState<RebuildState | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [confirmHandleInput, setConfirmHandleInput] = useState('');
  const [confirmedChecked, setConfirmedChecked] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | RebuildItemStatus>('all');
  const [page, setPage] = useState(1);

  const loadPreview = useCallback(async () => {
    setPreviewLoading(true);
    try {
      const res = await desktopBridge.buildRebuildPreview(scope, pacingPreset, ignoreGuardrails);
      setPreview(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to build rebuild preview.');
    } finally {
      setPreviewLoading(false);
    }
  }, [scope, pacingPreset, ignoreGuardrails]);

  const loadState = useCallback(async () => {
    try {
      const res = await desktopBridge.getRebuildState();
      setState(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load rebuild state.');
    }
  }, []);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const run = state?.run ?? null;
  const runActive = run?.status === 'running' || run?.status === 'cooling_down';
  const shouldPoll = Boolean(runActive || state?.accountCheckRequested);

  useEffect(() => {
    if (!shouldPoll) return;
    const id = window.setInterval(() => {
      void loadState();
    }, 2500);
    return () => window.clearInterval(id);
  }, [shouldPoll, loadState]);

  const platform = scope.platform ?? 'x';
  const detectedHandle = (state?.account.platform || 'x') === platform
    ? state?.account.handle?.trim().replace(/^@+/, '').toLowerCase() || ''
    : '';
  const extensionOutdated = isVersionOlder(
    state?.account.extensionVersion ?? null,
    REQUIRED_EXTENSION_VERSION
  );

  useEffect(() => {
    if (detectedHandle && !confirmHandleInput) {
      setConfirmHandleInput(detectedHandle);
    }
  }, [detectedHandle, confirmHandleInput]);

  const normalizedConfirm = confirmHandleInput.trim().replace(/^@+/, '').toLowerCase();
  const destinationMatches = Boolean(detectedHandle && normalizedConfirm === detectedHandle);
  const canStart =
    !actionBusy &&
    !runActive &&
    (preview?.counts.totalCount ?? 0) > 0 &&
    confirmedChecked &&
    destinationMatches &&
    !extensionOutdated;

  const handleCheckAccount = async () => {
    setActionBusy(true);
    setErrorMsg(null);
    setConfirmedChecked(false);
    try {
      const next = await desktopBridge.requestXAccountCheck(platform);
      setState(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Account check failed.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleStart = async () => {
    if (!canStart) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const next = await desktopBridge.startRebuild(
        scope,
        normalizedConfirm,
        pacingPreset,
        ignoreGuardrails
      );
      setState(next);
      setPage(1);
      if (onRefreshParent) await onRefreshParent();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to start Account Rebuild.');
    } finally {
      setActionBusy(false);
    }
  };

  const handlePause = async () => {
    if (!run) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const next = await desktopBridge.pauseRebuild(run.id);
      setState(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to pause rebuild.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleResume = async () => {
    if (!run) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const next = await desktopBridge.resumeRebuild(run.id);
      setState(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to resume rebuild.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleCancel = async () => {
    if (!run) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const next = await desktopBridge.cancelRebuild(run.id);
      setState(next);
      setConfirmedChecked(false);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to cancel rebuild.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleToggleMidRunGuardrails = async () => {
    if (!run) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const next = await desktopBridge.updateRebuildOptions(run.id, {
        ignoreRateLimitGuardrails: !run.ignoreRateLimitGuardrails,
      });
      setState(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update guardrail setting.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleChangeMidRunPreset = async (preset: RebuildPacingPreset) => {
    if (!run) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const next = await desktopBridge.updateRebuildOptions(run.id, { pacingPreset: preset });
      setState(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update pacing preset.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRetryItem = async (itemId: string) => {
    if (!run) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const next = await desktopBridge.retryRebuildItem(run.id, itemId);
      setState(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to retry queue item.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleSkipItem = async (itemId: string) => {
    if (!run) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const next = await desktopBridge.skipRebuildItem(run.id, itemId);
      setState(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to skip queue item.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleRetryAllFailed = async () => {
    if (!run) return;
    setActionBusy(true);
    setErrorMsg(null);
    try {
      const next = await desktopBridge.retryFailedRebuildItems(run.id);
      setState(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to retry failed items.');
    } finally {
      setActionBusy(false);
    }
  };

  const filteredItems = useMemo(() => {
    const list = state?.items ?? [];
    if (statusFilter === 'all') return list;
    return list.filter((i) => i.status === statusFilter);
  }, [state?.items, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / ITEMS_PER_PAGE));
  const clampedPage = Math.min(page, totalPages);
  const pageItems = filteredItems.slice(
    (clampedPage - 1) * ITEMS_PER_PAGE,
    clampedPage * ITEMS_PER_PAGE
  );

  const sourceAccountOptions = useMemo<SelectOption<string>[]>(
    () => [
      { value: '', label: 'All source accounts' },
      ...(preview?.availableSourceAccounts ?? []).map((acc) => ({
        value: acc,
        label: `@${acc}`,
      })),
    ],
    [preview?.availableSourceAccounts]
  );

  const remainingRunCount = state
    ? state.counts.pendingCount + state.counts.attemptingCount
    : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-800 pb-4">
        <div>
          <h2 className="font-editorial text-2xl font-normal tracking-[-0.02em] text-white">
            Account Rebuild
          </h2>
          <p className="mt-1 text-xs text-neutral-400">
            Restore saved activity on one platform at a time. Memor Sight uses your signed-in browser and checks each action before moving on.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void loadState();
            void loadPreview();
          }}
          className="h-8 px-3 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.6} />
          <span>Refresh</span>
        </button>
      </div>

      {errorMsg && (
        <div className="border border-red-900 bg-black px-4 py-3 text-xs text-red-300 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="font-mono text-[10px] uppercase text-neutral-400 hover:text-white cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {run && state && (
        <section className="border border-neutral-800 bg-black">
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-b border-neutral-800 bg-neutral-950">
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
              <span className="text-white font-medium">
                {formatRunStatusLabel(run.status)}
              </span>
              <span className="text-neutral-600">·</span>
              <span className="text-neutral-300">@{run.destinationHandle}</span>
              <span className="text-neutral-600">·</span>
              <span className="text-neutral-400">
                {REBUILD_PACING_CONFIG[run.pacingPreset].label}
              </span>
              {run.nextAllowedAt && run.status === 'cooling_down' && (
                <>
                  <span className="text-neutral-600">·</span>
                  <span className="text-neutral-400 tabular-nums">
                    Next action: {formatTimestamp(run.nextAllowedAt)}
                  </span>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {runActive && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handlePause}
                  className="h-7 px-2.5 border border-neutral-700 bg-black text-[11px] text-neutral-200 hover:border-white hover:text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Pause className="w-3 h-3" strokeWidth={1.6} />
                  <span>Pause</span>
                </button>
              )}
              {run.status === 'paused' && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleResume}
                  className="h-7 px-3 border border-white bg-white text-[11px] text-black font-medium hover:bg-neutral-200 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Play className="w-3 h-3" strokeWidth={1.6} />
                  <span>Resume</span>
                </button>
              )}
              {(runActive || run.status === 'paused') && (
                <button
                  type="button"
                  disabled={actionBusy}
                  onClick={handleCancel}
                  className="h-7 px-2.5 border border-neutral-800 bg-black text-[11px] text-neutral-400 hover:border-red-700 hover:text-red-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <XCircle className="w-3 h-3" strokeWidth={1.6} />
                  <span>Cancel</span>
                </button>
              )}
            </div>
          </div>

          {(run.pauseDetail || run.pauseReason) && (
            <div className="px-4 py-2.5 border-b border-neutral-800 bg-neutral-950 flex items-start gap-2.5 text-xs text-neutral-200">
              <ShieldAlert className="w-4 h-4 shrink-0 text-white mt-0.5" strokeWidth={1.6} />
              <div className="min-w-0">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400 mr-2">
                  {run.pauseReason || 'notice'}
                </span>
                <span>{run.pauseDetail}</span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 border-b border-neutral-800">
            <div className="p-4 md:border-r border-neutral-800 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                  Live Guardrail Override
                </span>
                <button
                  type="button"
                  disabled={actionBusy || run.status === 'completed' || run.status === 'cancelled'}
                  onClick={handleToggleMidRunGuardrails}
                  className={`h-7 px-3 border font-mono text-[10.5px] uppercase tracking-[0.06em] cursor-pointer disabled:opacity-50 ${
                    run.ignoreRateLimitGuardrails
                      ? 'border-white bg-white text-black font-medium'
                      : 'border-neutral-700 bg-black text-neutral-200 hover:border-white'
                  }`}
                >
                  {run.ignoreRateLimitGuardrails ? 'Guardrails Ignored: ON' : 'Guardrails Enforced'}
                </button>
              </div>
              <p className="text-[11px] text-neutral-400 leading-relaxed">
                Applies immediately mid-rebuild. Turning ON cancels local cooldown waits right away; turning OFF re-engages rolling 15m/1h/24h caps. Platform warnings, verification prompts, account mismatches, and closed tabs always pause.
              </p>
              <div className="pt-1 flex items-center gap-2">
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">
                  Preset
                </span>
                <SharpSelect
                  size="sm"
                  ariaLabel="Mid-run pacing preset"
                  value={run.pacingPreset}
                  options={PACING_OPTIONS}
                  disabled={actionBusy || run.status === 'completed' || run.status === 'cancelled'}
                  onChange={(preset) => void handleChangeMidRunPreset(preset)}
                  className="min-w-[200px]"
                />
              </div>
            </div>

            <div className="p-4 space-y-1.5">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                Estimated Remaining Time
              </div>
              <div className="font-mono text-2xl text-white tabular-nums">
                {remainingRunCount === 0 ? 'Done' : formatEtaDuration(state.eta.totalMs)}
              </div>
              <div className="font-mono text-[11px] text-neutral-400 tabular-nums">
                Active: {formatEtaDuration(state.eta.activeMs)} · Cooldown: {formatEtaDuration(state.eta.cooldownMs)}
              </div>
              <div className="font-mono text-[10.5px] text-neutral-500 tabular-nums">
                Finish: {remainingRunCount === 0 ? 'Complete' : formatTimestamp(state.eta.finishAtIso)} · Avg {((state.eta.avgFollowMs || 0) / 1000).toFixed(1)}s follow / {((state.eta.avgPostMs || 0) / 1000).toFixed(1)}s post
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 border-b border-neutral-800 divide-y sm:divide-y-0">
            <div className="p-3 border-r border-neutral-800">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">Total</div>
              <div className="mt-1 font-mono text-lg text-white tabular-nums">{state.counts.totalCount}</div>
            </div>
            <div className="p-3 lg:border-r border-neutral-800">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">Completed</div>
              <div className="mt-1 font-mono text-lg text-white tabular-nums">{state.counts.completedCount}</div>
            </div>
            <div className="p-3 border-r border-neutral-800">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">Already Applied</div>
              <div className="mt-1 font-mono text-lg text-neutral-300 tabular-nums">{state.counts.alreadyAppliedCount}</div>
            </div>
            <div className="p-3 lg:border-r border-neutral-800">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">Unavailable</div>
              <div className="mt-1 font-mono text-lg text-neutral-400 tabular-nums">{state.counts.unavailableCount}</div>
            </div>
            <div className="p-3 border-r border-neutral-800">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">Failed</div>
              <div className="mt-1 font-mono text-lg text-red-400 tabular-nums">{state.counts.failedCount}</div>
            </div>
            <div className="p-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">Remaining</div>
              <div className="mt-1 font-mono text-lg text-white tabular-nums">{remainingRunCount}</div>
            </div>
          </div>

          <div className="p-4 border-b border-neutral-800 grid grid-cols-1 md:grid-cols-3 gap-4">
            {(['follow', 'bookmark', 'like'] as RebuildActionType[]).map((type) => {
              const b = state.budget[type];
              return (
                <div key={type} className="space-y-2 border border-neutral-900 p-3 bg-neutral-950">
                  <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-300">
                    {ACTION_LABELS[type]} Rolling Caps
                  </div>
                  {(['m15', 'h1', 'h24'] as const).map((win) => {
                    const label = win === 'm15' ? '15m' : win === 'h1' ? '1h' : '24h';
                    const entry = b[win];
                    return (
                      <div key={win} className="space-y-1">
                        <div className="flex items-center justify-between font-mono text-[10px] text-neutral-400 tabular-nums">
                          <span>{label}</span>
                          <span>
                            {entry.used} / {entry.cap}
                          </span>
                        </div>
                        <progress
                          value={Math.min(entry.used, entry.cap)}
                          max={Math.max(1, entry.cap)}
                          className="w-full h-1.5 bg-neutral-900 accent-white"
                        />
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>

          <div className="px-4 py-2.5 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-2 bg-neutral-950">
            <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
              Queue Items ({filteredItems.length})
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {state.counts.failedCount > 0 && (
                <button
                  type="button"
                  disabled={actionBusy || run.status === 'cancelled'}
                  onClick={() => void handleRetryAllFailed()}
                  className="h-7 px-2.5 border border-white bg-white font-mono text-[10.5px] font-medium text-black hover:bg-neutral-200 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  Retry Failed ({state.counts.failedCount})
                </button>
              )}
              <SharpSelect
                size="sm"
                ariaLabel="Filter queue items by status"
                value={statusFilter}
                options={STATUS_FILTER_OPTIONS}
                onChange={(nextStatus) => {
                  setStatusFilter(nextStatus);
                  setPage(1);
                }}
                className="min-w-[140px]"
              />
              <span className="font-mono text-[10.5px] text-neutral-500 tabular-nums">
                Page {clampedPage}/{totalPages}
              </span>
              <button
                type="button"
                disabled={clampedPage <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="h-7 px-2 border border-neutral-800 bg-black font-mono text-[10px] text-neutral-300 hover:border-neutral-500 disabled:opacity-40 cursor-pointer"
              >
                Prev
              </button>
              <button
                type="button"
                disabled={clampedPage >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                className="h-7 px-2 border border-neutral-800 bg-black font-mono text-[10px] text-neutral-300 hover:border-neutral-500 disabled:opacity-40 cursor-pointer"
              >
                Next
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse font-mono text-[11px]">
              <thead>
                <tr className="border-b border-neutral-800 text-[10px] uppercase tracking-[0.06em] text-neutral-500">
                  <th className="py-2 px-3">#</th>
                  <th className="py-2 px-3">Action</th>
                  <th className="py-2 px-3">Target</th>
                  <th className="py-2 px-3">Source</th>
                  <th className="py-2 px-3">Status</th>
                  <th className="py-2 px-3">Tries</th>
                  <th className="py-2 px-3">Note</th>
                  <th className="py-2 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-900">
                {pageItems.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-6 px-3 text-center text-neutral-500">
                      No queue items match this filter.
                    </td>
                  </tr>
                ) : (
                  pageItems.map((item) => {
                    const canRetry =
                      item.status === 'failed' ||
                      item.status === 'unavailable' ||
                      item.status === 'skipped';
                    const canSkip =
                      item.status === 'pending' ||
                      item.status === 'attempting' ||
                      item.status === 'failed';
                    return (
                      <tr key={item.id} className="hover:bg-neutral-950">
                        <td className="py-2 px-3 text-neutral-500 tabular-nums">{item.seqOrder}</td>
                        <td className="py-2 px-3 uppercase text-neutral-200">{item.actionType}</td>
                        <td className="py-2 px-3 max-w-[300px]">
                          <button
                            type="button"
                            onClick={() => void openExternalUrl(item.targetUrl)}
                            className="inline-flex items-center gap-1 text-neutral-200 hover:text-white truncate max-w-full cursor-pointer"
                          >
                            <span className="truncate">
                              {item.actionType === 'follow'
                                ? `@${item.targetHandle || 'unknown'}`
                                : item.postId
                                  ? `${item.targetHandle ? `@${item.targetHandle} · ` : ''}${item.postId}`
                                  : item.targetUrl}
                            </span>
                            <ArrowUpRight className="w-3 h-3 shrink-0" strokeWidth={1.6} />
                          </button>
                        </td>
                        <td className="py-2 px-3 text-neutral-400">
                          {item.sourceOrigin === 'archive_import' ? 'archive' : 'live'}
                        </td>
                        <td className={`py-2 px-3 ${itemStatusClass(item.status)}`}>
                          {formatItemStatusLabel(item.status)}
                        </td>
                        <td className="py-2 px-3 text-neutral-400 tabular-nums">{item.attemptCount}</td>
                        <td className="py-2 px-3 text-neutral-500 max-w-[260px] truncate">
                          {item.lastError || (item.verifiedAt ? formatTimestamp(item.verifiedAt) : '—')}
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            {canRetry && (
                              <button
                                type="button"
                                disabled={actionBusy || run.status === 'cancelled'}
                                onClick={() => void handleRetryItem(item.id)}
                                className="h-6 px-2 border border-neutral-700 bg-black font-mono text-[10px] uppercase text-neutral-200 hover:border-white hover:text-white disabled:opacity-40 cursor-pointer"
                              >
                                Retry
                              </button>
                            )}
                            {canSkip && (
                              <button
                                type="button"
                                disabled={actionBusy || run.status === 'cancelled'}
                                onClick={() => void handleSkipItem(item.id)}
                                className="h-6 px-2 border border-neutral-800 bg-black font-mono text-[10px] uppercase text-neutral-400 hover:border-neutral-500 hover:text-white disabled:opacity-40 cursor-pointer"
                              >
                                Skip
                              </button>
                            )}
                            {!canRetry && !canSkip && <span className="text-neutral-700">—</span>}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="border border-neutral-800 bg-black">
        <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-950 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-neutral-200">
            Configure Queue Preview & Start New Rebuild
          </h3>
          <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">
            Latest-State Deduplicated
          </span>
        </div>

        <div className="p-4 space-y-5">
          <div className="flex flex-wrap items-center gap-3">
            <SharpSelect
              ariaLabel="Restoration platform"
              value={platform}
              options={['x', 'bsky', 'youtube', 'facebook', 'discord', 'instagram'].map((id) => ({ value: id, label: getPlatformLabel(id) }))}
              onChange={(id) => {
                setScope((current) => ({ ...current, platform: id, sourceAccount: '' }));
                setConfirmedChecked(false);
                setConfirmHandleInput('');
              }}
            />
            <SharpCheckbox
              checked={Boolean(scope.foreground)}
              label="Show browser tab"
              onChange={(foreground) => setScope((current) => ({ ...current, foreground }))}
            />
          </div>
          <p className="text-xs text-neutral-400">
            Rebuild can apply actions on X, Bluesky, YouTube, Facebook, Discord, and Instagram.
            GitHub, Reddit, Pinterest, IMDb, and Spotify currently support capture.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                Action Types
              </div>
              <div className="flex flex-col items-start gap-2 text-xs text-neutral-200">
                <SharpCheckbox
                  checked={scope.includeFollows}
                  label={platform === 'discord' ? 'Friends' : 'Follows (1st)'}
                  onChange={(checked) => setScope((s) => ({ ...s, includeFollows: checked }))}
                />
                <SharpCheckbox
                  checked={scope.includeBookmarks}
                  label="Bookmarks (2nd)"
                  disabled={platform === 'discord' || platform === 'instagram'}
                  onChange={(checked) => setScope((s) => ({ ...s, includeBookmarks: checked }))}
                />
                <SharpCheckbox
                  checked={scope.includeLikes}
                  label="Likes (3rd)"
                  disabled={platform === 'discord'}
                  onChange={(checked) => setScope((s) => ({ ...s, includeLikes: checked }))}
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                Sources
              </div>
              <div className="flex flex-col items-start gap-2 text-xs text-neutral-200">
                <SharpCheckbox
                  checked={scope.includeLiveExtension}
                  label="Live Extension"
                  onChange={(checked) =>
                    setScope((s) => ({ ...s, includeLiveExtension: checked }))
                  }
                />
                <SharpCheckbox
                  checked={scope.includeArchiveImport}
                  label="Archive Import"
                  onChange={(checked) =>
                    setScope((s) => ({ ...s, includeArchiveImport: checked }))
                  }
                />
                <SharpSelect
                  size="sm"
                  ariaLabel="Filter by source account"
                  value={scope.sourceAccount}
                  options={sourceAccountOptions}
                  onChange={(sourceAccount) => setScope((s) => ({ ...s, sourceAccount }))}
                  className="mt-1 min-w-[180px]"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                Pacing & Guardrails
              </div>
              <SharpSelect
                size="md"
                ariaLabel="Pacing preset"
                value={pacingPreset}
                options={PACING_OPTIONS}
                onChange={(preset) => setPacingPreset(preset)}
                className="w-full"
              />
              <div className="pt-1 flex items-start gap-2 text-xs text-neutral-200">
                <SharpCheckbox
                  checked={ignoreGuardrails}
                  onChange={setIgnoreGuardrails}
                  ariaLabel="Ignore local rate-limit guardrails"
                  className="mt-0.5 shrink-0"
                />
                <button
                  type="button"
                  onClick={() => setIgnoreGuardrails((v) => !v)}
                  className="text-left cursor-pointer leading-snug"
                >
                  Ignore local rate-limit guardrails{' '}
                  <span className="text-neutral-500">
                    (faster; platform safety notices still pause)
                  </span>
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 border border-neutral-800 divide-y lg:divide-y-0">
            <div className="p-3 border-r border-neutral-800">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">
                Queue Targets
              </div>
              <div className="mt-1 font-mono text-xl text-white tabular-nums">
                {previewLoading ? '…' : (preview?.counts.totalCount ?? 0).toLocaleString()}
              </div>
            </div>
            <div className="p-3 lg:border-r border-neutral-800">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">
                Breakdown (F / B / L)
              </div>
              <div className="mt-1 font-mono text-sm text-white tabular-nums">
                {preview?.counts.followCount ?? 0} / {preview?.counts.bookmarkCount ?? 0} /{' '}
                {preview?.counts.likeCount ?? 0}
              </div>
            </div>
            <div className="p-3 border-r border-neutral-800">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">
                Cancelled / Deduped
              </div>
              <div className="mt-1 font-mono text-sm text-neutral-300 tabular-nums">
                {preview?.cancelledByUndoCount ?? 0} / {preview?.deduplicatedCount ?? 0}
              </div>
            </div>
            <div className="p-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-500">
                Estimated Time
              </div>
              <div className="mt-1 font-mono text-sm text-white tabular-nums">
                {preview ? formatEtaDuration(preview.eta.totalMs) : '—'}
              </div>
              {preview && (
                <div className="font-mono text-[10px] text-neutral-500 tabular-nums">
                  {formatEtaDuration(preview.eta.activeMs)} active ·{' '}
                  {formatEtaDuration(preview.eta.cooldownMs)} cooldown
                </div>
              )}
            </div>
          </div>

          <div className="border border-neutral-800 bg-neutral-950 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-neutral-300" strokeWidth={1.6} />
                <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-300">
                  Destination Account Confirmation
                </span>
              </div>
              <button
                type="button"
                disabled={actionBusy}
                onClick={handleCheckAccount}
                className="h-8 px-3 border border-neutral-700 bg-black text-xs text-neutral-200 hover:border-white hover:text-white cursor-pointer disabled:opacity-50"
              >
                {state?.accountCheckRequested ? 'Waiting for Memor Sight…' : 'Check Signed-In Account'}
              </button>
            </div>

            <div className="font-mono text-[11px] text-neutral-300 space-y-1">
              <div>
                Detected:{' '}
                <span className="text-white">
                  {detectedHandle ? `@${detectedHandle}` : 'Not verified yet'}
                </span>
                {state?.account.extensionVersion && (
                  <span className="text-neutral-500"> · Memor Sight v{state.account.extensionVersion}</span>
                )}
                {state?.account.checkedAt && (
                  <span className="text-neutral-500">
                    {' '}
                    · {formatTimestamp(state.account.checkedAt)}
                  </span>
                )}
              </div>
              {state?.account.error && (
                <div className="flex items-center gap-1.5 text-neutral-400">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                  <span>{state.account.error}</span>
                </div>
              )}
              {extensionOutdated && (
                <div className="flex items-center gap-1.5 text-red-400">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                  <span>
                    Reload Memor Sight v{REQUIRED_EXTENSION_VERSION}+ in your browser extensions page before starting Account Rebuild.
                  </span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <input
                type="text"
                aria-label="Confirm destination account handle"
                placeholder="@handle"
                value={confirmHandleInput}
                onChange={(e) => setConfirmHandleInput(e.target.value)}
                className="h-8 px-2.5 w-48 border border-neutral-800 bg-black font-mono text-xs text-white placeholder:text-neutral-600"
              />
              <SharpCheckbox
                checked={confirmedChecked}
                onChange={setConfirmedChecked}
                label={`I confirm I want to restore into ${normalizedConfirm ? `@${normalizedConfirm}` : 'this account'}`}
                className="text-xs text-neutral-200"
              />
              <button
                type="button"
                disabled={!canStart}
                onClick={handleStart}
                className="ml-auto h-8 px-4 border border-white bg-white text-black text-xs font-medium hover:bg-neutral-200 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
              >
                Start Rebuild
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
