import { extensionDetailsUrl } from '../content/observerLogic.js';

const browserTag = document.getElementById('browserTag');
const statusVal = document.getElementById('statusVal');
const pendingVal = document.getElementById('pendingVal');
const lastSyncVal = document.getElementById('lastSyncVal');
const portInput = document.getElementById('portInput');
const secretInput = document.getElementById('secretInput');
const saveBtn = document.getElementById('saveBtn');
const syncBtn = document.getElementById('syncBtn');
const discordScope = document.getElementById('discordScope');
const scopeButtons = [...discordScope.querySelectorAll('[data-discord-scope]')];
let scanScope = 'channel';
for (const button of scopeButtons) {
  button.addEventListener('click', () => {
    scanScope = button.dataset.discordScope;
    for (const option of scopeButtons) {
      const selected = option === button;
      option.setAttribute('aria-pressed', String(selected));
      option.classList.toggle('primary', selected);
    }
  });
}
const scanBtn = document.getElementById('scanBtn');
const cancelScanBtn = document.getElementById('cancelScanBtn');
const scopePicker = document.getElementById('historyScopeLabel');
const scopeTrigger = document.getElementById('scopeTrigger');
const scopeValue = document.getElementById('scopeValue');
const scopeOptions = document.getElementById('scopeOptions');
let chosenScope = 'all';
function showScopes(open, focus = false) {
  scopeTrigger.setAttribute('aria-expanded', String(open));
  scopeOptions.hidden = !open;
  if (open) scopeOptions.querySelector('[aria-selected="true"]')?.focus();
  else if (focus) scopeTrigger.focus();
}
scopeTrigger.addEventListener('click', () => showScopes(scopeOptions.hidden));
scopeTrigger.addEventListener('keydown', (event) => {
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); showScopes(true); }
});
scopeOptions.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { event.preventDefault(); showScopes(false, true); return; }
  const options = [...scopeOptions.querySelectorAll('button')];
  const index = options.indexOf(document.activeElement);
  const nav = { ArrowDown: (index + 1) % options.length, ArrowUp: (index + options.length - 1) % options.length,
    Home: 0, End: options.length - 1 };
  if (Object.hasOwn(nav, event.key)) { event.preventDefault(); options[nav[event.key]]?.focus(); }
});
document.addEventListener('pointerdown', (event) => {
  if (!scopePicker.contains(event.target)) showScopes(false);
});
cancelScanBtn.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'XAL_CANCEL_CATCH_UP' });
  await refreshStatus(true);
});
let scanLabel = 'Scan Open Page (Catch-Up)';
let historyPlatform = null;
let captionAction = 'Update missing captions';
let showingAutomaticScan = false;
const backfillBtn = document.getElementById('backfillBtn');
const cancelBackfillBtn = document.getElementById('cancelBackfillBtn');
const captionActions = document.getElementById('captionActions');
const captionStatus = document.getElementById('captionStatus');
const noticeBox = document.getElementById('noticeBox');
const readerStatus = document.getElementById('readerStatus');

document.getElementById('manageExtensionBtn').addEventListener('click', async () => {
  const url = extensionDetailsUrl(navigator.userAgent, chrome.runtime.id);
  try {
    await chrome.tabs.create({ url });
  } catch {
    noticeBox.textContent = `Open ${url} in the address bar to reload Memor Sight.`;
  }
});

function renderCaptionScan({ running, stopping, detail } = {}) {
  captionActions.hidden = backfillBtn.hidden && !running;
  cancelBackfillBtn.hidden = !running;
  cancelBackfillBtn.disabled = Boolean(stopping);
  backfillBtn.disabled = Boolean(running);
  backfillBtn.textContent = running ? 'Updating captions...' : captionAction;
  captionStatus.textContent = detail || '';
  captionStatus.hidden = !detail || (captionActions.hidden && !running);
}

