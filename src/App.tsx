import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Download,
  LayoutDashboard,
  Puzzle,
  Settings,
  Upload,
} from 'lucide-react';
import { ActivityView } from './components/ActivityView';
import { ContextMenu, ContextMenuItem, ContextMenuState } from './components/ContextMenu';
import { DashboardView, WorkspaceSection } from './components/DashboardView';
import { ExtensionView } from './components/ExtensionView';
import { ImportView } from './components/ImportView';
import { LandingPage } from './components/LandingPage';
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
  BridgeConfig,
  BrowserInfo,
  DatabaseInfo,
  ExtensionDiagnostics,
  ImportProgress,
  ImportRun,
} from './types/activity';
import { downloadWindowsBuilder } from './windowsLauncher';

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

const EMPTY_STATS: ActivityStats = {
  totalLikes: 0,
  totalUnlikes: 0,
  totalBookmarks: 0,
  totalUnbookmarks: 0,
  totalFollows: 0,
  totalUnfollows: 0,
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

function readInitialRoute(desktop: boolean): 'landing' | 'app' {
  if (desktop) return 'app';
  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') return 'app';
    if (window.location.hash.startsWith('#/app')) return 'app';
  }
  return 'landing';
}

function readSavedPrefs(): { section?: WorkspaceSection; sortOrder?: 'newest' | 'oldest' } {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as { section?: WorkspaceSection; sortOrder?: 'newest' | 'oldest' };
  } catch {
    return {};
  }
}

function savePrefs(section: WorkspaceSection, sortOrder: 'newest' | 'oldest') {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ section, sortOrder }));
  } catch {
    // Ignore storage failures
  }
}

