const DB_NAME = 'xal_queue_db';
const DB_VERSION = 2;
const STORE_NAME = 'events';
const HISTORY_RECEIPTS = 'historyReceipts';

let dbPromise = null;

function openQueueDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('capturedAt', 'capturedAt', { unique: false });
        store.createIndex('dedupeKey', 'dedupeKey', { unique: false });
      }
      if (!db.objectStoreNames.contains(HISTORY_RECEIPTS)) {
        const receipts = db.createObjectStore(HISTORY_RECEIPTS, { keyPath: ['scanId', 'key'] });
        receipts.createIndex('scanId', 'scanId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB queue'));
  });
  return dbPromise;
}

// A receipt is durable even after the desktop acknowledges and removes its queued event.
export async function enqueueHistoryBatch(scanId, records) {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction([STORE_NAME, HISTORY_RECEIPTS], 'readwrite');
    const receipts = tx.objectStore(HISTORY_RECEIPTS);
    const queue = tx.objectStore(STORE_NAME);
    let added = 0;
    for (const [key, event] of records) {
      const request = receipts.getKey([scanId, key]);
      request.onsuccess = () => {
        if (request.result !== undefined) return;
        receipts.put({ scanId, key });
        queue.put(event);
        added += 1;
      };
    }
    tx.oncomplete = () => resolve(added);
    tx.onabort = () => reject(tx.error || new Error('Failed to queue the history batch.'));
  });
}

export async function countHistoryRecords(scanId) {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(HISTORY_RECEIPTS).objectStore(HISTORY_RECEIPTS).index('scanId').count(scanId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function clearHistoryRecords(scanId) {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(HISTORY_RECEIPTS, 'readwrite');
    const cursor = tx.objectStore(HISTORY_RECEIPTS).index('scanId').openCursor(scanId);
    cursor.onsuccess = () => {
      if (!cursor.result) return;
      cursor.result.delete();
      cursor.result.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new Error('Failed to clear scan receipts.'));
  });
}

export async function enqueueEvent(event) {
  return enqueueEventsBatch(event ? [event] : []);
}

export async function enqueueEventsBatch(events) {
  if (!Array.isArray(events) || events.length === 0) return 0;
  const valid = events.filter((ev) => ev && typeof ev === 'object' && typeof ev.id === 'string' && ev.id.length > 0);
  if (valid.length === 0) return 0;

  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const ev of valid) {
      store.put(ev);
    }
    tx.oncomplete = () => resolve(valid.length);
    tx.onerror = () => reject(tx.error || new Error('Failed to persist batch to queue'));
  });
}

export async function getPendingBatch(limit = 100) {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('capturedAt');
    const batch = [];
    const req = index.openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (cursor && batch.length < limit) {
        batch.push(cursor.value);
        cursor.continue();
      } else {
        resolve(batch);
      }
    };
    req.onerror = () => reject(req.error || new Error('Failed to read pending batch'));
  });
}

export async function getPendingCount() {
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.count();
    req.onsuccess = () => resolve(req.result || 0);
    req.onerror = () => reject(req.error || new Error('Failed to count pending queue'));
  });
}

export async function acknowledgeEvents(ackIds) {
  if (!Array.isArray(ackIds) || ackIds.length === 0) return 0;
  const db = await openQueueDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    for (const id of ackIds) {
      if (typeof id === 'string' && id.length > 0) {
        store.delete(id);
      }
    }
    tx.oncomplete = () => resolve(ackIds.length);
    tx.onerror = () => reject(tx.error || new Error('Failed to acknowledge queued events'));
  });
}