async function refreshReaderStatus() {
  if (!['instagram', 'pinterest', 'imdb'].includes(historyPlatform)) return;
  const status = await chrome.runtime.sendMessage({ type: 'XAL_PERSONAL_HISTORY_TAB_STATUS' }).catch(() => null);
  readerStatus.hidden = false;
  readerStatus.textContent = status
    ? `Page reader active. ${status.clicks} clicks · ${status.recognized} recognized · ${status.queued} queued.${status.latest ? ' ' + status.latest : ''}`
    : 'Page reader unavailable. Refresh this tab and check Memor Sight’s site access.';
}

function formatDate(iso) {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

async function refreshStatus(automaticOnly = false) {
  const status = await chrome.runtime.sendMessage({ type: 'XAL_GET_STATUS', historyPlatform });
  if (!status) return;

  const version = status.extensionVersion || chrome.runtime.getManifest().version;
  renderCaptionScan(status.captionScan);
  const scan = status.automaticHistoryScan;
  const isAutomatic = Boolean(scan?.community);
  cancelScanBtn.hidden = !scan?.running;
  const scanStatus = scan && `${scan.detail} ${scan.found} captured. ${status.pendingCount ?? 0} pending sync.` +
    (status.lastError ? ` ${status.lastError}` : '');
  if (automaticOnly) {
    if (isAutomatic && (scan.running || showingAutomaticScan)) {
      pendingVal.textContent = String(status.pendingCount ?? 0);
      noticeBox.textContent = scanStatus;
    }
    showingAutomaticScan = isAutomatic && Boolean(scan.running);
    return;
  }
  browserTag.textContent = `${status.browser || 'chromium'} · v${version}`;
  statusVal.textContent =
    status.lastSyncStatus === 'connected'
      ? 'Connected'
      : status.lastSyncStatus === 'unpaired'
        ? 'Unpaired'
        : 'Desktop Offline';
  pendingVal.textContent = String(status.pendingCount ?? 0);
  lastSyncVal.textContent = formatDate(status.lastSyncAt);
  portInput.value = String(status.bridgePort || 47832);
  if (status.hasSecret && !secretInput.value) {
    secretInput.placeholder = 'Configured (enter new secret to replace)';
  }
  if (isAutomatic && (scan.running || scanLabel.toLowerCase() === `scan my ${scan.community} history`)) {
    showingAutomaticScan = Boolean(scan.running);
    noticeBox.textContent = scanStatus;
  } else if (status.lastError) {
    noticeBox.textContent = `${status.lastError} | ID: ${status.extensionId}`;
  } else if (status.rebuildCheckpoint?.activePhase && status.rebuildCheckpoint.activePhase !== 'idle') {
    const dest = status.rebuildCheckpoint.destinationHandle ? ` (@${status.rebuildCheckpoint.destinationHandle})` : '';
    noticeBox.textContent = `Account Rebuild: ${status.rebuildCheckpoint.activePhase}${dest} | v${version}`;
  } else if (status.communityScan && (
    (status.communityScan.community === 'github' && scanLabel.includes('GitHub')) ||
    (status.communityScan.community === 'reddit' && scanLabel.includes('Reddit'))
  )) {
    noticeBox.textContent = `${status.communityScan.detail} ${status.communityScan.found} records checked.`;
  } else if (status.lastBackfillStatus?.message) {
    noticeBox.textContent = `${status.lastBackfillStatus.message} | v${version}`;
  } else {
    noticeBox.textContent = `Extension ID: ${status.extensionId} | v${version}`;
  }
}

saveBtn.addEventListener('click', async () => {
  const port = Number(portInput.value) || 47832;
  const secret = secretInput.value.trim();
  const res = await chrome.runtime.sendMessage({
    type: 'XAL_UPDATE_CONFIG',
    bridgePort: port,
    bridgeSecret: secret,
  });
  await refreshStatus();
  if (res?.syncResult?.ok) {
    noticeBox.textContent = 'Paired and synchronized with desktop app.';
  }
});

syncBtn.addEventListener('click', async () => {
  syncBtn.disabled = true;
  syncBtn.textContent = 'Syncing...';
  try {
    await chrome.runtime.sendMessage({ type: 'XAL_SYNC_NOW' });
    await refreshStatus();
  } finally {
    syncBtn.disabled = false;
    syncBtn.textContent = 'Sync Now';
  }
});

scanBtn.addEventListener('click', async () => {
  scanBtn.disabled = true;
  scanBtn.textContent = 'Scanning...';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'XAL_SCAN_ACTIVE_TAB', discordScope: scanScope,
      historyScope: chosenScope });
    await refreshStatus();
    if (res?.ok && !res.automatic) {
      if (res.community) {
        noticeBox.textContent = `${res.detail} ${res.found} records checked${res.syncResult?.ok === false ? ' · queued locally' : ''}.`;
      } else if (res.discord) {
        noticeBox.textContent = res.found
          ? `Checked ${res.found} loaded Discord records.`
          : 'No authored messages or friends found in this Discord view.';
      } else if (res.found > 0) {
        const parts = [];
        if (res.likes > 0) parts.push(`${res.likes} like(s)`);
        if (res.bookmarks > 0) parts.push(`${res.bookmarks} bookmark(s)`);
        if (res.follows > 0) parts.push(`${res.follows} follow(s)`);
        const detail = parts.length > 0 ? parts.join(', ') : `${res.found} item(s)`;
        noticeBox.textContent = `Captured ${detail} and synced.`;
      } else {
        noticeBox.textContent = 'No uncaptured likes, bookmarks, or follows visible on active tab.';
      }
    } else if (res?.error) {
      noticeBox.textContent = res.error;
    }
  } finally {
    scanBtn.disabled = false;
    scanBtn.textContent = scanLabel;
  }
});

