import type { DiscordManageJob } from './types/activity';
import {
  webApplyXCaptionUpdates,
  webBuildRebuildPreview,
  webCancelRebuild,
  webClearXCaptionBackfillRequest,
  webDeduplicateAllActivities,
  webDeleteActivities,
  webUndoActivityDeletion,
  webExportActivities,
  webGetBridgeConfig,
  webGetBrowsers,
  webGetDatabaseInfo,
  webGetDesktopPrefs,
  webGetExtensionDiagnostics,
  webGetImportRuns,
  webGetMissingXCaptionSummary,
  webGetRebuildState,
  webGetStats,
  webImportFiles,
  webImportSampleArchive,
  webMarkBackupNow,
  webPauseRebuild,
  webQueryActivities,
  webRequestXAccountCheck,
  webRequestXCaptionBackfill,
  webResetPreviewData,
  webRestoreFromJsonBackup,
  webResumeRebuild,
  webRetryFailedRebuildItems,
  webRetryRebuildItem,
  webSkipRebuildItem,
  webStartRebuild,
  webUpdateBridgeConfig,
  webUpdateDesktopPrefs,
  webUpdateRebuildOptions,
} from './lib/webDatabase';
import type {
  ActivityEvent,
  ActivityFilter,
  ActivityPage,
  ActivityStats,
  BridgeConfig,
  BrowserInfo,
  CaptionBackfillResult,
  DatabaseInfo,
  DeduplicateResult,
  DesktopPrefs,
  ExtensionDiagnostics,
  ImportProgress,
  ImportRun,
  MissingXCaptionSummary,
  RebuildPacingPreset,
  RebuildPreview,
  RebuildScope,
  RebuildState,
  XCaptionUpdate,
} from './types/activity';

interface TauriInternals {
  invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
}

interface GlobalTauri {
  core?: {
    invoke: <T = unknown>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event?: {
    listen: <T = unknown>(event: string, handler: (ev: { payload: T }) => void) => Promise<() => void>;
  };
}

export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as {
    __TAURI_INTERNALS__?: TauriInternals;
    __TAURI__?: GlobalTauri;
  };
  return Boolean(w.__TAURI_INTERNALS__?.invoke || w.__TAURI__?.core?.invoke);
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const w = window as unknown as {
    __TAURI_INTERNALS__?: TauriInternals;
    __TAURI__?: GlobalTauri;
  };
  if (w.__TAURI__?.core?.invoke) {
    return w.__TAURI__.core.invoke<T>(cmd, args);
  }
  if (w.__TAURI_INTERNALS__?.invoke) {
    return w.__TAURI_INTERNALS__.invoke<T>(cmd, args);
  }
  throw new Error(`Tauri runtime unavailable for command: ${cmd}`);
}

export async function listenDesktopEvent<T>(
  eventName: string,
  handler: (payload: T) => void
): Promise<() => void> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  const w = window as unknown as { __TAURI__?: GlobalTauri };
  if (w.__TAURI__?.event?.listen) {
    return w.__TAURI__.event.listen<T>(eventName, (ev) => handler(ev.payload));
  }
  return () => {};
}

export async function openExternalUrl(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  if (isTauriRuntime()) {
    await tauriInvoke('open_external_url', { url });
    return;
  }
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  a.click();
}

export async function trimDesktopMemory(): Promise<void> {
  if (!isTauriRuntime()) return;
  await tauriInvoke('trim_memory').catch(() => {});
}

