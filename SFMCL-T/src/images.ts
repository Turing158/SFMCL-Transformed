import { filePathKey as imageKey } from "./gameDirectories";

type ImageSource = string | Blob;
const byteSize = (value: ImageSource) =>
  typeof value === "string" ? value.length * 2 : value.size;

// An icon can appear in the sidebar and several cards. Sharing one URL also
// lets the WebView share its decoded pixels while at least one copy is visible.
const displayed = new WeakMap<Blob, { url: string; users: number }>();
export function retainImage(blob: Blob) {
  let entry = displayed.get(blob);
  if (!entry) {
    entry = { url: URL.createObjectURL(blob), users: 0 };
    displayed.set(blob, entry);
  }
  entry.users++;
  return {
    url: entry.url,
    release() {
      if (--entry.users === 0) {
        displayed.delete(blob);
        URL.revokeObjectURL(entry.url);
      }
    },
  };
}

export function createImageCache<T extends ImageSource = string>(
  maxEntries = 100,
  maxBytes = 24 * 1024 * 1024,
) {
  const values = new Map<string, { value: T; size: number }>();
  const pending = new Map<string, Promise<T>>();
  const versions = new Map<string, number>();
  const listeners = new Map<string, Set<() => void>>();
  let bytes = 0;
  let revision = 0;
  const remove = (key: string) => {
    const entry = values.get(key);
    if (entry) bytes -= entry.size;
    values.delete(key);
  };
  return {
    revision: (path: string) => versions.get(imageKey(path)) ?? 0,
    subscribe(path: string, listener: () => void) {
      const key = imageKey(path);
      const subscribers = listeners.get(key) ?? new Set<() => void>();
      listeners.set(key, subscribers);
      subscribers.add(listener);
      return () => {
        subscribers.delete(listener);
        if (subscribers.size === 0) {
          listeners.delete(key);
          versions.delete(key);
        }
      };
    },
    invalidate(paths: Iterable<string>) {
      const invalid = new Set(Array.from(paths, imageKey));
      invalid.delete("");
      // A path can back both an original texture and a scaled preview.
      const matches = (key: string) =>
        invalid.has(key.slice(0, key.lastIndexOf("\0")));
      for (const key of values.keys()) if (matches(key)) remove(key);
      for (const key of pending.keys()) if (matches(key)) pending.delete(key);
      for (const key of invalid) {
        const subscribers = listeners.get(key);
        if (subscribers) {
          versions.set(key, ++revision);
          subscribers.forEach((listener) => listener());
        }
      }
    },
    load(path: string, fetch: () => Promise<T>, dimension = 0): Promise<T> {
      const key = imageKey(path) + "\0" + dimension;
      const cached = values.get(key);
      if (cached !== undefined) {
        values.delete(key);
        values.set(key, cached);
        return Promise.resolve(cached.value);
      }
      const existing = pending.get(key);
      if (existing) return existing;
      const request = Promise.resolve()
        .then(fetch)
        .then((value) => {
          if (pending.get(key) !== request) return value;
          // Embedded mod icons have no path. Share their scaled blobs across
          // scrolls, charging the original data URL against the same LRU limit.
          const inline = /^data:/i.test(path);
          if (inline && value === path) return value;
          const size = byteSize(value) + (inline ? byteSize(path) : 0);
          if (size <= maxBytes) {
            remove(key);
            values.set(key, { value, size });
            bytes += size;
            while (values.size > maxEntries || bytes > maxBytes) {
              remove(values.keys().next().value!);
            }
          }
          return value;
        })
        .finally(() => {
          if (pending.get(key) === request) pending.delete(key);
        });
      pending.set(key, request);
      return request;
    },
  };
}

const images = createImageCache<ImageSource>();
export const imageRevision = images.revision;
export const subscribeImages = images.subscribe;
export const invalidateImages = images.invalidate;
export const loadImage = images.load;
