import type { EnvironmentId, ObservatoryImagePreviewState } from "@t3tools/contracts";

const DEFAULT_MAX_CLIENT_FRAMES = 32;

export function frameCacheKey(
  environmentId: EnvironmentId,
  image: { readonly index: number; readonly takenAt: string },
): string {
  return `${environmentId}:${image.index}:${image.takenAt}`;
}

export interface FrameUrlCache {
  readonly get: (key: string) => string | undefined;
  readonly set: (key: string, url: string) => void;
  readonly has: (key: string) => boolean;
  readonly clear: () => void;
}

/** Bounded LRU cache mapping frame cache keys to decoded data URLs. */
export function createFrameUrlCache(maxEntries = DEFAULT_MAX_CLIENT_FRAMES): FrameUrlCache {
  const entries = new Map<string, string>();
  return {
    get: (key) => {
      const value = entries.get(key);
      if (value === undefined) return undefined;
      entries.delete(key);
      entries.set(key, value);
      return value;
    },
    set: (key, url) => {
      entries.delete(key);
      entries.set(key, url);
      while (entries.size > maxEntries) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    has: (key) => entries.has(key),
    clear: () => entries.clear(),
  };
}

const pad2 = (value: number) => String(value).padStart(2, "0");

export function formatFrameTime(takenAt: string): string {
  if (takenAt.trim() === "") return "";
  const parsed = new Date(takenAt);
  if (Number.isNaN(parsed.getTime())) return "";
  return `${pad2(parsed.getHours())}:${pad2(parsed.getMinutes())}:${pad2(parsed.getSeconds())}`;
}

/** `images` is oldest-first; "older" steps toward index 0 and "newer" steps toward the tail. */
export function pickAdjacentFrameIndex(
  images: ReadonlyArray<{ readonly index: number }>,
  currentIndex: number,
  direction: "older" | "newer",
): number | null {
  const pos = images.findIndex((image) => image.index === currentIndex);
  if (pos === -1) return null;
  if (direction === "older") return pos > 0 ? (images[pos - 1]?.index ?? null) : null;
  return pos < images.length - 1 ? (images[pos + 1]?.index ?? null) : null;
}

export function resolveFramePreviewState(
  imageState: ObservatoryImagePreviewState | undefined,
  inClientCache: boolean,
): ObservatoryImagePreviewState {
  if (inClientCache) return "ready";
  return imageState ?? "idle";
}
