const DB_NAME = 'pw-recorder';
const STORE = 'videos';
const KEY = 'latest';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}

export const saveVideo = (blob) => tx('readwrite', (s) => s.put(blob, KEY));
export const loadVideo = () => tx('readonly', (s) => s.get(KEY));
export const deleteVideo = () => tx('readwrite', (s) => s.delete(KEY));
