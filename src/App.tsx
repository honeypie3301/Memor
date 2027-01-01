import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Download,
  LayoutDashboard,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  RotateCcw,
  Settings,
  Upload,
} from 'lucide-react';
import { ActivityView } from './components/ActivityView';
import { ContextMenu, ContextMenuItem, ContextMenuState } from './components/ContextMenu';
import { DashboardView, WorkspaceSection } from './components/DashboardView';
import { DesktopRebuildReminder } from './components/DesktopRebuildReminder';
import { ExtensionView } from './components/ExtensionView';
import { ImportView } from './components/ImportView';
import { LandingPage } from './components/LandingPage';
import { RebuildView } from './components/RebuildView';
import { SettingsView } from './components/SettingsView';
import {
  desktopBridge,
  isTauriRuntime,
  openExternalUrl,
  trimDesktopMemory,
} from './desktopBridge';
import type {
  ActivityEvent,
  ActivityFilter,
  ActivityPage,
  ActivityStats,
  ActivityViewOptions,
  BridgeConfig,
  BrowserInfo,
  DatabaseInfo,
  DeduplicateResult,
  DesktopPrefs,
  ExtensionDiagnostics,
  ImportProgress,
  ImportRun,
  MissingXCaptionSummary,
} from './types/activity';
import { downloadWindowsBuilder } from './windowsLauncher';

function areActivitiesEqual(a: ActivityEvent[], b: ActivityEvent[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.eventType !== y.eventType ||
      x.sourceOrigin !== y.sourceOrigin ||
      x.postText !== y.postText ||
      x.postAuthorHandle !== y.postAuthorHandle ||
      x.targetUsername !== y.targetUsername ||
      x.activityAt !== y.activityAt ||
      x.capturedAt !== y.capturedAt ||
      x.rawMeta !== y.rawMeta
    ) {
      return false;
    }
  }
  return true;
}

function areActivityPagesEqual(a: ActivityPage, b: ActivityPage): boolean {
  if (a === b) return true;
  return (
    a.totalCount === b.totalCount &&
    a.page === b.page &&
    a.pageSize === b.pageSize &&
    a.totalPages === b.totalPages &&
    areActivitiesEqual(a.items, b.items)
  );
}

const PREFS_KEY = 'xal_ui_prefs_v1';

const DEFAULT_FILTER: ActivityFilter = {
  search: '',
  platform: 'all',
  eventType: 'all',
  sourceOrigin: 'all',
  username: '',
  dateFrom: '',
  dateTo: '',
  sortOrder: 'newest',
  page: 1,
  pageSize: 25,
};

const DEFAULT_VIEW_OPTIONS: ActivityViewOptions = {
  layoutMode: 'list',
  density: 'compact',
  showMeta: true,
  truncateText: false,
};

const DEFAULT_DESKTOP_PREFS: DesktopPrefs = {
  minimizeToTray: true,
  launchOnStartup: false,
};

const EMPTY_STATS: ActivityStats = {
  totalLikes: 0,
  totalUnlikes: 0,
  totalDislikes: 0,
  totalUndislikes: 0,
  totalBookmarks: 0,
  totalUnbookmarks: 0,
  totalFollows: 0,
  totalUnfollows: 0,
  totalComments: 0,
  totalRecords: 0,
  archiveRecords: 0,
  liveRecords: 0,
  pendingSyncCount: 0,
  lastSyncAt: null,
  lastBrowser: null,
};

const EMPTY_PAGE: ActivityPage = {
  items: [],
  totalCount: 0,
  page: 1,
  pageSize: 25,
  totalPages: 1,
};

const EMPTY_BRIDGE: BridgeConfig = {
  port: 47832,
  secret: '',
  allowedExtensionIds: [],
  autoStartBridge: true,
  extensionDirPath: '',
};

const EMPTY_DIAGNOSTICS: ExtensionDiagnostics = {
  bridgePort: 47832,
  bridgeListening: false,
  lastSyncAt: null,
  lastBrowser: null,
  lastExtensionId: null,
  pendingQueueCount: 0,
  extensionDirPath: '',
  selectorHealth: 'unknown',
  signals: [],
  warnings: [],
};

