export type CachedAudioAsset = {
  id: string;
  title: string;
  artist: string;
  fileName: string;
  mimeType: string;
  size: number;
  checksum: string;
  durationSeconds: number | null;
  validUntil?: string | null;
  assetKind?: "music" | "advertisement" | "announcement";
  eventAudioId?: string;
  campaignId?: string;
  announcementScheduleId?: string;
  priority?: number;
  dailyPlayLimit?: number | null;
  playsToday?: number;
  startsAt?: string | null;
  endsAt?: string | null;
  schedule?: { type: string; interval: number | null; time: string | null; weekdays: number[]; operatingStart: string | null; operatingEnd: string | null };
  addedAt: string;
  audio: Blob;
};

const DATABASE = "business-radio-cache";
const VERSION = 2;
const STORE = "audio-assets";
const EVENT_STORE = "playback-events";

export type CachedPlaybackEvent = {
  clientEventId: string;
  deviceId: string;
  audioId: string;
  title: string;
  status: "started" | "completed" | "skipped" | "missed" | "failed";
  startedAt: string;
  completedAt: string | null;
  recordedOffline: boolean;
  eventKind?: "music" | "advertisement" | "announcement";
  campaignId?: string | null;
  announcementScheduleId?: string | null;
  syncedAt: string | null;
  syncError?: string | null;
};

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") return reject(new Error("Local audio storage is not available in this browser."));
    const request = indexedDB.open(DATABASE, VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      if (!db.objectStoreNames.contains(EVENT_STORE)) db.createObjectStore(EVENT_STORE, { keyPath: "clientEventId" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Could not open local audio storage."));
  });
}

export async function getCachedAudioAssets(): Promise<CachedAudioAsset[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, "readonly").objectStore(STORE).getAll();
    request.onerror = () => { db.close(); reject(request.error ?? new Error("Could not read the local audio library.")); };
    request.onsuccess = () => { db.close(); resolve((request.result as CachedAudioAsset[]).sort((a, b) => a.addedAt.localeCompare(b.addedAt))); };
  });
}

function checksum(file: File): Promise<string> {
  return file.arrayBuffer().then((buffer) => crypto.subtle.digest("SHA-256", buffer)).then((digest) =>
    Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")
  );
}

function readDuration(file: File): Promise<number | null> {
  return new Promise((resolve) => {
    const audio = document.createElement("audio");
    const url = URL.createObjectURL(file);
    audio.preload = "metadata";
    audio.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(Number.isFinite(audio.duration) ? Math.round(audio.duration) : null); };
    audio.onerror = () => { URL.revokeObjectURL(url); resolve(null); };
    audio.src = url;
  });
}

export async function saveAudioFiles(files: FileList | File[]): Promise<CachedAudioAsset[]> {
  const accepted = Array.from(files).filter((file) => /\.(mp3|aac|wav|m4a|ogg)$/i.test(file.name) || /^(audio\/mpeg|audio\/aac|audio\/wav|audio\/x-wav|audio\/mp4|audio\/ogg)$/i.test(file.type));
  if (accepted.length !== files.length) throw new Error("Choose MP3, AAC, WAV, M4A or OGG audio files.");
  const assets = await Promise.all(accepted.map(async (file) => ({
    id: crypto.randomUUID(),
    title: file.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "),
    artist: "Local upload",
    fileName: file.name,
    mimeType: file.type || "application/octet-stream",
    size: file.size,
    checksum: await checksum(file),
    durationSeconds: await readDuration(file),
    addedAt: new Date().toISOString(),
    audio: file.slice(0, file.size, file.type || "application/octet-stream"),
  })));
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    for (const asset of assets) transaction.objectStore(STORE).put(asset);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not cache audio files."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Audio caching was interrupted."));
  }).finally(() => db.close());
  return assets;
}

export async function cacheAudioBlob(input: Omit<CachedAudioAsset, "size" | "addedAt">): Promise<CachedAudioAsset> {
  const digest = await crypto.subtle.digest("SHA-256", await input.audio.arrayBuffer());
  const actualChecksum = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  if (actualChecksum.toLowerCase() !== input.checksum.toLowerCase()) throw new Error(`Checksum validation failed for ${input.fileName}.`);
  const asset: CachedAudioAsset = { ...input, size: input.audio.size, addedAt: new Date().toISOString() };
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(asset);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not cache the downloaded track."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Audio caching was interrupted."));
  }).finally(() => db.close());
  return asset;
}

export async function refreshCachedAudioMetadata(asset: CachedAudioAsset, metadata: Omit<CachedAudioAsset, "size" | "addedAt" | "audio">): Promise<CachedAudioAsset> {
  const updated: CachedAudioAsset = { ...asset, ...metadata, size: asset.size, addedAt: asset.addedAt, audio: asset.audio };
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    transaction.objectStore(STORE).put(updated);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not refresh cached audio authorization."));
    transaction.onabort = () => reject(transaction.error ?? new Error("Audio authorization refresh was interrupted."));
  }).finally(() => db.close());
  return updated;
}

export async function deleteCachedAudioAsset(id: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const request = db.transaction(STORE, "readwrite").objectStore(STORE).delete(id);
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error ?? new Error("Could not remove the cached audio file."));
  }).finally(() => db.close());
}

