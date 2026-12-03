const DB_NAME = 'pw-recorder';
const STORE = 'videos';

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

export const saveVideo = (id, blob) => tx('readwrite', (s) => s.put(blob, id));
export const loadVideo = (id) => tx('readonly', (s) => s.get(id));
export const deleteVideo = (id) => tx('readwrite', (s) => s.delete(id));
export const clearVideos = () => tx('readwrite', (s) => s.clear());