const EMPTY_DB: DatabaseInfo = {
  dbPath: '',
  sizeBytes: 0,
  totalRows: 0,
  integrityOk: true,
  integrityMessage: '',
  journalMode: '',
  lastBackupAt: null,
};

const EMPTY_MISSING_X: MissingXCaptionSummary = {
  missingRows: 0,
  uniquePostsCount: 0,
  uniquePosts: [],
  backfillRequested: false,
};

interface SavedUiPrefs {
  section?: WorkspaceSection;
  sortOrder?: 'newest' | 'oldest';
  compactSidebar?: boolean;
  viewOptions?: Partial<ActivityViewOptions>;
}

function readInitialRoute(desktop: boolean): 'landing' | 'app' {
  if (desktop) return 'app';
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') return 'app';
    if (window.location.hash.startsWith('#/app')) return 'app';
  }
  return 'landing';
}

function readSavedPrefs(): SavedUiPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as SavedUiPrefs;
  } catch {
    return {};
  }
}

function savePrefs(
  section: WorkspaceSection,
  sortOrder: 'newest' | 'oldest',
  compactSidebar: boolean,
  viewOptions: ActivityViewOptions
) {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({ section, sortOrder, compactSidebar, viewOptions })
    );
  } catch {
    // Ignore storage failures
  }
}