backfillBtn.addEventListener('click', async () => {
  renderCaptionScan({ running: true, detail: 'Checking missing captions...' });
  try {
    const res = await chrome.runtime.sendMessage({ type: 'XAL_REPAIR_PLATFORM_CAPTIONS' });
    await refreshStatus();
    if (res?.error) noticeBox.textContent = res.error;
  } catch {
    renderCaptionScan({ detail: 'Memor Sight did not respond.' });
  }
});

cancelBackfillBtn.addEventListener('click', async () => {
  cancelBackfillBtn.disabled = true;
  try {
    await chrome.runtime.sendMessage({ type: 'XAL_CANCEL_CAPTION_SCAN' });
    await refreshStatus(true);
  } catch {
    cancelBackfillBtn.disabled = false;
    noticeBox.textContent = 'Memor Sight did not respond to the stop request.';
  }
});

refreshStatus();

const historyPanel = document.getElementById('discordHistory');
const historyStart = document.getElementById('historyStart');
const historyResume = document.getElementById('historyResume');
const historyStop = document.getElementById('historyStop');
const historyStatus = document.getElementById('historyStatus');
let onDiscord = false;
let historyBusy = false;
let historyError = '';
let historyJob = null;

function renderHistory() {
  historyPanel.hidden = !onDiscord && !historyJob?.active;
  historyStart.hidden = !onDiscord;
  historyStart.disabled = historyBusy || Boolean(historyJob?.active) || scanScope === 'friends';
  historyResume.hidden = !onDiscord || !historyJob || historyJob.active || historyJob.state === 'completed';
  historyResume.disabled = historyBusy || scanScope === 'friends';
  historyStop.hidden = !historyJob?.active;
  historyStop.disabled = historyBusy;
  const jobDetail = historyJob
    ? `@${historyJob.username} · ${historyJob.batches} batches · ${historyJob.queued} records processed · ${historyJob.detail}`
    : '';
  historyStatus.textContent = historyError || jobDetail;
  historyStatus.hidden = !historyStatus.textContent;
}

