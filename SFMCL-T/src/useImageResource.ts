import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { api } from "./api";
import { imagePreview } from "./imagePreview";
import {
  loadImage,
  imageRevision,
  retainImage,
  subscribeImages,
} from "./images";
import { beginStartupWork } from "./startupReadiness";

export function useImageResource(
  path: string,
  fallback = "",
  proxyRemote = false,
  maxDimension = 0,
) {
  const inline = /^data:/i.test(path);
  const direct =
    !path ||
    (inline && !maxDimension) ||
    path.startsWith("/assets/") ||
    (!proxyRemote && /^https?:/i.test(path));
  // Only file paths can be invalidated by a mutation.
  const cachedPath = direct || inline ? "" : path;
  const subscribe = useCallback(
    (listener: () => void) =>
      cachedPath ? subscribeImages(cachedPath, listener) : () => {},
    [cachedPath],
  );
  const snapshot = useCallback(() => imageRevision(cachedPath), [cachedPath]);
  const revision = useSyncExternalStore(subscribe, snapshot);
  const [resolved, setResolved] = useState<{
    path: string;
    fallback: string;
    revision: number;
    maxDimension: number;
    url: string;
  }>();
  useEffect(() => {
    if (direct) {
      setResolved(undefined);
      return;
    }
    let active = true;
    let release: (() => void) | undefined;
    const done = beginStartupWork();
    const request = loadImage(
      path,
      async () => {
        const source = inline ? path : await api<string>("image", { path });
        return imagePreview(source, maxDimension);
      },
      maxDimension,
    );
    void request
      .catch(() => fallback)
      .then((value) => {
        if (!active || imageRevision(cachedPath) !== revision) return;
        const image =
          typeof value === "string"
            ? { url: value, release: undefined }
            : retainImage(value);
        release = image.release;
        const url = image.url;
        setResolved({ path, fallback, revision, maxDimension, url });
      })
      .finally(done);
    return () => {
      active = false;
      done();
      release?.();
    };
  }, [path, fallback, revision, direct, inline, cachedPath, maxDimension]);
  const current =
    resolved?.path === path &&
    resolved.fallback === fallback &&
    resolved.revision === revision &&
    resolved.maxDimension === maxDimension;
  return {
    url: direct ? path || fallback : current ? resolved.url : fallback,
    ready: direct || current,
    revision,
  };
}
