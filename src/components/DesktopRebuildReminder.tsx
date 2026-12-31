import { useState } from 'react';
import { AlertTriangle, Check, Download, RefreshCw } from 'lucide-react';
import { desktopBridge, isTauriRuntime } from '../desktopBridge';
import {
  DESKTOP_BUILD_ID,
  DESKTOP_REMINDER_STORAGE_KEY,
  REQUIRED_EXTENSION_VERSION,
  isVersionOlder,
} from '../lib/buildInfo';
import { downloadWindowsBuilder } from '../windowsLauncher';

interface DesktopRebuildReminderProps {
  extensionVersion: string | null | undefined;
  onRefresh: () => Promise<void>;
}

function readAckedBuildId(): string | null {
  try {
    return localStorage.getItem(DESKTOP_REMINDER_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function DesktopRebuildReminder({
  extensionVersion,
  onRefresh,
}: DesktopRebuildReminderProps) {
  const isDesktop = isTauriRuntime();
  const [ackedBuildId, setAckedBuildId] = useState<string | null>(() => readAckedBuildId());
  const [staging, setStaging] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const extOutdated = isVersionOlder(extensionVersion, REQUIRED_EXTENSION_VERSION);
  const buildUnacked = ackedBuildId !== DESKTOP_BUILD_ID;

  if (!extOutdated && !buildUnacked) {
    return null;
  }

  const handleAck = () => {
    try {
      localStorage.setItem(DESKTOP_REMINDER_STORAGE_KEY, DESKTOP_BUILD_ID);
    } catch {
      // ignore storage failure
    }
    setAckedBuildId(DESKTOP_BUILD_ID);
  };

  const handleStage = async () => {
    setStaging(true);
    setFeedback(null);
    try {
      const path = await desktopBridge.stageExtension();
      await onRefresh();
      setFeedback(`Staged v${REQUIRED_EXTENSION_VERSION} at ${path}`);
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to stage extension files.');
    } finally {
      setStaging(false);
    }
  };

  return (
    <div
      role="status"
      className="mb-5 border border-white bg-neutral-950 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
    >
      <div className="flex items-start gap-2.5 min-w-0 flex-1">
        <AlertTriangle className="w-4 h-4 text-white shrink-0 mt-0.5" strokeWidth={1.6} />
        <div className="min-w-0 space-y-0.5">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Desktop Rebuild &amp; Extension Reload Required
          </div>
          <p className="text-xs text-neutral-200 leading-snug">
            Rebuild <code className="font-mono text-white">Memor.exe</code> via{' '}
            <code className="font-mono text-white">build_memor_tauri.bat</code> and reload Memor
            Sight (<code className="font-mono text-white">v{REQUIRED_EXTENSION_VERSION}</code>) in{' '}
            <code className="font-mono text-white">opera://extensions</code> so updated{' '}
            <code className="font-mono text-white">db.rs</code> and{' '}
            <code className="font-mono text-white">rebuildLogic.js</code> defaults take effect.
            {extOutdated && extensionVersion ? (
              <span className="text-red-300 font-mono text-[11px]">
                {' '}
                (Detected v{extensionVersion})
              </span>
            ) : null}
          </p>
          {feedback ? (
            <div className="font-mono text-[10.5px] text-neutral-400">{feedback}</div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {isDesktop ? (
          <button
            type="button"
            disabled={staging}
            onClick={() => void handleStage()}
            className="h-7 px-2.5 border border-neutral-700 bg-black text-[11px] text-neutral-200 hover:border-white hover:text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className="w-3 h-3" strokeWidth={1.6} />
            <span>{staging ? 'Staging...' : 'Stage Extension'}</span>
          </button>
        ) : (
          <button
            type="button"
            onClick={downloadWindowsBuilder}
            className="h-7 px-2.5 border border-neutral-700 bg-black text-[11px] text-neutral-200 hover:border-white hover:text-white inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3 h-3" strokeWidth={1.6} />
            <span>build_memor_tauri.bat</span>
          </button>
        )}
        {!extOutdated && (
          <button
            type="button"
            onClick={handleAck}
            className="h-7 px-2.5 border border-white bg-white text-[11px] text-black font-medium hover:bg-neutral-200 inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Check className="w-3 h-3" strokeWidth={2.2} />
            <span>Mark Updated</span>
          </button>
        )}
      </div>
    </div>
  );
}