export const desktopBridge = {
  isDesktop: isTauriRuntime,

  async getStats(): Promise<ActivityStats> {
    if (isTauriRuntime()) {
      return tauriInvoke<ActivityStats>('get_stats');
    }
    return webGetStats();
  },

  async queryActivities(filter: ActivityFilter): Promise<ActivityPage> {
    if (isTauriRuntime()) {
      return tauriInvoke<ActivityPage>('query_activities', { filter });
    }
    return webQueryActivities(filter);
  },

  async deleteActivities(ids: string[]): Promise<ActivityEvent[]> {
    if (isTauriRuntime()) {
      return tauriInvoke<ActivityEvent[]>('delete_activities', { ids });
    }
    return webDeleteActivities(ids);
  },

  async undoActivityDeletion(events: ActivityEvent[]): Promise<number> {
    return isTauriRuntime()
      ? tauriInvoke<number>('undo_activity_deletion', { events })
      : webUndoActivityDeletion(events);
  },

  async deduplicateActivities(): Promise<DeduplicateResult> {
    if (isTauriRuntime()) {
      return tauriInvoke<DeduplicateResult>('deduplicate_activities');
    }
    return webDeduplicateAllActivities();
  },

  async getMissingXCaptionSummary(): Promise<MissingXCaptionSummary> {
    if (isTauriRuntime()) {
      return tauriInvoke<MissingXCaptionSummary>('get_missing_x_caption_summary');
    }
    return webGetMissingXCaptionSummary();
  },

  async requestXCaptionBackfill(): Promise<MissingXCaptionSummary> {
    if (isTauriRuntime()) {
      return tauriInvoke<MissingXCaptionSummary>('request_x_caption_backfill');
    }
    return webRequestXCaptionBackfill();
  },

  async clearXCaptionBackfillRequest(): Promise<void> {
    if (isTauriRuntime()) {
      await tauriInvoke('clear_x_caption_backfill_request');
      return;
    }
    await webClearXCaptionBackfillRequest();
  },

  async applyXCaptionUpdates(updates: XCaptionUpdate[]): Promise<CaptionBackfillResult> {
    if (isTauriRuntime()) {
      return tauriInvoke<CaptionBackfillResult>('apply_x_caption_updates', { updates });
    }
    return webApplyXCaptionUpdates(updates);
  },

  async buildRebuildPreview(
    scope: RebuildScope,
    pacingPreset: RebuildPacingPreset,
    ignoreRateLimitGuardrails: boolean
  ): Promise<RebuildPreview> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildPreview>('build_rebuild_preview', {
        scope,
        pacingPreset,
        ignoreRateLimitGuardrails,
      });
    }
    return webBuildRebuildPreview(scope, pacingPreset, ignoreRateLimitGuardrails);
  },

  async startRebuild(
    scope: RebuildScope,
    destinationHandle: string,
    pacingPreset: RebuildPacingPreset,
    ignoreRateLimitGuardrails: boolean
  ): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('start_rebuild', {
        scope,
        destinationHandle,
        pacingPreset,
        ignoreRateLimitGuardrails,
      });
    }
    return webStartRebuild(scope, destinationHandle, pacingPreset, ignoreRateLimitGuardrails);
  },

  async getRebuildState(runId?: string): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('get_rebuild_state', { runId: runId ?? null });
    }
    return webGetRebuildState(runId);
  },

  async pauseRebuild(runId: string): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('pause_rebuild', { runId });
    }
    return webPauseRebuild(runId);
  },

  async resumeRebuild(runId: string): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('resume_rebuild', { runId });
    }
    return webResumeRebuild(runId);
  },

  async cancelRebuild(runId: string): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('cancel_rebuild', { runId });
    }
    return webCancelRebuild(runId);
  },

  async updateRebuildOptions(
    runId: string,
    patch: { ignoreRateLimitGuardrails?: boolean; pacingPreset?: RebuildPacingPreset }
  ): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('update_rebuild_options', { runId, patch });
    }
    return webUpdateRebuildOptions(runId, patch);
  },

  async retryRebuildItem(runId: string, itemId: string): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('retry_rebuild_item', { runId, itemId });
    }
    return webRetryRebuildItem(runId, itemId);
  },

  async skipRebuildItem(runId: string, itemId: string): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('skip_rebuild_item', { runId, itemId });
    }
    return webSkipRebuildItem(runId, itemId);
  },

  async retryFailedRebuildItems(runId: string): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('retry_failed_rebuild_items', { runId });
    }
    return webRetryFailedRebuildItems(runId);
  },

  async requestXAccountCheck(platform = 'x'): Promise<RebuildState> {
    if (isTauriRuntime()) {
      return tauriInvoke<RebuildState>('request_x_account_check', { platform });
    }
    return webRequestXAccountCheck();
  },

  async startDiscordManagement(request: {
    action: 'edit' | 'delete';
    ids: string[];
    find: string | null;
    replacement: string | null;
    delayMs: number;
  }): Promise<DiscordManageJob> {
    return tauriInvoke('start_discord_management', { request });
  },

  async getDiscordManagement(): Promise<DiscordManageJob | null> {
    return tauriInvoke('get_discord_management');
  },

  async retryFailedDiscordEdits(jobId: string): Promise<DiscordManageJob> {
    return tauriInvoke('retry_failed_discord_edits', { jobId });
  },

  async stopDiscordManagement(): Promise<void> {
    return tauriInvoke('stop_discord_management');
  },

  async pickAndImportArchive(): Promise<ImportRun | null> {
    if (isTauriRuntime()) {
      return tauriInvoke<ImportRun | null>('pick_and_import_archive');
    }
    return null;
  },

  async importFilesWeb(files: FileList | File[]): Promise<ImportRun> {
    const loaded = await Promise.all(
      Array.from(files).map(async (f) => ({
        name: f.name,
        bytes: new Uint8Array(await f.arrayBuffer()),
      }))
    );
    return webImportFiles(loaded);
  },

  async importSampleArchiveWeb(): Promise<ImportRun> {
    return webImportSampleArchive();
  },

  async getImportRuns(): Promise<ImportRun[]> {
    if (isTauriRuntime()) {
      return tauriInvoke<ImportRun[]>('get_import_runs');
    }
    return webGetImportRuns();
  },

  async exportActivities(format: 'json' | 'csv', filter?: ActivityFilter): Promise<string> {
    if (isTauriRuntime()) {
      return tauriInvoke<string>('export_activities', { format, filter: filter ?? null });
    }
    const content = await webExportActivities(format, filter);
    const blob = new Blob([content], {
      type: format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `memor-export-${new Date().toISOString().slice(0, 10)}.${format}`;
    a.click();
    URL.revokeObjectURL(url);
    return a.download;
  },

  async backupDatabase(): Promise<string> {
    if (isTauriRuntime()) {
      return tauriInvoke<string>('backup_database');
    }
    const content = await webExportActivities('json');
    await webMarkBackupNow();
    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `memor-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    return a.download;
  },

  async restoreDatabaseDesktop(): Promise<{ restored: number; duplicates: number } | null> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ restored: number; duplicates: number } | null>('restore_database');
    }
    return null;
  },

  async restoreDatabaseWeb(file: File): Promise<{ restored: number; duplicates: number }> {
    const text = await file.text();
    return webRestoreFromJsonBackup(text);
  },

  async revealDatabaseFile(): Promise<void> {
    await tauriInvoke('reveal_database_file');
  },

  async getDatabaseInfo(): Promise<DatabaseInfo> {
    if (isTauriRuntime()) {
      return tauriInvoke<DatabaseInfo>('get_database_info');
    }
    return webGetDatabaseInfo();
  },

  async checkDbIntegrity(): Promise<DatabaseInfo> {
    if (isTauriRuntime()) {
      return tauriInvoke<DatabaseInfo>('check_db_integrity');
    }
    return webGetDatabaseInfo();
  },

  async detectBrowsers(): Promise<BrowserInfo[]> {
    if (isTauriRuntime()) {
      return tauriInvoke<BrowserInfo[]>('detect_browsers');
    }
    return webGetBrowsers();
  },

  async stageExtension(): Promise<string> {
    if (isTauriRuntime()) {
      return tauriInvoke<string>('stage_extension');
    }
    return '%LOCALAPPDATA%\\Memor\\extension';
  },

  async openBrowserExtensions(browserId: BrowserInfo['id']): Promise<{ opened: boolean; url: string; note: string }> {
    if (isTauriRuntime()) {
      return tauriInvoke<{ opened: boolean; url: string; note: string }>('open_browser_extensions', {
        browserId,
      });
    }
    const found = webGetBrowsers().find((b) => b.id === browserId);
    return {
      opened: false,
      url: found?.extensionsUrl ?? 'opera://extensions',
      note: 'Copy this internal URL and paste it in your browser address bar.',
    };
  },

  async getBridgeConfig(): Promise<BridgeConfig> {
    if (isTauriRuntime()) {
      return tauriInvoke<BridgeConfig>('get_bridge_config');
    }
    return webGetBridgeConfig();
  },

  async rotateBridgeSecret(): Promise<BridgeConfig> {
    if (isTauriRuntime()) {
      return tauriInvoke<BridgeConfig>('rotate_bridge_secret');
    }
    const randomHex = Array.from(crypto.getRandomValues(new Uint8Array(16)))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    return webUpdateBridgeConfig({ secret: randomHex });
  },

  async updateBridgeConfig(partial: Partial<BridgeConfig>): Promise<BridgeConfig> {
    if (isTauriRuntime()) {
      return tauriInvoke<BridgeConfig>('update_bridge_config', { config: partial });
    }
    return webUpdateBridgeConfig(partial);
  },

  async getExtensionDiagnostics(): Promise<ExtensionDiagnostics> {
    if (isTauriRuntime()) {
      return tauriInvoke<ExtensionDiagnostics>('get_extension_diagnostics');
    }
    return webGetExtensionDiagnostics();
  },

  async getDesktopPrefs(): Promise<DesktopPrefs> {
    if (isTauriRuntime()) {
      return tauriInvoke<DesktopPrefs>('get_desktop_prefs');
    }
    return webGetDesktopPrefs();
  },

  async updateDesktopPrefs(partial: Partial<DesktopPrefs>): Promise<DesktopPrefs> {
    if (isTauriRuntime()) {
      return tauriInvoke<DesktopPrefs>('update_desktop_prefs', { patch: partial });
    }
    return webUpdateDesktopPrefs(partial);
  },

  async resetWebPreview(clearOnly = false): Promise<void> {
    if (!isTauriRuntime()) {
      await webResetPreviewData(clearOnly);
    }
  },

  onImportProgress(cb: (p: ImportProgress) => void) {
    return listenDesktopEvent<ImportProgress>('import_progress', cb);
  },

  onActivitiesUpdated(cb: () => void) {
    return listenDesktopEvent<unknown>('activities_updated', cb);
  },
};
