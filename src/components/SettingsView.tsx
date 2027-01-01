import { useRef, useState } from 'react';
import { desktopBridge } from '../desktopBridge';
import { downloadWindowsBuilder } from '../windowsLauncher';
import { DISCORD_PACING_OPTIONS, readDiscordDelay, saveDiscordDelay } from '../lib/discordPreferences';
import { SharpSelect } from './SharpSelect';
import { SharpCheckbox } from './SharpCheckbox';
import type { BridgeConfig, DatabaseInfo, DeduplicateResult, DesktopPrefs } from '../types/activity';

interface SettingsViewProps {
  dbInfo: DatabaseInfo;
  bridgeConfig: BridgeConfig;
  desktopPrefs: DesktopPrefs;
  onRefresh: () => Promise<void>;
  onDeduplicate: () => Promise<DeduplicateResult>;
  onUpdateBridgeConfig: (partial: Partial<BridgeConfig>) => Promise<void>;
  onUpdateDesktopPrefs: (partial: Partial<DesktopPrefs>) => Promise<void>;
  onExportAll: (format: 'json' | 'csv') => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function SettingsView({
  dbInfo,
  bridgeConfig,
  desktopPrefs,
  onRefresh,
  onDeduplicate,
  onUpdateBridgeConfig,
  onUpdateDesktopPrefs,
  onExportAll,
}: SettingsViewProps) {
  const restoreInputRef = useRef<HTMLInputElement>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [deduping, setDeduping] = useState(false);
  const isDesktop = desktopBridge.isDesktop();
  const [discordDelay, setDiscordDelay] = useState(readDiscordDelay);

  const handleIntegrity = async () => {
    const res = await desktopBridge.checkDbIntegrity();
    await onRefresh();
    setStatusMsg(res.integrityMessage);
  };

  const handleBackup = async () => {
    const out = await desktopBridge.backupDatabase();
    await onRefresh();
    setStatusMsg(`Backup saved: ${out}`);
  };

  const handleRestoreDesktop = async () => {
    const res = await desktopBridge.restoreDatabaseDesktop();
    if (res) {
      await onRefresh();
      setStatusMsg(`Restored ${res.restored} records (${res.duplicates} duplicates skipped)`);
    }
  };

  const handleRestoreWeb = async (file: File) => {
    const res = await desktopBridge.restoreDatabaseWeb(file);
    await onRefresh();
    setStatusMsg(`Restored ${res.restored} records (${res.duplicates} duplicates skipped)`);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-800 pb-4">
        <div>
          <h2 className="font-editorial text-2xl font-normal tracking-[-0.02em] text-white">
            Settings &amp; Storage
          </h2>
          <p className="mt-1 text-xs text-neutral-400">
            Local database management, backups, full exports, and privacy configuration.
            {statusMsg ? ` · ${statusMsg}` : ''}
          </p>
        </div>

        {!isDesktop && (
          <button
            type="button"
            onClick={downloadWindowsBuilder}
            className="h-8 px-3 border border-neutral-700 bg-black text-xs text-white hover:bg-white hover:text-black transition-colors cursor-pointer"
          >
            Download Windows Builder
          </button>
        )}
      </div>

      <section className="border border-neutral-800 bg-black">
        <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-950">
          <h3 className="text-xs font-medium text-neutral-200">Database Information</h3>
        </div>
        <div className="divide-y divide-neutral-900 font-mono text-xs">
          <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-4">
            <span className="text-neutral-500 shrink-0">Location</span>
            {isDesktop && dbInfo.dbPath ? (
              <button
                type="button"
                title="Show database file in File Explorer"
                onClick={() => void desktopBridge.revealDatabaseFile().catch((error) => setStatusMsg(String(error)))}
                className="text-neutral-200 break-all text-left sm:text-right underline underline-offset-2 decoration-neutral-700 hover:decoration-white hover:text-white cursor-pointer"
              >
                {dbInfo.dbPath}
              </button>
            ) : (
              <span className="text-neutral-200 break-all text-left sm:text-right">{dbInfo.dbPath}</span>
            )}
          </div>
          <div className="px-4 py-3 flex justify-between gap-4">
            <span className="text-neutral-500">Storage Size</span>
            <span className="text-neutral-200 tabular-nums">{formatBytes(dbInfo.sizeBytes)}</span>
          </div>
          <div className="px-4 py-3 flex justify-between gap-4">
            <span className="text-neutral-500">Stored Records</span>
            <span className="text-neutral-200 tabular-nums">{dbInfo.totalRows.toLocaleString()}</span>
          </div>
          <div className="px-4 py-3 flex justify-between gap-4">
            <span className="text-neutral-500">Journal / Engine</span>
            <span className="text-neutral-200">{dbInfo.journalMode}</span>
          </div>
          <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 sm:gap-4">
            <span className="text-neutral-500 shrink-0">Integrity Status</span>
            <span className="text-neutral-200 text-left sm:text-right">
              {dbInfo.integrityOk ? 'Verified' : 'Attention'} · {dbInfo.integrityMessage}
            </span>
          </div>
        </div>
      </section>

      {isDesktop && (
        <section className="border border-neutral-800 bg-black p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-medium text-neutral-200">Discord message management</h3>
            <p className="mt-1 text-xs text-neutral-400">Default delay between confirmed Discord edits or deletes.</p>
          </div>
          <SharpSelect
            ariaLabel="Default Discord management delay"
            value={discordDelay}
            options={DISCORD_PACING_OPTIONS}
            onChange={(value) => {
              if (saveDiscordDelay(value)) setDiscordDelay(value);
              else setStatusMsg('Could not save the Discord delay.');
            }}
          />
        </section>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <section className="border border-neutral-800 bg-black p-4 space-y-3">
          <h3 className="text-xs font-medium text-neutral-200">Backup, Restore &amp; Export</h3>
          <p className="text-xs text-neutral-400 leading-relaxed">
            Create full local backups or export your entire activity ledger to portable JSON and CSV files.
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={handleIntegrity}
              className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer"
            >
              Integrity Check
            </button>
            <button
              type="button"
              disabled={deduping}
              onClick={async () => {
                setDeduping(true);
                try {
                  const res = await onDeduplicate();
                  setStatusMsg(
                    res.deletedCount > 0
                      ? `Removed ${res.deletedCount.toLocaleString()} duplicate${res.deletedCount === 1 ? '' : 's'} across ${res.scannedRows.toLocaleString()} records in ${res.elapsedMs} ms`
                      : `No duplicates found across ${res.scannedRows.toLocaleString()} records (${res.elapsedMs} ms)`
                  );
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : String(err));
                } finally {
                  setDeduping(false);
                }
              }}
              className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white disabled:opacity-50 cursor-pointer"
            >
              {deduping ? 'Removing Duplicates...' : 'Remove Duplicates'}
            </button>
            <button
              type="button"
              onClick={handleBackup}
              className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer"
            >
              Backup Database
            </button>
            {isDesktop ? (
              <button
                type="button"
                onClick={handleRestoreDesktop}
                className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer"
              >
                Restore Backup
              </button>
            ) : (
              <>
                <input
                  ref={restoreInputRef}
                  type="file"
                  accept=".json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleRestoreWeb(file);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => restoreInputRef.current?.click()}
                  className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer"
                >
                  Restore JSON Backup
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => onExportAll('json')}
              className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer"
            >
              Export JSON
            </button>
            <button
              type="button"
              onClick={() => onExportAll('csv')}
              className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer"
            >
              Export CSV
            </button>
          </div>
        </section>

        <section className="border border-neutral-800 bg-black p-4 space-y-3">
          <h3 className="text-xs font-medium text-neutral-200">Privacy, Window &amp; Startup</h3>
          <p className="text-xs text-neutral-400 leading-relaxed">
            Zero cloud storage, zero analytics, zero credential storage. All synchronization occurs strictly over 127.0.0.1.
          </p>

          <div className="flex flex-col items-start gap-2.5 pt-1 text-xs text-neutral-200">
            <SharpCheckbox
              checked={bridgeConfig.autoStartBridge}
              label="Start localhost sync bridge automatically on launch"
              onChange={async (autoStartBridge) => {
                try {
                  await onUpdateBridgeConfig({ autoStartBridge });
                  setStatusMsg('Updated localhost bridge setting');
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : String(err));
                }
              }}
            />

            <SharpCheckbox
              checked={desktopPrefs.minimizeToTray}
              label="Minimize to system tray when closing window"
              onChange={async (minimizeToTray) => {
                try {
                  await onUpdateDesktopPrefs({ minimizeToTray });
                  setStatusMsg(
                    minimizeToTray
                      ? 'Closing the window now keeps Memor in the system tray'
                      : 'Closing the window will exit Memor'
                  );
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : String(err));
                }
              }}
            />

            <SharpCheckbox
              checked={desktopPrefs.launchOnStartup}
              label="Launch Memor on Windows startup (minimized to tray)"
              ariaLabel="Launch Memor minimized to tray on Windows startup"
              onChange={async (launchOnStartup) => {
                try {
                  await onUpdateDesktopPrefs({ launchOnStartup });
                  setStatusMsg(
                    isDesktop
                      ? launchOnStartup
                        ? 'Enabled Windows startup auto-launch (starts minimized)'
                        : 'Removed Windows startup auto-launch entry'
                      : 'Saved startup preference (applies in Windows Memor.exe)'
                  );
                } catch (err) {
                  setStatusMsg(err instanceof Error ? err.message : String(err));
                }
              }}
            />
          </div>

          {!isDesktop && (
            <div className="pt-2 border-t border-neutral-900 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={async () => {
                  await desktopBridge.resetWebPreview(false);
                  await onRefresh();
                  setStatusMsg('Reset sample preview data');
                }}
                className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer"
              >
                Reset Sample Data
              </button>
              <button
                type="button"
                onClick={async () => {
                  await desktopBridge.resetWebPreview(true);
                  await onRefresh();
                  setStatusMsg('Cleared web preview database');
                }}
                className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-400 hover:border-neutral-500 hover:text-white cursor-pointer"
              >
                Clear All Records
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
