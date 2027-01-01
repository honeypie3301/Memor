import { useEffect, useState } from 'react';
import { Copy, Eye, EyeOff, RefreshCw } from 'lucide-react';
import { desktopBridge, openExternalUrl } from '../desktopBridge';
import { REQUIRED_EXTENSION_VERSION, isVersionOlder } from '../lib/buildInfo';
import { getRegisteredPlatforms } from '../lib/platforms/registry';
import type {
  BridgeConfig,
  BrowserInfo,
  ExtensionDiagnostics,
  MissingXCaptionSummary,
} from '../types/activity';

interface ExtensionViewProps {
  browsers: BrowserInfo[];
  bridgeConfig: BridgeConfig;
  diagnostics: ExtensionDiagnostics;
  missingXSummary: MissingXCaptionSummary;
  onMissingXSummaryChange: (summary: MissingXCaptionSummary) => void;
  onRefresh: () => Promise<void>;
  onUpdateBridgeConfig: (partial: Partial<BridgeConfig>) => Promise<void>;
  onRotateSecret: () => Promise<void>;
}

export function ExtensionView({
  browsers,
  bridgeConfig,
  diagnostics,
  missingXSummary,
  onMissingXSummaryChange,
  onRefresh,
  onUpdateBridgeConfig,
  onRotateSecret,
}: ExtensionViewProps) {
  const [showSecret, setShowSecret] = useState(false);
  const [portDraft, setPortDraft] = useState(String(bridgeConfig.port));
  const [allowedIdsDraft, setAllowedIdsDraft] = useState(
    bridgeConfig.allowedExtensionIds.join(', ')
  );
  const [savingBridge, setSavingBridge] = useState(false);
  const [bridgeFeedback, setBridgeFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [updatingCaptions, setUpdatingCaptions] = useState(false);
  const [captionFeedback, setCaptionFeedback] = useState<string | null>(null);
  const [catchupHandle, setCatchupHandle] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setPortDraft(String(bridgeConfig.port));
    setAllowedIdsDraft(bridgeConfig.allowedExtensionIds.join(', '));
  }, [bridgeConfig.port, bridgeConfig.allowedExtensionIds]);

  const flashNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 4000);
  };

  const copyText = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      flashNotice(`Copied ${label}`);
    } catch {
      flashNotice(`Unable to copy ${label}`);
    }
  };

  const handleStageExtension = async () => {
    const path = await desktopBridge.stageExtension();
    await onRefresh();
    flashNotice(`Extension files staged at ${path}`);
  };

  const handleOpenExtensions = async (browser: BrowserInfo) => {
    const res = await desktopBridge.openBrowserExtensions(browser.id);
    if (!res.opened) {
      await copyText(res.url, browser.extensionsUrl);
      flashNotice(`${res.note} (${res.url} copied)`);
    } else {
      flashNotice(res.note);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-neutral-800 pb-4">
        <div>
          <h2 className="font-editorial text-2xl font-normal tracking-[-0.02em] text-white">
            Browser Extension &amp; Sync Bridge
          </h2>
          <p className="mt-1 text-xs text-neutral-400">
            Opera GX is prioritized alongside Opera, Chrome, and Edge. Queued events persist across browser and desktop restarts.
            {notice ? ` · ${notice}` : ''}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleStageExtension}
            className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer whitespace-nowrap"
          >
            Prepare Extension Files
          </button>
          <button
            type="button"
            onClick={onRefresh}
            className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.6} />
            <span>Rescan Browsers</span>
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 border border-neutral-800 bg-black divide-y sm:divide-y-0 sm:divide-x divide-neutral-800">
        <div className="p-4">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Bridge Listener
          </div>
          <div className="mt-1.5 font-mono text-sm text-white">
            {diagnostics.bridgeListening
              ? `Listening on 127.0.0.1:${diagnostics.bridgePort}`
              : `Desktop bridge offline (port ${diagnostics.bridgePort})`}
          </div>
        </div>
        <div className="p-4">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Pending Queue Count
          </div>
          <div className="mt-1.5 font-mono text-sm text-white tabular-nums">
            {diagnostics.pendingQueueCount.toLocaleString()}
          </div>
        </div>
        <div className="p-4">
          <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
            Last Successful Sync
          </div>
          <div className="mt-1.5 font-mono text-sm text-white tabular-nums">
            {diagnostics.lastSyncAt
              ? new Date(diagnostics.lastSyncAt).toLocaleString()
              : 'Never'}
          </div>
        </div>
      </div>

      <section className="border border-neutral-800 bg-black">
        <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-950 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-xs font-medium text-neutral-200">Detected Browsers</h3>
          <div className="flex items-center gap-2 font-mono text-[11px] text-neutral-400">
            <span className="truncate max-w-xs">{bridgeConfig.extensionDirPath}</span>
            <button
              type="button"
              onClick={() => copyText(bridgeConfig.extensionDirPath, 'extension path')}
              className="h-7 px-2 border border-neutral-800 bg-black text-neutral-300 hover:border-neutral-500 hover:text-white inline-flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3 h-3" strokeWidth={1.6} />
              <span>Copy Path</span>
            </button>
          </div>
        </div>

        <div className="divide-y divide-neutral-900">
          {browsers.map((browser) => (
            <div
              key={browser.id}
              className="px-4 py-3 flex flex-wrap items-center justify-between gap-4"
            >
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium text-white">{browser.name}</span>
                  <span className="font-mono text-[10.5px] text-neutral-400">
                    {browser.supportTier === 'primary'
                      ? 'Primary'
                      : browser.supportTier === 'experimental'
                        ? 'Experimental'
                        : 'Supported'}
                    {' · '}
                    {browser.installed ? 'Installed' : 'Not Detected'}
                    {' · '}
                    {browser.running ? 'Running' : 'Closed'}
                    {' · '}
                    {browser.extensionInstalled ? 'Extension Found' : 'Extension Not Detected'}
                  </span>
                </div>
                <p className="mt-1 font-mono text-[10.5px] text-neutral-500 break-all">
                  {browser.executablePath ?? browser.notes}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => copyText(browser.extensionsUrl, browser.extensionsUrl)}
                  className="h-7 px-2.5 border border-neutral-800 bg-black font-mono text-[11px] text-neutral-300 hover:border-neutral-500 hover:text-white cursor-pointer"
                >
                  {browser.extensionsUrl}
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenExtensions(browser)}
                  className="h-7 px-2.5 border border-neutral-700 bg-black text-[11px] text-white hover:bg-white hover:text-black transition-colors cursor-pointer"
                >
                  Open Extensions
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="border border-neutral-800 bg-black p-4 space-y-3">
          <h3 className="text-xs font-medium text-neutral-200">
            Guided Unpacked Installation (Opera GX / Chromium)
          </h3>
          <ol className="space-y-2 text-xs text-neutral-400 list-decimal list-inside leading-relaxed">
            <li>
              Click <span className="text-neutral-200">Prepare Extension Files</span> and copy the extension folder path above.
            </li>
            <li>
              Open <code className="font-mono text-neutral-200">opera://extensions</code> (or{' '}
              <code className="font-mono text-neutral-200">chrome://extensions</code> /{' '}
              <code className="font-mono text-neutral-200">edge://extensions</code>).
            </li>
            <li>
              Enable <span className="text-neutral-200">Developer mode</span> in the browser extensions toolbar.
            </li>
            <li>
              Click <span className="text-neutral-200">Load unpacked</span> and select the staged{' '}
              <code className="font-mono text-neutral-200">extension</code> folder.
            </li>
            <li>
              Open the Memor Sight extension popup and paste the local pairing secret to authorize localhost sync.
            </li>
          </ol>
          <div className="pt-2 border-t border-neutral-900 font-mono text-[10.5px] text-neutral-500">
            Active platform adapters:{' '}
            {getRegisteredPlatforms()
              .map((p) => p.label)
              .join(', ') || 'X (Twitter)'}
          </div>
        </section>

        <section className="border border-neutral-800 bg-black p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-medium text-neutral-200">
              Localhost Bridge Authentication
            </h3>
            <button
              type="button"
              onClick={onRotateSecret}
              className="h-7 px-2 border border-neutral-800 bg-black text-[11px] text-neutral-300 hover:border-neutral-500 hover:text-white cursor-pointer"
            >
              Rotate Secret
            </button>
          </div>

          <div className="space-y-2">
            <div className="font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400">
              Pairing Secret (X-XAL-Secret)
            </div>
            <div className="flex items-center gap-2">
              <input
                type={showSecret ? 'text' : 'password'}
                readOnly
                value={bridgeConfig.secret}
                spellCheck={false}
                className="h-8 px-2.5 flex-1 border border-neutral-800 bg-black font-mono text-[11px] text-white focus:outline-none"
              />
              <button
                type="button"
                aria-label={showSecret ? 'Hide pairing secret' : 'Reveal pairing secret'}
                onClick={() => setShowSecret((v) => !v)}
                className="h-8 w-8 border border-neutral-800 bg-black text-neutral-300 hover:border-neutral-500 hover:text-white flex items-center justify-center cursor-pointer"
              >
                {showSecret ? (
                  <EyeOff className="w-3.5 h-3.5" strokeWidth={1.6} />
                ) : (
                  <Eye className="w-3.5 h-3.5" strokeWidth={1.6} />
                )}
              </button>
              <button
                type="button"
                onClick={() => copyText(bridgeConfig.secret, 'pairing secret')}
                className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-200 hover:border-neutral-500 hover:text-white cursor-pointer"
              >
                Copy
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
            <div>
              <label className="block font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400 mb-1">
                Port
              </label>
              <input
                type="number"
                value={portDraft}
                onChange={(e) => setPortDraft(e.target.value)}
                className="w-full h-8 px-2.5 border border-neutral-800 bg-black font-mono text-[11px] text-white focus:border-neutral-500 focus:outline-none"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-mono text-[10px] uppercase tracking-[0.08em] text-neutral-400 mb-1">
                Allowed Extension IDs (Optional CSV)
              </label>
              <input
                type="text"
                value={allowedIdsDraft}
                spellCheck={false}
                placeholder="Any paired extension origin if empty"
                onChange={(e) => setAllowedIdsDraft(e.target.value)}
                className="w-full h-8 px-2.5 border border-neutral-800 bg-black font-mono text-[11px] text-white placeholder:text-neutral-600 focus:border-neutral-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={savingBridge}
              onClick={async () => {
                const trimmed = portDraft.trim();
                const port = Number(trimmed);
                if (!trimmed || !Number.isInteger(port) || port < 1024 || port > 65535) {
                  setBridgeFeedback({
                    kind: 'error',
                    text: 'Bridge port must be an integer between 1024 and 65535.',
                  });
                  return;
                }
                const allowedExtensionIds = allowedIdsDraft
                  .split(',')
                  .map((s) => s.trim())
                  .filter(Boolean);
                setSavingBridge(true);
                setBridgeFeedback(null);
                try {
                  await onUpdateBridgeConfig({ port, allowedExtensionIds });
                  setBridgeFeedback({
                    kind: 'ok',
                    text: `Saved bridge settings (127.0.0.1:${port}). Update the extension popup port if changed.`,
                  });
                  flashNotice('Saved bridge settings');
                } catch (err) {
                  const message = err instanceof Error ? err.message : String(err);
                  setPortDraft(String(bridgeConfig.port));
                  setBridgeFeedback({
                    kind: 'error',
                    text: message || `Failed binding bridge port ${port}.`,
                  });
                  flashNotice(`Port change failed: ${message}`);
                } finally {
                  setSavingBridge(false);
                }
              }}
              className="h-8 px-3 border border-white bg-white text-black text-xs font-medium hover:bg-neutral-200 disabled:opacity-50 cursor-pointer"
            >
              {savingBridge ? 'Applying...' : 'Save Bridge Settings'}
            </button>
          </div>

          {bridgeFeedback && (
            <div
              role="status"
              className={`px-3 py-2 border font-mono text-[11px] ${
                bridgeFeedback.kind === 'error'
                  ? 'border-white bg-neutral-950 text-white'
                  : 'border-neutral-800 bg-neutral-950 text-neutral-300'
              }`}
            >
              {bridgeFeedback.kind === 'error' ? `Error: ${bridgeFeedback.text}` : bridgeFeedback.text}
            </div>
          )}
        </section>
      </div>

      <section className="border border-neutral-800 bg-black p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-xs font-medium text-neutral-200">Missing X Captions</h3>
            <p className="mt-1 text-xs text-neutral-400">
              Scans saved X rows with blank captions or legacy placeholders such as{' '}
              <code className="font-mono text-neutral-300">[Media] @handle</code>, resolves each unique
              post using Memor Sight&apos;s caption extractor, and updates matching rows in place without
              changing timestamps, event types, author metadata, or valid captions.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {missingXSummary.backfillRequested && (
              <button
                type="button"
                onClick={async () => {
                  await desktopBridge.clearXCaptionBackfillRequest();
                  const next = await desktopBridge.getMissingXCaptionSummary();
                  onMissingXSummaryChange(next);
                  setCaptionFeedback('Cleared pending caption update request.');
                }}
                className="h-8 px-2.5 border border-neutral-800 bg-black text-xs text-neutral-300 hover:border-neutral-500 hover:text-white cursor-pointer whitespace-nowrap"
              >
                Cancel
              </button>
            )}
            <button
              type="button"
              disabled={updatingCaptions}
              onClick={async () => {
                setUpdatingCaptions(true);
                setCaptionFeedback(null);
                try {
                  const next = await desktopBridge.requestXCaptionBackfill();
                  onMissingXSummaryChange(next);
                  if (next.uniquePostsCount === 0) {
                    setCaptionFeedback('No X rows with missing or legacy placeholder captions found.');
                  } else if (desktopBridge.isDesktop()) {
                    setCaptionFeedback(
                      `Queued update for ${next.uniquePostsCount} unique post(s) (${next.missingRows} row(s)). Memor Sight will process them on its next sync or immediately when clicked in the extension popup.`
                    );
                  } else {
                    setCaptionFeedback(
                      `Found ${next.uniquePostsCount} unique post(s) (${next.missingRows} row(s)) in Web Preview. Open Memor.exe with Memor Sight to fetch live X captions.`
                    );
                  }
                } catch (err) {
                  setCaptionFeedback(err instanceof Error ? err.message : String(err));
                } finally {
                  setUpdatingCaptions(false);
                }
              }}
              className="h-8 px-3 border border-white bg-white text-black text-xs font-medium hover:bg-neutral-200 disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              {updatingCaptions ? 'Checking...' : 'Update missing X captions'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 border border-neutral-800 bg-neutral-950 divide-y sm:divide-y-0 sm:divide-x divide-neutral-800 font-mono text-xs">
          <div className="px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-[0.08em] text-neutral-500">Missing Rows</div>
            <div className="mt-1 text-white tabular-nums">{missingXSummary.missingRows.toLocaleString()}</div>
          </div>
          <div className="px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-[0.08em] text-neutral-500">Unique Posts</div>
            <div className="mt-1 text-white tabular-nums">{missingXSummary.uniquePostsCount.toLocaleString()}</div>
          </div>
          <div className="px-3 py-2.5">
            <div className="text-[10px] uppercase tracking-[0.08em] text-neutral-500">Status</div>
            <div className="mt-1 text-neutral-200">
              {(() => {
                const st = missingXSummary.backfillStatus;
                if (st?.state === 'running') {
                  return st.totalPosts > 0
                    ? `Running (${st.checkedPosts}/${st.totalPosts})`
                    : 'Running';
                }
                if (st?.state === 'error') return 'Error';
                if (st?.state === 'completed') return 'Completed';
                if (missingXSummary.backfillRequested || st?.state === 'queued') {
                  return 'Queued for Memor Sight';
                }
                return missingXSummary.uniquePostsCount === 0 ? 'Up to date' : 'Ready';
              })()}
            </div>
          </div>
        </div>

        {(() => {
          const st = missingXSummary.backfillStatus;
          const requiredVersion = REQUIRED_EXTENSION_VERSION;

          let linkWarning: string | null = null;
          let linkOk: string | null = null;
          if (!diagnostics.bridgeListening) {
            linkWarning = `Local bridge is offline (port ${diagnostics.bridgePort}). Keep Memor.exe running to receive captions.`;
          } else if (!st?.lastExtensionPollAt) {
            linkWarning =
              `Memor Sight has not checked in yet — reload Memor Sight (v${requiredVersion}) in opera://extensions, or open the extension popup and click "Update Missing X Captions".`;
          } else if (!st.extensionVersion) {
            linkWarning =
              `Older Memor Sight detected (no version header). Click "Prepare Extension Files" and reload Memor Sight (v${requiredVersion}) in opera://extensions for automatic caption updates.`;
          } else if (isVersionOlder(st.extensionVersion, requiredVersion)) {
            linkWarning = `Memor Sight v${st.extensionVersion} detected — reload extension to v${requiredVersion} for automatic caption updates and rebuild defaults.`;
          } else {
            linkOk = `Memor Sight v${st.extensionVersion} connected · Last check-in ${new Date(st.lastExtensionPollAt).toLocaleTimeString()}`;
          }

          return (
            <div className="space-y-2">
              {linkWarning && (
                <div
                  role="status"
                  className="px-3 py-2 border border-white bg-neutral-950 font-mono text-[11px] text-white"
                >
                  {linkWarning}
                </div>
              )}
              {!linkWarning && linkOk && (
                <div className="px-3 py-2 border border-neutral-800 bg-neutral-950 font-mono text-[11px] text-neutral-400">
                  {linkOk}
                </div>
              )}
              {st && (st.state === 'queued' || st.state === 'running' || st.state === 'completed' || st.state === 'error') && (
                <div
                  role="status"
                  className={`px-3 py-2 border font-mono text-[11px] space-y-1 ${
                    st.state === 'error'
                      ? 'border-white bg-neutral-950 text-white'
                      : 'border-neutral-800 bg-neutral-950 text-neutral-300'
                  }`}
                >
                  <div>{st.error ? `Error: ${st.error}` : st.message}</div>
                  {(st.totalPosts > 0 || st.updatedRows > 0 || st.skippedPosts > 0) && (
                    <div className="text-neutral-500 tabular-nums">
                      Checked {st.checkedPosts}/{st.totalPosts} · Updated {st.updatedRows} row(s) · Skipped{' '}
                      {st.skippedPosts}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {captionFeedback && (
          <div
            role="status"
            className="px-3 py-2 border border-neutral-800 bg-neutral-950 font-mono text-[11px] text-neutral-300"
          >
            {captionFeedback}
          </div>
        )}
      </section>

      <section className="border border-neutral-800 bg-black p-4 space-y-2">
        <h3 className="text-xs font-medium text-neutral-200">X, Reddit, and GitHub Catch-Up</h3>
        <p className="text-xs text-neutral-400">
          From a signed-in X or Reddit tab, choose Scan my history in Memor Sight. It opens a background tab
          and saves history as it scrolls. You can keep working in other tabs. Start Catch-Up again after
          closing the scan tab to continue from saved progress.
          On GitHub, choose Scan my GitHub stars.
        </p>
      </section>

      <section className="border border-neutral-800 bg-black p-4 space-y-2">
        <h3 className="text-xs font-medium text-neutral-200">Discord</h3>
        <p className="text-xs text-neutral-400">
          Open a Discord channel, DM, or Friends list and choose Scan Open Page in Memor Sight to capture loaded activity from that view.
          Use Search my history to find older messages from your signed-in account, or import your Discord Data Package.
        </p>
        <button
          type="button"
          onClick={() => void openExternalUrl('https://discord.com/channels/@me')}
          className="h-8 px-3 border border-neutral-800 text-xs text-neutral-200 hover:border-white cursor-pointer"
        >
          Open Discord
        </button>
      </section>

      <section className="border border-neutral-800 bg-black p-4 space-y-3">
        <div>
          <h3 className="text-xs font-medium text-neutral-200">Phone Catch-Up Scanner (X &amp; Facebook)</h3>
          <p className="mt-1 text-xs text-neutral-400">
            Run Catch-Up from a signed-in X tab, or open and scroll your Facebook Saved or Activity page with Memor Sight v{REQUIRED_EXTENSION_VERSION}+ enabled to capture actions tapped on your phone. Repeat scans are deduplicated using stable{' '}
            <code className="font-mono text-neutral-300">sync:...</code> keys.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={catchupHandle}
            spellCheck={false}
            aria-label="Your X handle for catch-up links"
            placeholder="@yourhandle"
            onChange={(e) => setCatchupHandle(e.target.value)}
            className="h-8 px-2.5 w-44 border border-neutral-800 bg-black font-mono text-[11px] text-white placeholder:text-neutral-600 focus:border-neutral-500 focus:outline-none"
          />
          {(() => {
            const clean = catchupHandle.trim().replace(/^@+/, '');
            const likesUrl = clean ? `https://x.com/${clean}/likes` : 'https://x.com/home';
            const followingUrl = clean ? `https://x.com/${clean}/following` : 'https://x.com/home';
            return (
              <>
                <button
                  type="button"
                  disabled={!clean}
                  title={clean ? likesUrl : 'Enter your X @handle first'}
                  onClick={() => void openExternalUrl(likesUrl)}
                  className="h-8 px-3 border border-neutral-700 bg-black text-xs text-neutral-200 hover:border-white hover:text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                >
                  Open X Likes
                </button>
                <button
                  type="button"
                  onClick={() => void openExternalUrl('https://x.com/i/bookmarks')}
                  className="h-8 px-3 border border-neutral-700 bg-black text-xs text-neutral-200 hover:border-white hover:text-white cursor-pointer whitespace-nowrap"
                >
                  Open X Bookmarks
                </button>
                <button
                  type="button"
                  disabled={!clean}
                  title={clean ? followingUrl : 'Enter your X @handle first'}
                  onClick={() => void openExternalUrl(followingUrl)}
                  className="h-8 px-3 border border-neutral-700 bg-black text-xs text-neutral-200 hover:border-white hover:text-white disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                >
                  Open X Following
                </button>
                <button
                  type="button"
                  onClick={() => void openExternalUrl('https://www.facebook.com/saved')}
                  className="h-8 px-3 border border-neutral-700 bg-black text-xs text-neutral-200 hover:border-white hover:text-white cursor-pointer whitespace-nowrap"
                >
                  Open Facebook Saved
                </button>
                <button
                  type="button"
                  onClick={() => void openExternalUrl('https://www.facebook.com/allactivity')}
                  className="h-8 px-3 border border-neutral-700 bg-black text-xs text-neutral-200 hover:border-white hover:text-white cursor-pointer whitespace-nowrap"
                >
                  Open Facebook Activity
                </button>
              </>
            );
          })()}
        </div>
      </section>

      <section className="border border-neutral-800 bg-black">
        <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-950 flex items-center justify-between">
          <h3 className="text-xs font-medium text-neutral-200">DOM Selector Diagnostics</h3>
          <span className="font-mono text-[11px] text-neutral-400 uppercase">
            Status: {diagnostics.selectorHealth}
          </span>
        </div>
        <div className="divide-y divide-neutral-900">
          {diagnostics.signals.map((sig) => (
            <div key={sig.signal} className="px-4 py-2.5 flex items-center justify-between gap-4">
              <span className="text-xs text-neutral-300">{sig.signal}</span>
              <span className="font-mono text-[11px] text-neutral-400 tabular-nums">
                {sig.matchedCount} matched · {sig.healthy ? 'OK' : 'Needs Review'}
              </span>
            </div>
          ))}
        </div>
        {diagnostics.warnings.length > 0 && (
          <div className="px-4 py-2.5 border-t border-neutral-800 font-mono text-[11px] text-neutral-500">
            {diagnostics.warnings.join(' · ')}
          </div>
        )}
      </section>
    </div>
  );
}
