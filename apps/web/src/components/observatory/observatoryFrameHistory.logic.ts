import type { EnvironmentId, ObservatoryImagePreviewState } from "@t3tools/contracts";

const DEFAULT_MAX_CLIENT_FRAMES = 32;

export function frameCacheKey(
  environmentId: EnvironmentId,
  image: { readonly index: number; readonly takenAt: string },
  instanceId?: string | undefined,
): string {
  const trimmed = instanceId?.trim();
  const prefix =
    trimmed !== undefined && trimmed !== "" && trimmed !== "default"
      ? `${environmentId}:${trimmed}`
      : environmentId;
  return `${prefix}:${image.index}:${image.takenAt}`;
}

export interface FrameUrlCache {
  readonly peek: (key: string) => string | undefined;
  readonly get: (key: string) => string | undefined;
  readonly set: (key: string, url: string) => void;
  readonly has: (key: string) => boolean;
  readonly clear: () => void;
}

/** Bounded LRU cache mapping frame cache keys to decoded data URLs. */
export function createFrameUrlCache(maxEntries = DEFAULT_MAX_CLIENT_FRAMES): FrameUrlCache {
  const entries = new Map<string, string>();
  return {
    peek: (key) => entries.get(key),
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

export interface FrameSummaryLike {
  readonly targetName?: string | undefined;
  readonly filter?: string | undefined;
  readonly exposureSec: number;
  readonly hfr?: number | undefined;
  readonly stars?: number | undefined;
}

const formatValidHfr = (hfr: number | undefined): string | undefined =>
  hfr !== undefined && Number.isFinite(hfr) && hfr > 0 ? `HFR ${hfr.toFixed(2)}` : undefined;

const formatValidStars = (stars: number | undefined): string | undefined =>
  stars !== undefined && Number.isFinite(stars) && stars >= 0 ? `★ ${stars}` : undefined;

const nonEmptyParts = (parts: ReadonlyArray<string | undefined>): ReadonlyArray<string> =>
  parts.filter((part): part is string => part !== undefined && part !== "");

export function formatFrameDetails(image: FrameSummaryLike): ReadonlyArray<string> {
  return nonEmptyParts([
    image.targetName,
    image.filter,
    `${image.exposureSec} s`,
    formatValidHfr(image.hfr),
    formatValidStars(image.stars),
  ]);
}

export function formatFramePrimaryLabel(image: FrameSummaryLike): string {
  return nonEmptyParts([image.filter, `${image.exposureSec} s`]).join(" · ");
}

export function formatFrameSecondaryDetails(image: FrameSummaryLike): string {
  return nonEmptyParts([
    image.targetName,
    formatValidHfr(image.hfr),
    formatValidStars(image.stars),
  ]).join(" · ");
}

export function encodeReadyHistoryFrames(
  environmentId: EnvironmentId,
  images: ReadonlyArray<{
    readonly index: number;
    readonly takenAt: string;
    readonly previewState?: ObservatoryImagePreviewState | undefined;
  }>,
  instanceId?: string | undefined,
): string {
  return images
    .toReversed()
    .filter((image) => image.previewState === "ready")
    .map((image) => `${image.index}\t${frameCacheKey(environmentId, image, instanceId)}`)
    .join("\n");
}

export function decodeReadyHistoryFrames(
  encoded: string,
): ReadonlyArray<{ readonly index: number; readonly key: string }> {
  if (encoded === "") return [];
  const parsed: Array<{ readonly index: number; readonly key: string }> = [];
  for (const line of encoded.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab <= 0) continue;
    const index = Number(line.slice(0, tab));
    const key = line.slice(tab + 1);
    if (!Number.isInteger(index) || key === "") continue;
    parsed.push({ index, key });
  }
  return parsed;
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