async function historyMessage(type, resume = false) {
  try {
    const response = await chrome.runtime.sendMessage({ type, scope: scanScope, resume });
    if (response?.error) historyError = response.error;
    else if (response) historyJob = response.job;
  } catch {
    historyError = 'Memor Sight did not respond.';
  }
  renderHistory();
}

async function changeHistory(type, resume = false) {
  historyBusy = true;
  historyError = '';
  renderHistory();
  try {
    await historyMessage(type, resume);
  } finally {
    historyBusy = false;
    renderHistory();
  }
}

historyStart.addEventListener('click', () => {
  if (historyJob && historyJob.state !== 'completed' &&
      !window.confirm('Start a new scan? This replaces the saved scan checkpoint. Archived messages stay in Memor.')) return;
  void changeHistory('XAL_DISCORD_HISTORY_START');
});
historyResume.addEventListener('click', () => void changeHistory('XAL_DISCORD_HISTORY_START', true));
historyStop.addEventListener('click', () => void changeHistory('XAL_DISCORD_HISTORY_STOP'));
for (const button of scopeButtons) button.addEventListener('click', renderHistory);

chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  onDiscord = Boolean(tab?.url?.startsWith('https://discord.com/channels/'));
  if (tab?.url?.startsWith('https://github.com/')) scanLabel = 'Scan my GitHub stars';
  if (/^https:\/\/(?:www\.|old\.)?reddit\.com\//.test(tab?.url || '')) scanLabel = 'Scan my Reddit history';
  if (/^https:\/\/(?:x|twitter)\.com\//.test(tab?.url || '')) scanLabel = 'Scan my X history';
  historyPlatform = globalThis.memorPersonalPlatforms.platformOf(tab?.url);
  const captionPlatform = globalThis.memorPersonalPlatforms.captionPlatform(tab?.url);
  const captionLabel = { x: 'X', instagram: 'Instagram', facebook: 'Facebook', bsky: 'Bluesky', youtube: 'YouTube', reddit: 'Reddit', pinterest: 'Pinterest' }[captionPlatform];
  backfillBtn.hidden = !captionLabel;
  if (captionLabel) {
    captionAction = `Update missing ${captionLabel} captions`;
    backfillBtn.textContent = captionAction;
  }
  const label = { instagram: 'Instagram', pinterest: 'Pinterest', imdb: 'IMDb', spotify: 'Spotify' }[historyPlatform];
  if (label) scanLabel = `Scan my ${label} history`;
  const scopePlatform = historyPlatform || (scanLabel.includes('my X') ? 'x' : scanLabel.includes('Reddit') ? 'reddit' : null);
  const sections = globalThis.memorPersonalPlatforms.historyScopes[scopePlatform];
  if (sections) {
    for (const [value, title] of [['all', 'All history'], ...Object.entries(sections)]) {
      const option = document.createElement('button');
      option.type = 'button';
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', String(chosenScope === value));
      option.textContent = title;
      option.addEventListener('click', () => {
        chosenScope = value;
        scopeValue.textContent = title;
        for (const child of scopeOptions.querySelectorAll('button')) child.setAttribute('aria-selected', String(child === option));
        showScopes(false, true);
      });
      const row = document.createElement('li');
      row.setAttribute('role', 'presentation');
      row.append(option);
      scopeOptions.append(row);
    }
    scopePicker.hidden = false;
  }
  scanBtn.textContent = scanLabel;
  discordScope.hidden = !onDiscord;
  void historyMessage('XAL_DISCORD_HISTORY_STATUS');
  void refreshStatus();
  void refreshReaderStatus();
}).catch(() => {});
window.setInterval(() => {
  if (!historyBusy) void historyMessage('XAL_DISCORD_HISTORY_STATUS');
  void refreshStatus(true).catch(() => {});
  void refreshReaderStatus();
}, 1200);
