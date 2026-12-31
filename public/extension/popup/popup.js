const browserTag = document.getElementById('browserTag');
const statusVal = document.getElementById('statusVal');
const pendingVal = document.getElementById('pendingVal');
const lastSyncVal = document.getElementById('lastSyncVal');
const portInput = document.getElementById('portInput');
const secretInput = document.getElementById('secretInput');
const saveBtn = document.getElementById('saveBtn');
const syncBtn = document.getElementById('syncBtn');
const scanBtn = document.getElementById('scanBtn');
const backfillBtn = document.getElementById('backfillBtn');
const noticeBox = document.getElementById('noticeBox');

function formatDate(iso) {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString();
}

async function refreshStatus() {
  const status = await chrome.runtime.sendMessage({ type: 'XAL_GET_STATUS' });
  if (!status) return;

  const version = status.extensionVersion || '1.0.7';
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
  if (status.lastError) {
    noticeBox.textContent = `${status.lastError} | ID: ${status.extensionId}`;
  } else if (status.rebuildCheckpoint?.activePhase && status.rebuildCheckpoint.activePhase !== 'idle') {
    const dest = status.rebuildCheckpoint.destinationHandle ? ` (@${status.rebuildCheckpoint.destinationHandle})` : '';
    noticeBox.textContent = `Account Rebuild: ${status.rebuildCheckpoint.activePhase}${dest} | v${version}`;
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
    const res = await chrome.runtime.sendMessage({ type: 'XAL_SCAN_ACTIVE_TAB' });
    await refreshStatus();
    if (res?.ok) {
      if (res.found > 0) {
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
    scanBtn.textContent = 'Scan Open Page (Catch-Up)';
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
