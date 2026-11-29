import { useSyncExternalStore } from 'react';

import { assets } from '../data/db.ts';
import type { Asset } from '../data/db.ts';

/**
 * The bytes of the images the user imports. They are kept on the device first, so a photo shows at
 * once and offline; a queue then sends each one to the server, and another device fetches the
 * ones it is missing.
 */

interface StoredImage {
  blob: Blob;
  /** False until the server has the bytes. */
  uploaded: boolean;
}

const STORE = 'blobs';
/** Longest side, in pixels. Enough for a full-width photo on a sharp iPad screen. */
const PHOTO_MAX = 2000;
export const STICKER_MAX = 900;
const RETRY_MS = 20_000;

let opening: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('cozycal-images', 1);
    request.addEventListener('upgradeneeded', () => request.result.createObjectStore(STORE));
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () => reject(request.error ?? new Error('open failed')));
  });
  return opening;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.addEventListener('success', () => resolve(request.result));
    request.addEventListener('error', () => reject(request.error ?? new Error('request failed')));
  });
}

async function readStored(id: string): Promise<StoredImage | undefined> {
  const db = await database();
  return done<StoredImage | undefined>(db.transaction(STORE).objectStore(STORE).get(id));
}

async function writeStored(id: string, image: StoredImage): Promise<void> {
  const db = await database();
  await done(db.transaction(STORE, 'readwrite').objectStore(STORE).put(image, id));
}

// ---------- Showing an image ----------

const urls = new Map<string, string>();
const loading = new Set<string>();
const missing = new Set<string>();
const listeners = new Set<() => void>();
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function announce(): void {
  for (const listener of listeners) listener();
}

async function load(id: string): Promise<void> {
  if (urls.has(id) || loading.has(id)) return;
  loading.add(id);
  try {
    let stored = await readStored(id);
    if (!stored) {
      const response = await fetch(`/api/images/${id}`);
      if (!response.ok) throw new Error(`image ${response.status}`);
      stored = { blob: await response.blob(), uploaded: true };
      await writeStored(id, stored);
    }
    urls.set(id, URL.createObjectURL(stored.blob));
    missing.delete(id);
    announce();
  } catch {
    // Not on the server yet, or no network: try again a little later.
    missing.add(id);
    retryTimer ??= setTimeout(() => {
      retryTimer = undefined;
      for (const waiting of missing) void load(waiting);
    }, RETRY_MS);
  } finally {
    loading.delete(id);
  }
}

/** The address to show an imported image, or undefined while it is still being fetched. */
export function useImageUrl(id: string | undefined): string | undefined {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => {
      if (!id) return undefined;
      const url = urls.get(id);
      if (!url) void load(id);
      return url;
    },
  );
}

// ---------- Importing an image ----------

async function decode(file: Blob): Promise<ImageBitmap | HTMLImageElement> {
  try {
    return await createImageBitmap(file);
  } catch {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
}

async function sha256(blob: Blob): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Shrinks an image picked from the photo library and keeps it on the device.
 * Stickers stay PNG to keep their transparent background; photos become JPEG.
 */
export async function importImage(file: Blob, kind: Asset['kind']): Promise<Asset> {
  const source = await decode(file);
  const longest = Math.max(source.width, source.height);
  const scale = Math.min(1, (kind === 'photo' ? PHOTO_MAX : STICKER_MAX) / longest);
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No canvas');
  context.drawImage(source, 0, 0, width, height);
  if ('close' in source) source.close();

  const blob = await new Promise<Blob | null>((resolve) => {
    if (kind === 'photo') canvas.toBlob(resolve, 'image/jpeg', 0.86);
    else canvas.toBlob(resolve, 'image/png');
  });
  if (!blob) throw new Error('Could not encode the image');

  const id = await sha256(blob);
  if (!(await readStored(id))) await writeStored(id, { blob, uploaded: false });
  const existing = assets.get(id);
  if (existing) return existing;

  const asset: Asset = { id, kind, width, height, createdAt: Date.now() };
  assets.insert(asset);
  void uploadPending();
  return asset;
}

// ---------- Sending images to the server ----------

let uploading = false;

/** Sends every image the server does not have yet. Safe to call at any time, signed in or not. */
export async function uploadPending(): Promise<void> {
  if (uploading || !navigator.onLine) return;
  uploading = true;
  try {
    const db = await database();
    const store = db.transaction(STORE).objectStore(STORE);
    const [keys, values] = await Promise.all([
      done(store.getAllKeys()),
      done<StoredImage[]>(store.getAll()),
    ]);
    await Promise.all(
      values.map(async (image, index) => {
        if (image.uploaded) return;
        const id = String(keys[index]);
        const response = await fetch(`/api/images/${id}`, {
          method: 'PUT',
          headers: { 'Content-Type': image.blob.type },
          body: image.blob,
        });
        // Signed out or refused: it stays in the queue for the next call.
        if (response.ok) await writeStored(id, { ...image, uploaded: true });
      }),
    );
  } catch {
    // Offline or interrupted: the next call picks up where this one stopped.
  } finally {
    uploading = false;
  }
}

globalThis.addEventListener('online', () => {
  void uploadPending();
  for (const waiting of missing) void load(waiting);
});
