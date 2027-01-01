import { useEffect, useMemo, useState } from 'react';
import { desktopBridge, openExternalUrl } from '../desktopBridge';
import { DISCORD_PACING_OPTIONS, readDiscordDelay } from '../lib/discordPreferences';
import { parseRawMeta } from '../lib/activityStore';
import type { ActivityEvent, DiscordManageJob } from '../types/activity';
import { SharpCheckbox } from './SharpCheckbox';
import { SharpSelect } from './SharpSelect';

const BUTTON = 'h-8 border border-neutral-700 px-3 text-xs text-neutral-200 hover:border-white hover:text-white cursor-pointer disabled:opacity-50';
const INPUT = 'border border-neutral-800 bg-black px-2.5 py-2 text-xs text-white placeholder:text-neutral-500';

export function DiscordMessageActions({ events }: { events: ActivityEvent[] }) {
  const [mode, setMode] = useState<'replace' | 'find' | 'delete'>('replace');
  const [open, setOpen] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [find, setFind] = useState('');
  const [replacement, setReplacement] = useState('');
  const [delay, setDelay] = useState(readDiscordDelay);
  const [job, setJob] = useState<DiscordManageJob | null>(null);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const desktop = desktopBridge.isDesktop();
  const eligible = useMemo(() => events.length > 0 && events.every((event) => {
    const action = parseRawMeta(event.rawMeta).discordAction;
    return event.platform === 'discord' && (action === 'message' || action === 'edit');
  }), [events]);
  const selectedKey = events.map((event) => event.id).join('\n');
  const active = job?.state === 'queued' || job?.state === 'running';
  const results = job?.action === 'edit' ? job.results ?? [] : [];
  const failedCount = results.filter((result) => result.status === 'failed').length;

  const retryFailed = async () => {
    if (!job) return;
    setStarting(true);
    setError('');
    try {
      setJob(await desktopBridge.retryFailedDiscordEdits(job.id));
    } catch (err) {
      setError(String(err));
    } finally {
      setStarting(false);
    }
  };

  useEffect(() => { setConfirmed(false); }, [selectedKey, mode, find, replacement]);
  useEffect(() => {
    if (!desktop) return;
    let mounted = true;
    const update = () => desktopBridge.getDiscordManagement()
      .then((value) => { if (mounted) setJob(value); }).catch(() => {});
    void update();
    const timer = active ? window.setInterval(update, 2000) : null;
    return () => { mounted = false; if (timer !== null) window.clearInterval(timer); };
  }, [desktop, active]);

  if (!desktop || (!eligible && !active && !job)) return null;

  const valid = mode === 'delete' || (mode === 'replace' ? Boolean(replacement.trim()) : Boolean(find));
  const start = async () => {
    setStarting(true);
    setError('');
    try {
      const result = await desktopBridge.startDiscordManagement({
        action: mode === 'delete' ? 'delete' : 'edit',
        ids: events.map((event) => event.id),
        find: mode === 'find' ? find : null,
        replacement: mode !== 'delete' ? replacement : null,
        delayMs: Number(delay),
      });
      setJob(result);
      setOpen(false);
      setConfirmed(false);
    } catch (err) {
      setError(String(err));
    } finally {
      setStarting(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-3">
        {eligible && <button type="button" className={BUTTON} onClick={() => setOpen((value) => !value)}>
          {open ? 'Close Discord actions' : 'Edit or delete on Discord'}
        </button>}
        {job && <span role="status" className="font-mono text-[11px] text-neutral-400">
          {job.state} · {job.detail}
        </span>}
        {active && <button type="button" className={BUTTON} onClick={() => {
          void desktopBridge.stopDiscordManagement().then(() => desktopBridge.getDiscordManagement())
            .then(setJob).catch((err) => setError(String(err)));
        }}>Stop Discord job</button>}
      </div>
      {results.length > 0 && (
        <details className="border border-neutral-800 px-3 py-2 text-xs text-neutral-300">
          <summary className="cursor-pointer">
            Batch results · {results.filter((result) => result.status === 'confirmed').length} confirmed · {failedCount} failed
          </summary>
          <ul className="mt-2 max-h-56 overflow-auto divide-y divide-neutral-900">
            {results.map((result) => (
              <li key={result.messageId} className="flex flex-wrap gap-x-3 gap-y-1 py-1.5">
                <button type="button" className="font-mono text-neutral-300 underline underline-offset-2 hover:text-white"
                  onClick={() => void openExternalUrl(result.jumpUrl).catch((err) => setError(String(err)))}>
                  {result.messageId}
                </button>
                <span className="text-neutral-200">{result.status === 'pending' && !active ? 'not attempted' : result.status}</span>
                {result.reason && <span className="text-neutral-400">{result.reason}</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {!active && failedCount > 0 && (
        <button type="button" className={BUTTON} disabled={starting} onClick={() => void retryFailed()}>
          Retry failed edits ({failedCount})
        </button>
      )}
      {eligible && open && (
        <div className="border border-neutral-800 p-3 space-y-3">
          <div className="flex flex-wrap gap-2">
            <SharpSelect
              ariaLabel="Discord message action"
              value={mode}
              options={[
                { value: 'replace', label: 'Replace message text' },
                { value: 'find', label: 'Find and replace' },
                { value: 'delete', label: 'Delete on Discord' },
              ]}
              onChange={setMode}
            />
            <SharpSelect
              ariaLabel="Delay between Discord messages"
              value={delay}
              options={DISCORD_PACING_OPTIONS}
              onChange={setDelay}
            />
          </div>
          {mode === 'find' && <input className={INPUT} aria-label="Find text" placeholder="Find exact text" value={find}
            onChange={(event) => setFind(event.target.value)} />}
          {mode !== 'delete' && <textarea className={`${INPUT} block w-full`} aria-label="Replacement text" placeholder="Replacement text"
            value={replacement} maxLength={2000} onChange={(event) => setReplacement(event.target.value)} />}
          <p className="text-xs text-neutral-400">
            {mode === 'delete'
              ? 'Deleting on Discord is permanent. Memor keeps the archived text.'
              : 'Edits use the current text on Discord and keep earlier versions in Memor.'}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <SharpCheckbox className="text-xs" checked={confirmed} onChange={setConfirmed}
              label={`Apply to ${events.length} selected record${events.length === 1 ? '' : 's'} on Discord`} />
            <button type="button" className={BUTTON} disabled={active || starting || !valid || !confirmed} onClick={() => void start()}>
              {mode === 'delete' ? 'Delete on Discord' : 'Start Discord edits'}
            </button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-neutral-300">{error}</p>}
    </div>
  );
}
