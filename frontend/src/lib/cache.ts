import type { Video } from './types';

interface Catalog {
  videos: Video[];
  since: string;
}

interface OfflineManifest {
  id: string;
  videoId: string;
  version: string;
  size: number;
  started: number;
  header: Uint8Array;
  complete: boolean;
}

let database: Promise<IDBDatabase> | undefined;

const db = function () {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('videovault', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('data');
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => {
      database = undefined;
      reject(r.error);
    };
  }));
};

const get = async function <T>(key: string): Promise<T | undefined> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const r = database.transaction('data').objectStore('data').get(key);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
};

const put = async function (key: string, value: unknown): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const t = database.transaction('data', 'readwrite');

    t.objectStore('data').put(value, key);

    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
};

const removePrefix = async function (prefix: string): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const t = database.transaction('data', 'readwrite');
    const store = t.objectStore('data');
    if (prefix) store.delete(prefixRange(prefix));
    else store.clear();
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
};

/** One atomic record holds ciphertext and high-water mark. No decrypted title/description is accepted by callers. */
const mergeCatalog = function (previous: Catalog, updates: Video[]): Catalog {
  const map = new Map(previous.videos.filter((video) => !video.deleted).map((video) => [video.videoId, video]));
  let since = previous.since;
  for (const video of updates) {
    if (video.deleted) map.delete(video.videoId);
    else map.set(video.videoId, video);
    if (Date.parse(video.lastModified) > Number(since)) since = String(Date.parse(video.lastModified));
  }
  return { videos: [...map.values()], since };
};

/** Atomically persists the ciphertext catalog and its watermark, and removes thumbnails for received tombstones. */
const saveCatalog = async function (namespace: string, catalog: Catalog, deletedIds: string[], updates?: Video[]): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('data', 'readwrite');
    const store = transaction.objectStore('data');
    store.put(catalog, namespace + 'catalog');
    // Keep a small revision record per ID so each thumbnail write need not deserialize the catalog.
    // Backfill the index once when synchronizing a catalog created by an earlier release.
    const marker = namespace + 'revision-index';
    const indexed = store.get(marker);
    indexed.onsuccess = () => {
      const changed = indexed.result && updates ? updates : catalog.videos;
      for (const { videoId, lastModified, hmac, deleted } of changed) {
        if (!deleted) store.put({ lastModified, hmac }, namespace + 'revision:' + videoId);
      }
      if (!indexed.result) store.put(true, marker);
      for (const videoId of deletedIds) {
        store.delete(namespace + 'thumb:' + videoId);
        store.delete(namespace + 'revision:' + videoId);
      }
    };
    const versions = new Map(catalog.videos.map((video) => [video.videoId, video.hmac]));
    const manifests = store.openCursor(prefixRange(namespace + 'offline:'));
    manifests.onsuccess = () => {
      const cursor = manifests.result;
      if (!cursor) return;
      const manifest: OfflineManifest = cursor.value;
      if (versions.get(manifest.videoId) !== manifest.version || (!manifest.complete && Date.now() - manifest.started > 86400000)) deleteOffline(store, namespace, manifest.videoId);
      cursor.continue();
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
};

/** A late thumbnail response must not recreate a cached thumbnail after deletion or an update. */
const saveThumbnail = async function (namespace: string, videoId: string, version: string, bytes: Blob): Promise<void> {
  const database = await db();
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('data', 'readwrite');
    const store = transaction.objectStore('data');
    const request = store.get(namespace + 'revision:' + videoId);
    request.onsuccess = () => {
      if (request.result?.lastModified === version) {
        store.put({ version, bytes }, namespace + 'thumb:' + videoId);
      }
    };
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
};

const prefixRange = (prefix: string) => IDBKeyRange.bound(prefix, prefix + '\uffff');

const offlineKey = (namespace: string, videoId: string) => namespace + 'offline:' + encodeURIComponent(videoId);

const packetPrefix = (namespace: string, videoId: string) => namespace + 'packets:' + encodeURIComponent(videoId) + ':';

const deleteOffline = function (store: IDBObjectStore, namespace: string, videoId: string) {
  store.delete(prefixRange(packetPrefix(namespace, videoId)));
  store.delete(offlineKey(namespace, videoId));
};

/** Write one ciphertext packet at a time. A different tab or catalog sync may invalidate the writer. */
const writeOffline = async function (namespace: string, manifest: OfflineManifest, update: 'begin' | 'finish' | 'remove' | { index: number; bytes: Uint8Array }) {
  const database = await db();
  return new Promise<void>((resolve, reject) => {
    const transaction = database.transaction('data', 'readwrite');
    const store = transaction.objectStore('data');
    const key = offlineKey(namespace, manifest.videoId);
    if (update === 'begin') {
      const current = store.get(namespace + 'revision:' + manifest.videoId);
      current.onsuccess = () => {
        if (current.result?.hmac !== manifest.version) return transaction.abort();
        deleteOffline(store, namespace, manifest.videoId);
        store.put(manifest, key);
      };
    } else {
      const current = store.get(key);
      current.onsuccess = () => {
        if (current.result?.id !== manifest.id) {
          if (update !== 'remove') transaction.abort();
          return;
        }
        if (update === 'remove') deleteOffline(store, namespace, manifest.videoId);
        else if (update === 'finish') store.put({ ...manifest, complete: true }, key);
        else store.put(update.bytes, packetPrefix(namespace, manifest.videoId) + manifest.id + ':' + update.index);
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error('offline-version'));
  });
};

const offlineManifest = async function (namespace: string, video: Video) {
  const manifest = await get<OfflineManifest>(offlineKey(namespace, video.videoId));
  return manifest?.complete && manifest.version === video.hmac && manifest.videoId === video.videoId ? manifest : undefined;
};

const offlinePacket = async function (namespace: string, manifest: OfflineManifest, index: number) {
  const data = await get<Uint8Array>(packetPrefix(namespace, manifest.videoId) + manifest.id + ':' + index);
  if (!data) throw new Error('offline-packet');
  return data;
};

/** Estimate this account's payload, excluding database overhead and shared application assets. */
const storageSummary = async function (namespace: string) {
  const database = await db();
  const summary = { thumbnails: 0, catalog: 0, videos: [] as OfflineManifest[] };
  return new Promise<typeof summary>((resolve, reject) => {
    const transaction = database.transaction('data');
    const store = transaction.objectStore('data');
    const catalog = store.get(namespace + 'catalog');
    catalog.onsuccess = () => {
      if (catalog.result) summary.catalog = new Blob([JSON.stringify(catalog.result)]).size;
    };
    const videos = store.getAll(prefixRange(namespace + 'offline:'));
    videos.onsuccess = () => {
      summary.videos = videos.result.filter((entry) => entry.complete);
    };
    const thumbs = store.openCursor(prefixRange(namespace + 'thumb:'));
    thumbs.onsuccess = () => {
      if (!thumbs.result) return;
      summary.thumbnails += thumbs.result.value.bytes?.size ?? 0;
      thumbs.result.continue();
    };
    transaction.oncomplete = () => resolve(summary);
    transaction.onabort = () => reject(transaction.error);
  });
};

const emptyCatalog = (): Catalog => ({ videos: [], since: '0' });

export { OfflineManifest, offlineManifest, offlinePacket, writeOffline, storageSummary, get, put, removePrefix, Catalog, mergeCatalog, saveCatalog, saveThumbnail, emptyCatalog };
