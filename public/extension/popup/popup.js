const browserTag = document.getElementById('browserTag');
const statusVal = document.getElementById('statusVal');
const pendingVal = document.getElementById('pendingVal');
const lastSyncVal = document.getElementById('lastSyncVal');
const portInput = document.getElementById('portInput');
const secretInput = document.getElementById('secretInput');
const saveBtn = document.getElementById('saveBtn');
const syncBtn = document.getElementById('syncBtn');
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

  browserTag.textContent = status.browser || 'chromium';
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
  noticeBox.textContent = status.lastError
    ? `${status.lastError} | ID: ${status.extensionId}`
    : `Extension ID: ${status.extensionId}`;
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

refreshStatus();
