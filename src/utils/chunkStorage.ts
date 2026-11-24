/**
 * Stockage persistant des chunks en IndexedDB avec repli automatique en mémoire
 * pour l'assemblage hors-ligne des fichiers lourds côté navigateur.
 */
const DB_NAME = 'classmesh-p2p-chunks-v1';
const STORE_NAME = 'chunks';

export class ChunkStorage {
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private memoryStore = new Map<string, ArrayBuffer>();

  private keyOf(fileId: string, chunkIndex: number): string {
    return `${fileId}:${chunkIndex}`;
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null);
    }
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve) => {
        try {
          const req = indexedDB.open(DB_NAME, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
              db.createObjectStore(STORE_NAME);
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return this.dbPromise;
  }

  async putChunk(fileId: string, chunkIndex: number, data: ArrayBuffer): Promise<void> {
    const key = this.keyOf(fileId, chunkIndex);
    this.memoryStore.set(key, data);

    const db = await this.openDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).put(data, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async getChunk(fileId: string, chunkIndex: number): Promise<ArrayBuffer | null> {
    const key = this.keyOf(fileId, chunkIndex);
    const inMem = this.memoryStore.get(key);
    if (inMem) return inMem;

    const db = await this.openDb();
    if (!db) return null;

    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const req = tx.objectStore(STORE_NAME).get(key);
        req.onsuccess = () => {
          const val = req.result;
          if (val instanceof ArrayBuffer) {
            this.memoryStore.set(key, val);
            resolve(val);
          } else {
            resolve(null);
          }
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  async hasChunk(fileId: string, chunkIndex: number): Promise<boolean> {
    const chunk = await this.getChunk(fileId, chunkIndex);
    return chunk !== null;
  }

  async assembleBlob(fileId: string, totalChunks: number, mimeType: string): Promise<Blob> {
    const parts: BlobPart[] = [];
    for (let i = 0; i < totalChunks; i++) {
      const buf = await this.getChunk(fileId, i);
      if (!buf) {
        throw new Error(`Chunk manquant (${i + 1}/${totalChunks}) lors de l'assemblage.`);
      }
      parts.push(buf);
    }
    return new Blob(parts, { type: mimeType || 'application/octet-stream' });
  }

  async clearFile(fileId: string, totalChunks: number): Promise<void> {
    for (let i = 0; i < totalChunks; i++) {
      this.memoryStore.delete(this.keyOf(fileId, i));
    }
    const db = await this.openDb();
    if (!db) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        for (let i = 0; i < totalChunks; i++) {
          store.delete(this.keyOf(fileId, i));
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }

  async clearAll(): Promise<void> {
    this.memoryStore.clear();
    const db = await this.openDb();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.objectStore(STORE_NAME).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  }
}
