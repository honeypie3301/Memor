import { useRef, useState } from 'react';
import { Upload } from 'lucide-react';
import { desktopBridge } from '../desktopBridge';
import type { ImportProgress, ImportRun } from '../types/activity';

interface ImportViewProps {
  importRuns: ImportRun[];
  progress: ImportProgress | null;
  onImportComplete: () => Promise<void>;
}

function formatIso(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

export function ImportView({ importRuns, progress, onImportComplete }: ImportViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [lastRun, setLastRun] = useState<ImportRun | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isDesktop = desktopBridge.isDesktop();

  const handleDesktopPick = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const run = await desktopBridge.pickAndImportArchive();
      if (run) {
        setLastRun(run);
        await onImportComplete();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Archive import failed');
    } finally {
      setBusy(false);
    }
  };

  const handleWebFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const run = await desktopBridge.importFilesWeb(files);
      setLastRun(run);
      await onImportComplete();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse selected archive');
    } finally {
      setBusy(false);
    }
  };

  const handleSampleImport = async () => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const run = await desktopBridge.importSampleArchiveWeb();
      setLastRun(run);
      await onImportComplete();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Sample import failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-800 pb-4">
        <div>
          <h2 className="font-editorial text-2xl font-normal tracking-[-0.02em] text-white">
            Import Archive
          </h2>
          <p className="mt-1 text-xs text-neutral-400">
            Import downloaded X, Facebook, or Discord archive ZIPs, or extracted files such as{' '}
            <code className="font-mono text-[0.875em] px-1 py-0.5 border bg-neutral-900 text-neutral-100 border-neutral-800">
              like.js
            </code>{' '}
            /{' '}
            <code className="font-mono text-[0.875em] px-1 py-0.5 border bg-neutral-900 text-neutral-100 border-neutral-800">
              likes_and_reactions.json
            </code>{' '}
            /{' '}
            <code className="font-mono text-[0.875em] px-1 py-0.5 border bg-neutral-900 text-neutral-100 border-neutral-800">
              saved_items.json
            </code>
            .
          </p>
        </div>

        {!isDesktop && (
          <button
            type="button"
            disabled={busy}
            onClick={handleSampleImport}
            className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white disabled:opacity-40 cursor-pointer whitespace-nowrap"
          >
            Load Sample Archive (.zip)
          </button>
        )}
      </div>

      <div
        onDragOver={(e) => {
          if (isDesktop) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          if (isDesktop) return;
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files.length > 0) {
            void handleWebFiles(e.dataTransfer.files);
          }
        }}
        className={`border p-8 text-center transition-colors ${
          dragging ? 'border-white bg-neutral-950' : 'border-neutral-800 bg-black'
        }`}
      >
        <Upload className="w-6 h-6 mx-auto text-neutral-400" strokeWidth={1.5} />
        <h3 className="mt-3 text-sm font-medium text-white">
          {isDesktop ? 'Select X or Facebook Archive ZIP File' : 'Drop X or Facebook Archive ZIP or JSON/JS Files'}
        </h3>
        <p className="mt-1.5 text-xs text-neutral-400 max-w-lg mx-auto leading-relaxed">
          Records are deduplicated against existing entries. Facebook exports keep original timestamps when present, while X archive likes and follows preserve unknown action dates strictly as unknown.
        </p>

        <div className="mt-5 flex justify-center">
          {isDesktop ? (
            <button
              type="button"
              disabled={busy}
              onClick={handleDesktopPick}
              className="h-9 px-4 border border-white bg-white text-black text-xs font-medium hover:bg-neutral-200 disabled:opacity-40 cursor-pointer"
            >
              {busy ? 'Importing Archive...' : 'Choose Archive ZIP'}
            </button>
          ) : (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip,.js,.json"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) {
                    void handleWebFiles(e.target.files);
                    e.target.value = '';
                  }
                }}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => fileInputRef.current?.click()}
                className="h-9 px-4 border border-white bg-white text-black text-xs font-medium hover:bg-neutral-200 disabled:opacity-40 cursor-pointer"
              >
                {busy ? 'Parsing Archive...' : 'Select Archive Files'}
              </button>
            </>
          )}
        </div>
      </div>

      {progress && (
        <div className="border border-neutral-800 bg-neutral-950 p-4 space-y-2">
          <div className="flex items-center justify-between font-mono text-[11px] text-neutral-200">
            <span>{progress.stage}</span>
            <span className="tabular-nums">
              {progress.processedFiles} / {progress.totalFiles} files
            </span>
          </div>
          <div className="w-full h-1.5 bg-neutral-900 border border-neutral-800">
            <div
              className="h-full bg-white transition-all"
              style={{
                width: `${
                  progress.totalFiles > 0
                    ? Math.round((progress.processedFiles / progress.totalFiles) * 100)
                    : 0
                }%`,
              }}
            />
          </div>
        </div>
      )}

      {errorMsg && (
        <div className="border border-neutral-700 bg-neutral-950 px-4 py-3 font-mono text-xs text-white">
          {errorMsg}
        </div>
      )}

      {lastRun && (
        <div className="border border-neutral-800 bg-black">
          <div className="px-4 py-2.5 border-b border-neutral-800 bg-neutral-950 font-mono text-[11px] text-neutral-200">
            Import Summary · {lastRun.archiveName}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-neutral-800">
            <div className="p-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                Imported
              </div>
              <div className="mt-1 font-mono text-lg text-white tabular-nums">
                {lastRun.importedCount.toLocaleString()}
              </div>
            </div>
            <div className="p-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                Duplicates
              </div>
              <div className="mt-1 font-mono text-lg text-neutral-300 tabular-nums">
                {lastRun.duplicateCount.toLocaleString()}
              </div>
            </div>
            <div className="p-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                Skipped
              </div>
              <div className="mt-1 font-mono text-lg text-neutral-300 tabular-nums">
                {lastRun.skippedCount.toLocaleString()}
              </div>
            </div>
            <div className="p-3">
              <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
                Errors
              </div>
              <div className="mt-1 font-mono text-lg text-neutral-300 tabular-nums">
                {lastRun.errorCount.toLocaleString()}
              </div>
            </div>
          </div>
          {lastRun.notes && (
            <div className="px-4 py-2.5 border-t border-neutral-800 font-mono text-[11px] text-neutral-400 break-words">
              {lastRun.notes}
            </div>
          )}
        </div>
      )}

      <section className="border border-neutral-800 bg-black">
        <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-950">
          <h3 className="text-xs font-medium text-neutral-200">Import History</h3>
        </div>
        {importRuns.length === 0 ? (
          <div className="px-4 py-8 text-center text-xs text-neutral-500">
            No archive imports recorded yet.
          </div>
        ) : (
          <div className="divide-y divide-neutral-900">
            {importRuns.map((run) => (
              <div
                key={run.id}
                className="px-4 py-3 flex flex-wrap items-center justify-between gap-4 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-mono text-neutral-200 truncate">{run.archiveName}</div>
                  <div className="mt-1 font-mono text-[10.5px] text-neutral-500 tabular-nums">
                    {formatIso(run.startedAt)} · {run.status}
                  </div>
                </div>
                <div className="font-mono text-[11px] text-neutral-400 tabular-nums shrink-0">
                  +{run.importedCount} imported · {run.duplicateCount} dup · {run.skippedCount} skipped
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
