import type { SavedStampRecord } from '../types';

const DB_NAME = 'jiddah-stamp-db';
const DB_VERSION = 1;
const STORE_NAME = 'stamps';
const ACTIVE_KEY = 'active';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Could not open local stamp storage.'));
  });
}

export async function getSavedStamp(): Promise<SavedStampRecord | null> {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(ACTIVE_KEY);
      req.onsuccess = () => resolve((req.result as SavedStampRecord | undefined) ?? null);
      req.onerror = () => reject(req.error ?? new Error('Could not read saved stamp.'));
    });
  } finally {
    db.close();
  }
}

export async function saveStamp(record: SavedStampRecord): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.put({ ...record, id: ACTIVE_KEY });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Could not save stamp to device.'));
    });
  } finally {
    db.close();
  }
}

export async function removeStamp(): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      store.delete(ACTIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('Could not remove saved stamp.'));
    });
  } finally {
    db.close();
  }
}