const NAV_ITEMS: Array<{ id: WorkspaceSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'import', label: 'Import', icon: Upload },
  { id: 'rebuild', label: 'Account Rebuild', icon: RotateCcw },
  { id: 'extension', label: 'Extension', icon: Puzzle },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const isDesktop = isTauriRuntime();
  const saved = readSavedPrefs();

  const [route, setRoute] = useState<'landing' | 'app'>(() => readInitialRoute(isDesktop));
  const [section, setSection] = useState<WorkspaceSection>(saved.section ?? 'dashboard');
  const [compactSidebar, setCompactSidebar] = useState<boolean>(saved.compactSidebar ?? false);
  const [viewOptions, setViewOptions] = useState<ActivityViewOptions>({
    ...DEFAULT_VIEW_OPTIONS,
    ...saved.viewOptions,
  });
  const [filter, setFilter] = useState<ActivityFilter>({
    ...DEFAULT_FILTER,
    sortOrder: saved.sortOrder ?? 'newest',
  });

  const [stats, setStats] = useState<ActivityStats>(EMPTY_STATS);
  const [recentActivities, setRecentActivities] = useState<ActivityEvent[]>([]);
  const [activityPage, setActivityPage] = useState<ActivityPage>(EMPTY_PAGE);
  const [lastLocalDeletion, setLastLocalDeletion] = useState<ActivityEvent[]>([]);
  const [localDeleteStatus, setLocalDeleteStatus] = useState('');
  const [localDeleteBusy, setLocalDeleteBusy] = useState(false);
  const localDeleteLock = useRef(false);
  const [activityLoading, setActivityLoading] = useState(false);
  const [importRuns, setImportRuns] = useState<ImportRun[]>([]);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [browsers, setBrowsers] = useState<BrowserInfo[]>([]);
  const [bridgeConfig, setBridgeConfig] = useState<BridgeConfig>(EMPTY_BRIDGE);
  const [desktopPrefs, setDesktopPrefs] = useState<DesktopPrefs>(DEFAULT_DESKTOP_PREFS);
  const [diagnostics, setDiagnostics] = useState<ExtensionDiagnostics>(EMPTY_DIAGNOSTICS);
  const [dbInfo, setDbInfo] = useState<DatabaseInfo>(EMPTY_DB);
  const [missingXSummary, setMissingXSummary] =
    useState<MissingXCaptionSummary>(EMPTY_MISSING_X);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const openContextMenu = useCallback((x: number, y: number, items: ContextMenuItem[]) => {
    setContextMenu({ x, y, items });
  }, []);

  useEffect(() => {
    if (isDesktop) {
      if (window.location.hash !== '#/app') {
        window.location.hash = '#/app';
      }
      return;
    }
    const onHashChange = () => {
      setRoute(window.location.hash.startsWith('#/app') ? 'app' : 'landing');
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [isDesktop]);

  useEffect(() => {
    const suppressNativeMenu = (e: MouseEvent) => {
      e.preventDefault();
    };
    const handleGlobalClick = (e: MouseEvent) => {
      if (!isDesktop) return;
      const anchor = (e.target as HTMLElement | null)?.closest('a[href]');
      if (!anchor) return;
      const href = anchor.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href)) {
        e.preventDefault();
        void openExternalUrl(href);
      }
    };
    const handleBlur = () => void trimDesktopMemory();
    const handleVisibility = () => {
      if (document.hidden) void trimDesktopMemory();
    };

    document.addEventListener('contextmenu', suppressNativeMenu);
    document.addEventListener('click', handleGlobalClick);
    window.addEventListener('blur', handleBlur);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      document.removeEventListener('contextmenu', suppressNativeMenu);
      document.removeEventListener('click', handleGlobalClick);
      window.removeEventListener('blur', handleBlur);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [isDesktop]);

  useEffect(() => {
    savePrefs(section, filter.sortOrder, compactSidebar, viewOptions);
  }, [section, filter.sortOrder, compactSidebar, viewOptions]);

  const hasLoadedActivitiesRef = useRef(false);
  const activityRequestSeqRef = useRef(0);
  const refreshInFlightRef = useRef(false);
  const queuedRefreshRef = useRef(false);

  const refreshAll = useCallback(async () => {
    const [nextStats, recentPage, runs, detected, cfg, diag, db, dPrefs, missingX] =
      await Promise.all([
        desktopBridge.getStats(),
        desktopBridge.queryActivities({ ...DEFAULT_FILTER, pageSize: 8 }),
        desktopBridge.getImportRuns(),
        desktopBridge.detectBrowsers(),
        desktopBridge.getBridgeConfig(),
        desktopBridge.getExtensionDiagnostics(),
        desktopBridge.getDatabaseInfo(),
        desktopBridge.getDesktopPrefs(),
        desktopBridge.getMissingXCaptionSummary(),
      ]);
    setStats(nextStats);
    setRecentActivities((prev) =>
      areActivitiesEqual(prev, recentPage.items) ? prev : recentPage.items
    );
    setImportRuns(runs);
    setBrowsers(detected);
    setBridgeConfig(cfg);
    setDiagnostics(diag);
    setDbInfo(db);
    setDesktopPrefs(dPrefs);
    setMissingXSummary(missingX);
  }, []);

  const refreshActivities = useCallback(async (activeFilter: ActivityFilter) => {
    const seq = ++activityRequestSeqRef.current;
    const isInitialLoad = !hasLoadedActivitiesRef.current;
    if (isInitialLoad) {
      setActivityLoading(true);
    }
    try {
      const page = await desktopBridge.queryActivities(activeFilter);
      if (seq !== activityRequestSeqRef.current) return;
      hasLoadedActivitiesRef.current = true;
      setActivityPage((prev) => (areActivityPagesEqual(prev, page) ? prev : page));
    } finally {
      if (isInitialLoad && seq === activityRequestSeqRef.current) {
        setActivityLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (route !== 'app') return;
    void refreshAll();
  }, [route, refreshAll]);

  useEffect(() => {
    if (route !== 'app') return;
    void refreshActivities(filter);
  }, [route, filter, refreshActivities]);

  const filterRef = useRef<ActivityFilter>(filter);
  useEffect(() => {
    filterRef.current = filter;
  }, [filter]);

  useEffect(() => {
    if (!isDesktop) return;
    let unlistenProgress = () => {};
    let unlistenUpdated = () => {};
    const runCoalescedUpdate = async () => {
      if (refreshInFlightRef.current) {
        queuedRefreshRef.current = true;
        return;
      }
      refreshInFlightRef.current = true;
      try {
        do {
          queuedRefreshRef.current = false;
          await Promise.all([refreshAll(), refreshActivities(filterRef.current)]);
        } while (queuedRefreshRef.current);
      } finally {
        refreshInFlightRef.current = false;
      }
    };
    void desktopBridge
      .onImportProgress((p) => {
        setImportProgress(p);
      })
      .then((fn) => {
        unlistenProgress = fn;
      });
    void desktopBridge
      .onActivitiesUpdated(() => {
        setImportProgress(null);
        void runCoalescedUpdate();
      })
      .then((fn) => {
        unlistenUpdated = fn;
      });
    return () => {
      unlistenProgress();
      unlistenUpdated();
    };
  }, [isDesktop, refreshAll, refreshActivities]);

  const navigateToApp = () => {
    window.location.hash = '#/app';
    setRoute('app');
  };

  const navigateToLanding = () => {
    if (isDesktop) {
      setSection('dashboard');
      return;
    }
    window.location.hash = '#/';
    setRoute('landing');
  };

  const runLocalChange = async (change: () => Promise<void>) => {
    if (localDeleteLock.current) return;
    localDeleteLock.current = true;
    setLocalDeleteBusy(true);
    try {
      await change();
      await Promise.all([refreshAll(), refreshActivities(filter)]);
    } catch (error) {
      setLocalDeleteStatus(error instanceof Error ? error.message : String(error));
    } finally {
      localDeleteLock.current = false;
      setLocalDeleteBusy(false);
    }
  };

  const handleDeleteIds = (ids: string[]) => runLocalChange(async () => {
    const removed = await desktopBridge.deleteActivities(ids);
    if (removed.length === 0) return;
    setLastLocalDeletion(removed);
    setLocalDeleteStatus(`Deleted ${removed.length} locally`);
  });

  const handleUndoDelete = () => runLocalChange(async () => {
    const restored = await desktopBridge.undoActivityDeletion(lastLocalDeletion);
    setLastLocalDeletion([]);
    const alreadyPresent = lastLocalDeletion.length - restored;
    setLocalDeleteStatus(`Restored ${restored}${alreadyPresent > 0 ? `, ${alreadyPresent} already present` : ''}`);
  });

  const handleDeduplicateActivities = async (): Promise<DeduplicateResult> => {
    const res = await desktopBridge.deduplicateActivities();
    await Promise.all([refreshAll(), refreshActivities(filter)]);
    return res;
  };

  const handleExportFiltered = async (format: 'json' | 'csv') => {
    await desktopBridge.exportActivities(format, filter);
  };

  const handleExportAll = async (format: 'json' | 'csv') => {
    await desktopBridge.exportActivities(format);
  };

  const handleUpdateBridgeConfig = async (partial: Partial<BridgeConfig>) => {
    try {
      const updated = await desktopBridge.updateBridgeConfig(partial);
      setBridgeConfig(updated);
      const diag = await desktopBridge.getExtensionDiagnostics();
      setDiagnostics(diag);
    } catch (err) {
      const diag = await desktopBridge.getExtensionDiagnostics().catch(() => null);
      if (diag) setDiagnostics(diag);
      throw err;
    }
  };

  const handleUpdateDesktopPrefs = async (partial: Partial<DesktopPrefs>) => {
    const updated = await desktopBridge.updateDesktopPrefs(partial);
    setDesktopPrefs(updated);
  };

  const handleRotateSecret = async () => {
    const updated = await desktopBridge.rotateBridgeSecret();
    setBridgeConfig(updated);
  };

  if (route === 'landing' && !isDesktop) {
    return (
      <>
        <LandingPage onOpenApp={navigateToApp} onOpenContextMenu={openContextMenu} />
        <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
      </>
    );
  }

  const statusLeftText = isDesktop
    ? diagnostics.bridgeListening
      ? `Memor Sight bridge listening on 127.0.0.1:${diagnostics.bridgePort} · SQLite WAL`
      : `Memor Sight bridge offline (port ${diagnostics.bridgePort}) · SQLite WAL`
    : 'Web preview mode · IndexedDB local storage · Run Windows Memor.exe for live SQLite & Memor Sight bridge';

  const activeNavLabel = NAV_ITEMS.find((item) => item.id === section)?.label ?? 'Dashboard';

  return (
    <div className="min-h-dvh md:h-dvh w-full bg-black text-white p-0 md:p-2 flex flex-col overflow-x-hidden">
      <div className="relative flex-1 min-h-0 flex flex-col border border-neutral-800 bg-black overflow-hidden">
        <header className="border-b border-neutral-800 px-3 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2 bg-black shrink-0">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={navigateToLanding}
              className="font-editorial font-normal text-2xl leading-none text-white hover:text-neutral-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Memor
            </button>
            <div className="hidden sm:flex items-center gap-3 border-l border-neutral-800 pl-3 min-w-0">
              <button
                type="button"
                onClick={() => setSection('extension')}
                className="text-[11px] text-neutral-400 hover:text-white transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1 cursor-pointer"
              >
                <Puzzle className="w-3 h-3" strokeWidth={1.6} />
                <span>
                  {isDesktop && diagnostics.bridgeListening
                    ? `127.0.0.1:${diagnostics.bridgePort}`
                    : 'Bridge Offline'}
                </span>
              </button>
              <span className="font-mono text-[11px] text-neutral-500 tabular-nums whitespace-nowrap">
                {stats.totalRecords.toLocaleString()} records · {stats.pendingSyncCount} pending
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setSection('import')}
              className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" strokeWidth={1.6} />
              <span>Import .zip</span>
            </button>
            {!isDesktop && (
              <button
                type="button"
                onClick={downloadWindowsBuilder}
                className="h-8 px-2.5 border border-neutral-700 bg-black text-xs text-white hover:bg-white hover:text-black transition-colors inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" strokeWidth={1.6} />
                <span>Desktop App</span>
              </button>
            )}
          </div>
        </header>

        <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
          <nav
            aria-label="Workspace navigation"
            className={`${
              compactSidebar ? 'md:w-[52px]' : 'md:w-[240px]'
            } shrink-0 border-b md:border-b-0 md:border-r border-neutral-800 bg-black flex flex-col justify-between transition-[width] duration-150`}
          >
            <div className="grid grid-cols-3 sm:grid-cols-6 md:flex md:flex-col divide-y-0 md:divide-y md:divide-neutral-900">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                const countText =
                  item.id === 'activity'
                    ? stats.totalRecords.toLocaleString()
                    : item.id === 'import'
                      ? String(importRuns.length)
                      : item.id === 'extension'
                        ? String(stats.pendingSyncCount)
                        : null;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-label={item.label}
                    title={item.label}
                    onClick={() => setSection(item.id)}
                    className={`px-3 py-2.5 text-xs flex items-center ${
                      compactSidebar ? 'justify-center' : 'justify-center md:justify-between'
                    } gap-2 whitespace-nowrap shrink-0 border-r border-b md:border-r-0 md:border-b-0 border-neutral-900 text-left transition-colors cursor-pointer ${
                      active
                        ? 'bg-neutral-900 text-white font-medium'
                        : 'bg-black text-neutral-300 hover:bg-neutral-950 hover:text-white'
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                      {!compactSidebar && <span className="truncate">{item.label}</span>}
                    </span>
                    {!compactSidebar && countText !== null && (
                      <span className="hidden md:inline font-mono text-[10.5px] text-neutral-500 tabular-nums shrink-0">
                        {countText}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="hidden md:flex flex-col border-t border-neutral-800 bg-black">
              {!compactSidebar && (
                <div className="p-3 border-b border-neutral-900 font-mono text-[10.5px] text-neutral-500 space-y-1.5">
                  <div className="uppercase tracking-[0.08em] text-neutral-400">Local Vault</div>
                  <div className="flex items-center justify-between gap-2 tabular-nums">
                    <span>Stored</span>
                    <span className="text-neutral-200">{stats.totalRecords.toLocaleString()}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2 tabular-nums">
                    <span>Queue</span>
                    <span className="text-neutral-200">{stats.pendingSyncCount.toLocaleString()}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>Target</span>
                    <span className="text-neutral-300 truncate">
                      {stats.lastBrowser ?? 'Opera GX / Chromium'}
                    </span>
                  </div>
                </div>
              )}
              <button
                type="button"
                aria-label={compactSidebar ? 'Expand sidebar' : 'Collapse sidebar'}
                aria-pressed={compactSidebar}
                onClick={() => setCompactSidebar((prev) => !prev)}
                className={`h-8 px-3 flex items-center ${
                  compactSidebar ? 'justify-center' : 'justify-between'
                } text-[11px] font-mono text-neutral-400 hover:bg-neutral-950 hover:text-white cursor-pointer`}
              >
                {!compactSidebar && <span>Compact Rail</span>}
                {compactSidebar ? (
                  <PanelLeftOpen className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                ) : (
                  <PanelLeftClose className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                )}
              </button>
            </div>
          </nav>

          <main className="flex-1 min-w-0 min-h-0 flex flex-col bg-[#0a0a0a] overflow-hidden">
            <div className="border-b border-neutral-800 bg-black px-3 sm:px-5 py-2 flex items-center justify-between gap-4 shrink-0">
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10.5px] uppercase tracking-[0.08em] text-neutral-400">
                  {activeNavLabel}
                </span>
              </div>
              <span className="font-mono text-[10.5px] text-neutral-500 tabular-nums">
                {stats.liveRecords.toLocaleString()} live · {stats.archiveRecords.toLocaleString()} archive
              </span>
            </div>

            <div className="relative flex-1 min-h-0 overflow-hidden bg-[#0a0a0a]">
              <div className="pointer-events-none absolute inset-0 bg-quota-pattern opacity-45 transform-gpu" />
              <div className="relative z-10 h-full overflow-y-auto p-4 sm:p-6">
                <DesktopRebuildReminder
                  extensionVersion={missingXSummary.backfillStatus?.extensionVersion}
                  onRefresh={refreshAll}
                />
                {section === 'dashboard' && (
                  <DashboardView
                    stats={stats}
                    recentActivities={recentActivities}
                    onNavigate={setSection}
                  />
                )}
                {section === 'activity' && (
                  <ActivityView
                    pageData={activityPage}
                    filter={filter}
                    viewOptions={viewOptions}
                    loading={activityLoading}
                    onFilterChange={setFilter}
                    onViewOptionsChange={setViewOptions}
                    onDeleteIds={handleDeleteIds}
                    onUndoDelete={handleUndoDelete}
                    undoDeleteCount={lastLocalDeletion.length}
                    localDeleteBusy={localDeleteBusy}
                    localDeleteStatus={localDeleteStatus}
                    onDeduplicate={handleDeduplicateActivities}
                    onExport={handleExportFiltered}
                    onOpenContextMenu={openContextMenu}
                  />
                )}
                {section === 'import' && (
                  <ImportView
                    importRuns={importRuns}
                    progress={importProgress}
                    onImportComplete={async () => {
                      await Promise.all([refreshAll(), refreshActivities(filter)]);
                    }}
                  />
                )}
                {section === 'rebuild' && (
                  <RebuildView onRefreshParent={refreshAll} />
                )}
                {section === 'extension' && (
                  <ExtensionView
                    browsers={browsers}
                    bridgeConfig={bridgeConfig}
                    diagnostics={diagnostics}
                    missingXSummary={missingXSummary}
                    onMissingXSummaryChange={setMissingXSummary}
                    onRefresh={refreshAll}
                    onUpdateBridgeConfig={handleUpdateBridgeConfig}
                    onRotateSecret={handleRotateSecret}
                  />
                )}
                {section === 'settings' && (
                  <SettingsView
                    dbInfo={dbInfo}
                    bridgeConfig={bridgeConfig}
                    desktopPrefs={desktopPrefs}
                    onRefresh={async () => {
                      await Promise.all([refreshAll(), refreshActivities(filter)]);
                    }}
                    onDeduplicate={handleDeduplicateActivities}
                    onUpdateBridgeConfig={handleUpdateBridgeConfig}
                    onUpdateDesktopPrefs={handleUpdateDesktopPrefs}
                    onExportAll={handleExportAll}
                  />
                )}
              </div>
            </div>
          </main>
        </div>

        <footer className="h-7 px-3 sm:px-5 border-t border-neutral-800 bg-black flex items-center justify-between gap-4 shrink-0 font-mono text-[11px] text-neutral-500">
          <span className="truncate">{statusLeftText}</span>
          <span className="shrink-0 tabular-nums">
            {stats.pendingSyncCount} pending · {stats.totalRecords.toLocaleString()} total
          </span>
        </footer>
      </div>

      <ContextMenu menu={contextMenu} onClose={() => setContextMenu(null)} />
    </div>
  );
}