export async function startLocalPlaybackEvent(event: Pick<CachedPlaybackEvent, "deviceId" | "audioId" | "title" | "recordedOffline"> & Partial<Pick<CachedPlaybackEvent, "eventKind" | "campaignId" | "announcementScheduleId">>): Promise<string> {
  const record: CachedPlaybackEvent = {
    ...event,
    clientEventId: crypto.randomUUID(),
    status: "started",
    startedAt: new Date().toISOString(),
    completedAt: null,
    syncedAt: null,
  };
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(EVENT_STORE, "readwrite");
    transaction.objectStore(EVENT_STORE).put(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not save the playback record."));
  }).finally(() => db.close());
  return record.clientEventId;
}

export async function recordMissedAnnouncement(deviceId: string, scheduleId?: string, title = "Hourly time announcement"): Promise<void> {
  const record: CachedPlaybackEvent = {
    clientEventId: crypto.randomUUID(),
    deviceId,
    audioId: "hourly-announcement",
    title,
    status: "missed",
    startedAt: new Date().toISOString(),
    completedAt: null,
    recordedOffline: true,
    eventKind: "announcement",
    announcementScheduleId: scheduleId || null,
    syncedAt: null,
  };
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(EVENT_STORE, "readwrite");
    transaction.objectStore(EVENT_STORE).put(record);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not save the missed announcement record."));
  }).finally(() => db.close());
}

export async function completeLocalPlaybackEvent(clientEventId: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(EVENT_STORE, "readwrite");
    const store = transaction.objectStore(EVENT_STORE);
    const request = store.get(clientEventId);
    request.onsuccess = () => {
      const record = request.result as CachedPlaybackEvent | undefined;
      if (record) store.put({ ...record, status: "completed", completedAt: new Date().toISOString() });
    };
    request.onerror = () => reject(request.error ?? new Error("Could not update the playback record."));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not update the playback record."));
  }).finally(() => db.close());
}

export async function failLocalPlaybackEvent(clientEventId: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(EVENT_STORE, "readwrite");
    const store = transaction.objectStore(EVENT_STORE);
    const request = store.get(clientEventId);
    request.onsuccess = () => {
      const record = request.result as CachedPlaybackEvent | undefined;
      if (record) store.put({ ...record, status: "failed", completedAt: new Date().toISOString() });
    };
    request.onerror = () => reject(request.error ?? new Error("Could not update the playback record."));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not update the playback record."));
  }).finally(() => db.close());
}

export async function skipLocalPlaybackEvent(clientEventId: string): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(EVENT_STORE, "readwrite");
    const store = transaction.objectStore(EVENT_STORE);
    const request = store.get(clientEventId);
    request.onsuccess = () => {
      const record = request.result as CachedPlaybackEvent | undefined;
      if (record) store.put({ ...record, status: "skipped", completedAt: new Date().toISOString() });
    };
    request.onerror = () => reject(request.error ?? new Error("Could not update the playback record."));
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not update the playback record."));
  }).finally(() => db.close());
}

export async function getLocalPlaybackEvents(): Promise<CachedPlaybackEvent[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const request = db.transaction(EVENT_STORE, "readonly").objectStore(EVENT_STORE).getAll();
    request.onerror = () => { db.close(); reject(request.error ?? new Error("Could not read local playback records.")); };
    request.onsuccess = () => { db.close(); resolve((request.result as CachedPlaybackEvent[]).sort((a, b) => b.startedAt.localeCompare(a.startedAt))); };
  });
}

export async function markLocalPlaybackEventsSynced(clientEventIds: string[]): Promise<void> {
  if (!clientEventIds.length) return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(EVENT_STORE, "readwrite");
    const store = transaction.objectStore(EVENT_STORE);
    for (const id of clientEventIds) {
      const request = store.get(id);
      request.onsuccess = () => {
        const record = request.result as CachedPlaybackEvent | undefined;
        if (record) store.put({ ...record, syncedAt: new Date().toISOString(), syncError: null });
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not mark playback records as synchronized."));
  }).finally(() => db.close());
}

export async function markLocalPlaybackEventsRejected(events: Array<{ clientEventId: string; reason: string }>): Promise<void> {
  if (!events.length) return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(EVENT_STORE, "readwrite");
    const store = transaction.objectStore(EVENT_STORE);
    for (const event of events) {
      const request = store.get(event.clientEventId);
      request.onsuccess = () => {
        const record = request.result as CachedPlaybackEvent | undefined;
        if (record && !record.syncedAt) store.put({ ...record, syncError: event.reason.slice(0, 240) });
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not record rejected playback events."));
  }).finally(() => db.close());
}

export async function extendCachedAudioValidity(assetIds: string[], validUntil: string): Promise<void> {
  if (!assetIds.length) return;
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const transaction = db.transaction(STORE, "readwrite");
    const store = transaction.objectStore(STORE);
    for (const id of assetIds) {
      const request = store.get(id);
      request.onsuccess = () => {
        const asset = request.result as CachedAudioAsset | undefined;
        if (asset) store.put({ ...asset, validUntil });
      };
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("Could not refresh the offline playback window."));
  }).finally(() => db.close());
}