const NAV_ITEMS: Array<{ id: WorkspaceSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'import', label: 'Import', icon: Upload },
  { id: 'extension', label: 'Extension', icon: Puzzle },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export default function App() {
  const isDesktop = isTauriRuntime();
  const saved = readSavedPrefs();

  const [route, setRoute] = useState<'landing' | 'app'>(() => readInitialRoute(isDesktop));
  const [section, setSection] = useState<WorkspaceSection>(saved.section ?? 'dashboard');
  const [filter, setFilter] = useState<ActivityFilter>({
    ...DEFAULT_FILTER,
    sortOrder: saved.sortOrder ?? 'newest',
  });

  const [stats, setStats] = useState<ActivityStats>(EMPTY_STATS);
  const [recentActivities, setRecentActivities] = useState<ActivityEvent[]>([]);
  const [activityPage, setActivityPage] = useState<ActivityPage>(EMPTY_PAGE);
  const [activityLoading, setActivityLoading] = useState(false);
  const [importRuns, setImportRuns] = useState<ImportRun[]>([]);
  const [importProgress, setImportProgress] = useState<ImportProgress | null>(null);
  const [browsers, setBrowsers] = useState<BrowserInfo[]>([]);
  const [bridgeConfig, setBridgeConfig] = useState<BridgeConfig>(EMPTY_BRIDGE);
  const [diagnostics, setDiagnostics] = useState<ExtensionDiagnostics>(EMPTY_DIAGNOSTICS);
  const [dbInfo, setDbInfo] = useState<DatabaseInfo>(EMPTY_DB);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const openContextMenu = useCallback((x: number, y: number, items: ContextMenuItem[]) => {
    setContextMenu({ x, y, items });
  }, []);

  // Sync hash navigation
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

  // Global context menu suppression, external link interception, and Tauri memory trimming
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
    savePrefs(section, filter.sortOrder);
  }, [section, filter.sortOrder]);

  const refreshAll = useCallback(async () => {
    const [nextStats, recentPage, runs, detected, cfg, diag, db] = await Promise.all([
      desktopBridge.getStats(),
      desktopBridge.queryActivities({ ...DEFAULT_FILTER, pageSize: 8 }),
      desktopBridge.getImportRuns(),
      desktopBridge.detectBrowsers(),
      desktopBridge.getBridgeConfig(),
      desktopBridge.getExtensionDiagnostics(),
      desktopBridge.getDatabaseInfo(),
    ]);
    setStats(nextStats);
    setRecentActivities(recentPage.items);
    setImportRuns(runs);
    setBrowsers(detected);
    setBridgeConfig(cfg);
    setDiagnostics(diag);
    setDbInfo(db);
  }, []);

  const refreshActivities = useCallback(async (activeFilter: ActivityFilter) => {
    setActivityLoading(true);
    try {
      const page = await desktopBridge.queryActivities(activeFilter);
      setActivityPage(page);
    } finally {
      setActivityLoading(false);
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

  // Listen to Tauri push updates from Rust sync server / archive importer
  useEffect(() => {
    if (!isDesktop) return;
    let unlistenProgress = () => {};
    let unlistenUpdated = () => {};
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
        void refreshAll();
        void refreshActivities(filter);
      })
      .then((fn) => {
        unlistenUpdated = fn;
      });
    return () => {
      unlistenProgress();
      unlistenUpdated();
    };
  }, [isDesktop, filter, refreshAll, refreshActivities]);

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

  const handleDeleteIds = async (ids: string[]) => {
    await desktopBridge.deleteActivities(ids);
    await Promise.all([refreshAll(), refreshActivities(filter)]);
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

  return (
    <div className="h-dvh w-full bg-black text-white p-1.5 sm:p-2 flex flex-col overflow-hidden">
      <div className="flex-1 min-h-0 flex flex-col border border-neutral-800 bg-black overflow-hidden">
        <header className="h-12 px-3 sm:px-4 border-b border-neutral-800 bg-black flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={navigateToLanding}
              className="font-editorial text-xl sm:text-2xl font-normal leading-none text-white hover:text-neutral-300 whitespace-nowrap truncate cursor-pointer"
            >
              Memor
            </button>
            <div className="hidden md:flex items-center gap-3 pl-3 border-l border-neutral-800 font-mono text-[11px] text-neutral-500 tabular-nums whitespace-nowrap">
              <span>{stats.totalRecords.toLocaleString()} records</span>
              <span aria-hidden="true">·</span>
              <span>{stats.pendingSyncCount} pending</span>
              <span aria-hidden="true">·</span>
              <span>
                {isDesktop && diagnostics.bridgeListening
                  ? `127.0.0.1:${diagnostics.bridgePort}`
                  : 'Bridge offline'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSection('import')}
              className={`hidden sm:inline-flex items-center h-8 px-2.5 border text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                section === 'import'
                  ? 'border-white bg-white text-black font-medium'
                  : 'border-neutral-800 bg-black text-neutral-200 hover:border-neutral-500 hover:text-white'
              }`}
            >
              Import Archive
            </button>
            <button
              type="button"
              onClick={() => setSection('extension')}
              className={`hidden sm:inline-flex items-center h-8 px-2.5 border text-xs whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                section === 'extension'
                  ? 'border-white bg-white text-black font-medium'
                  : 'border-neutral-800 bg-black text-neutral-200 hover:border-neutral-500 hover:text-white'
              }`}
            >
              Extension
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
            className="md:w-56 shrink-0 border-b md:border-b-0 md:border-r border-neutral-800 bg-[#0a0a0a] flex flex-col justify-between"
          >
            <div className="grid grid-cols-3 sm:grid-cols-5 md:flex md:flex-col">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSection(item.id)}
                    className={`px-3 md:px-4 py-2.5 md:py-3 text-xs flex items-center justify-center md:justify-start gap-2 whitespace-nowrap shrink-0 border-r border-b md:border-r-0 border-neutral-900 text-left cursor-pointer ${
                      active
                        ? 'bg-neutral-900 text-white font-medium'
                        : 'bg-transparent text-neutral-400 hover:bg-neutral-950 hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" strokeWidth={1.6} />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="hidden md:block p-4 border-t border-neutral-800 font-mono text-[10.5px] text-neutral-500 space-y-1.5">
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
          </nav>

          <main className="relative flex-1 min-w-0 min-h-0 bg-black flex flex-col overflow-hidden">
            <div className="pointer-events-none absolute inset-0 bg-quota-pattern opacity-60" />
            <div className="relative z-10 flex-1 overflow-y-auto p-4 sm:p-6">
              <div className="w-full">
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
                    loading={activityLoading}
                    onFilterChange={setFilter}
                    onDeleteIds={handleDeleteIds}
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
                {section === 'extension' && (
                  <ExtensionView
                    browsers={browsers}
                    bridgeConfig={bridgeConfig}
                    diagnostics={diagnostics}
                    onRefresh={refreshAll}
                    onUpdateBridgeConfig={handleUpdateBridgeConfig}
                    onRotateSecret={handleRotateSecret}
                  />
                )}
                {section === 'settings' && (
                  <SettingsView
                    dbInfo={dbInfo}
                    bridgeConfig={bridgeConfig}
                    onRefresh={async () => {
                      await Promise.all([refreshAll(), refreshActivities(filter)]);
                    }}
                    onUpdateBridgeConfig={handleUpdateBridgeConfig}
                    onExportAll={handleExportAll}
                  />
                )}
              </div>
            </div>
          </main>
        </div>

        <footer className="h-7 px-3 border-t border-neutral-800 bg-black flex items-center justify-between gap-4 shrink-0 font-mono text-[11px] text-neutral-500">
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
