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
let scanLabel = 'Scan Open Page (Catch-Up)';
let showingAutomaticScan = false;
const backfillBtn = document.getElementById('backfillBtn');
const noticeBox = document.getElementById('noticeBox');

function formatDate(iso) {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

async function refreshStatus(automaticOnly = false) {
  const status = await chrome.runtime.sendMessage({ type: 'XAL_GET_STATUS' });
  if (!status) return;

  const version = status.extensionVersion || '1.0.19';
  const scan = status.automaticHistoryScan;
  const isAutomatic = ['x', 'reddit'].includes(scan?.community);
  if (automaticOnly) {
    if (isAutomatic && (scan.running || showingAutomaticScan)) {
      noticeBox.textContent = `${scan.detail} ${scan.found} captured.`;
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
  if (isAutomatic && (scan.running || (scan.community === 'x' ? scanLabel.includes('my X') : scanLabel.includes('Reddit')))) {
    showingAutomaticScan = Boolean(scan.running);
    noticeBox.textContent = `${scan.detail} ${scan.found} captured.`;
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
    const res = await chrome.runtime.sendMessage({ type: 'XAL_SCAN_ACTIVE_TAB', discordScope: scanScope });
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
  backfillBtn.disabled = true;
  backfillBtn.textContent = 'Updating...';
  noticeBox.textContent = 'Checking missing X captions via Memor Sight...';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'XAL_UPDATE_MISSING_X_CAPTIONS' });
    await refreshStatus();
    if (res?.ok) {
      if (res.missingRows === 0 && res.updatedRows === 0) {
        noticeBox.textContent = 'No missing X captions found.';
      } else {
        noticeBox.textContent = `Updated ${res.updatedRows} row(s) across ${res.resolvedPosts} post(s). ${res.remainingPosts} post(s) remaining.`;
      }
    } else if (res?.error) {
      noticeBox.textContent = res.error;
    }
  } finally {
    backfillBtn.disabled = false;
    backfillBtn.textContent = 'Update Missing X Captions';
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
  scanBtn.textContent = scanLabel;
  discordScope.hidden = !onDiscord;
  void historyMessage('XAL_DISCORD_HISTORY_STATUS');
  void refreshStatus();
}).catch(() => {});
window.setInterval(() => {
  if (!historyBusy) void historyMessage('XAL_DISCORD_HISTORY_STATUS');
  void refreshStatus(true).catch(() => {});
}, 1200);
