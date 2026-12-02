import { getObservatoryImage } from "@t3tools/client-runtime/observatory/status";
import type {
  EnvironmentId,
  ObservatoryImagePreviewState,
  ObservatoryStatus,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import {
  AlertCircleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ClockIcon,
  HistoryIcon,
  ImageIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import {
  createFrameUrlCache,
  decodeReadyHistoryFrames,
  encodeReadyHistoryFrames,
  formatFrameDetails,
  formatFramePrimaryLabel,
  formatFrameSecondaryDetails,
  formatFrameTime,
  frameCacheKey,
  pickAdjacentFrameIndex,
  resolveFramePreviewState,
} from "./observatoryFrameHistory.logic";

type ObservatoryImage = NonNullable<ObservatoryStatus["recentImages"]>[number];
type ObservatoryImageQueue = ObservatoryStatus["imageQueue"];

const QUEUE_POLL_MS = 1_500;
const frameUrlCache = createFrameUrlCache(32);

type FetchStatus =
  | {
      readonly key: string;
      readonly type: "queued" | "processing";
      readonly queuePosition: number;
      readonly queueLength: number;
    }
  | {
      readonly key: string;
      readonly type: "failed";
      readonly detail: string;
    }
  | {
      readonly key: string;
      readonly type: "error";
    };

const FrameStateDot = ({ state }: { readonly state: ObservatoryImagePreviewState }) => (
  <span
    aria-hidden
    className={
      state === "ready"
        ? "size-1.5 shrink-0 rounded-full bg-success"
        : state === "processing"
          ? "size-1.5 shrink-0 rounded-full bg-warning"
          : state === "failed"
            ? "size-1.5 shrink-0 rounded-full bg-destructive"
            : "size-1.5 shrink-0 rounded-full bg-muted-foreground/40"
    }
  />
);

function FrameStateLabel({ state }: { readonly state: ObservatoryImagePreviewState }) {
  switch (state) {
    case "ready":
      return <T>Ready</T>;
    case "processing":
      return <T>Processing</T>;
    case "queued":
      return <T>Queued</T>;
    case "failed":
      return <T>Failed</T>;
    case "idle":
      return <T>Not loaded</T>;
  }
}

/**
 * Non-blocking frame viewer backed by the rig's single-worker preview queue and a 32-frame
 * client LRU cache, with compact history browsing and manual retry.
 */
export function ObservatoryFrameHistory({
  environmentId,
  instanceId,
  images,
  imageQueue,
  onQueueProgress,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly images: ReadonlyArray<ObservatoryImage>;
  readonly imageQueue?: ObservatoryImageQueue | undefined;
  readonly onQueueProgress?: (() => void) | undefined;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const [picked, setPicked] = useState<number | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [retryRequest, setRetryRequest] = useState<{
    readonly key: string;
    readonly nonce: number;
  } | null>(null);
  const [loadedUrls, setLoadedUrls] = useState<Readonly<Record<string, string>>>({});
  const [fetchStatus, setFetchStatus] = useState<FetchStatus | null>(null);

  const latest = images.at(-1);
  const shown =
    (picked !== null ? images.find((image) => image.index === picked) : undefined) ?? latest;
  const shownIndex = shown?.index ?? null;
  const cacheKey = shown === undefined ? null : frameCacheKey(environmentId, shown, instanceId);
  const cachedUrl =
    cacheKey === null ? undefined : (loadedUrls[cacheKey] ?? frameUrlCache.peek(cacheKey));
  const retryNonce =
    retryRequest !== null && retryRequest.key === cacheKey ? retryRequest.nonce : 0;
  const readyHistoryEncoded = historyOpen
    ? encodeReadyHistoryFrames(environmentId, images, instanceId)
    : "";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Requests the selected frame from the server's non-blocking preview queue and polls while queued or processing.
  useEffect(() => {
    if (
      prepared._tag === "None" ||
      shownIndex === null ||
      cacheKey === null ||
      frameUrlCache.has(cacheKey)
    ) {
      return;
    }
    const connection = prepared.value;
    const abort = new AbortController();
    let pollTimer: number | undefined;
    let shouldRetry = retryNonce > 0;

    const load = () => {
      if (abort.signal.aborted) return;
      const options = {
        ...(shouldRetry ? { retry: true } : {}),
        ...(instanceId ? { instance: instanceId } : {}),
      };
      shouldRetry = false;
      void runEnvironmentSpeech(getObservatoryImage(connection, shownIndex, options), {
        signal: abort.signal,
      })
        .then((result) => {
          if (abort.signal.aborted) return;
          if (result.status === "ready") {
            const url = `data:image/jpeg;base64,${result.jpegBase64}`;
            frameUrlCache.set(cacheKey, url);
            setLoadedUrls((current) =>
              current[cacheKey] === url ? current : { ...current, [cacheKey]: url },
            );
            setFetchStatus(null);
            onQueueProgress?.();
            return;
          }
          if (result.status === "failed") {
            setFetchStatus({ key: cacheKey, type: "failed", detail: result.detail });
            onQueueProgress?.();
            return;
          }
          setFetchStatus({
            key: cacheKey,
            type: result.status,
            queuePosition: result.queuePosition,
            queueLength: result.queueLength,
          });
          pollTimer = window.setTimeout(load, QUEUE_POLL_MS);
        })
        .catch(() => {
          if (!abort.signal.aborted) {
            setFetchStatus({ key: cacheKey, type: "error" });
          }
        });
    };

    load();

    return () => {
      abort.abort();
      if (pollTimer !== undefined) window.clearTimeout(pollTimer);
    };
  }, [cacheKey, instanceId, onQueueProgress, prepared, retryNonce, shownIndex]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Hydrates thumbnails for server-ready frames while the history grid is open without queuing uncached renders.
  useEffect(() => {
    if (prepared._tag === "None" || readyHistoryEncoded === "") return;
    const entries = decodeReadyHistoryFrames(readyHistoryEncoded);
    if (entries.length === 0) return;

    const connection = prepared.value;
    const abort = new AbortController();

    void (async () => {
      for (const entry of entries) {
        if (abort.signal.aborted) break;
        if (frameUrlCache.has(entry.key)) continue;
        try {
          const result = await runEnvironmentSpeech(
            getObservatoryImage(connection, entry.index, { instance: instanceId }),
            {
              signal: abort.signal,
            },
          );
          if (abort.signal.aborted || result.status !== "ready") continue;
          const url = `data:image/jpeg;base64,${result.jpegBase64}`;
          frameUrlCache.set(entry.key, url);
          setLoadedUrls((current) =>
            current[entry.key] === url ? current : { ...current, [entry.key]: url },
          );
        } catch {
          // Ignore transient or aborted thumbnail reads; explicit selection handles retries.
        }
      }
    })();

    return () => {
      abort.abort();
    };
  }, [instanceId, prepared, readyHistoryEncoded]);

  if (shown === undefined || latest === undefined || cacheKey === null) return null;

  const activeUrl = cachedUrl;
  const activeStatus = fetchStatus?.key === cacheKey ? fetchStatus : null;
  const shownPos = images.findIndex((image) => image.index === shown.index);
  const olderIndex = pickAdjacentFrameIndex(images, shown.index, "older");
  const newerIndex = pickAdjacentFrameIndex(images, shown.index, "newer");
  const details = formatFrameDetails(shown);
  const queueBusy =
    imageQueue !== undefined &&
    (imageQueue.processingIndex !== undefined || imageQueue.queuedIndices.length > 0);
  const waitingCount = imageQueue?.queuedIndices.length ?? 0;

  const requestRetry = () => {
    setFetchStatus(null);
    setRetryRequest({ key: cacheKey, nonce: (retryRequest?.nonce ?? 0) + 1 });
  };

  return (
    <div className="grid gap-1.5">
      <figure className="grid gap-1.5">
        <div className="relative aspect-[3/2] overflow-hidden rounded-md bg-black">
          {activeUrl !== undefined ? (
            <img src={activeUrl} alt="" className="size-full object-contain" />
          ) : activeStatus?.type === "failed" ||
            (activeStatus === null && shown.previewState === "failed") ? (
            <div className="flex size-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-white/75">
              <AlertCircleIcon className="size-4 text-destructive" />
              <p className="max-w-xs break-words">
                {activeStatus?.type === "failed"
                  ? activeStatus.detail
                  : gt("Preview failed to render.")}
              </p>
              <Button size="xs" variant="outline" onClick={requestRetry}>
                <RefreshCwIcon className="size-3" />
                <T>Retry</T>
              </Button>
            </div>
          ) : activeStatus?.type === "error" ? (
            <div className="flex size-full flex-col items-center justify-center gap-2 p-4 text-center text-xs text-white/75">
              <AlertCircleIcon className="size-4 text-warning" />
              <p>
                <T>Could not reach the rig for this frame.</T>
              </p>
              <Button size="xs" variant="outline" onClick={requestRetry}>
                <RefreshCwIcon className="size-3" />
                <T>Retry</T>
              </Button>
            </div>
          ) : activeStatus?.type === "queued" ||
            (activeStatus === null && shown.previewState === "queued") ? (
            <div className="flex size-full flex-col items-center justify-center gap-1.5 p-4 text-center text-xs text-white/75">
              <ClockIcon className="size-4" />
              <p>
                {activeStatus?.type === "queued" ? (
                  <T>
                    Queued (<Var>{activeStatus.queuePosition}</Var> of{" "}
                    <Var>{activeStatus.queueLength}</Var>)…
                  </T>
                ) : (
                  <T>Queued for preview…</T>
                )}
              </p>
            </div>
          ) : (
            <div className="flex size-full flex-col items-center justify-center gap-1.5 p-4 text-center text-xs text-white/75">
              <ImageIcon className="size-4" />
              <p>
                <T>Processing preview…</T>
              </p>
            </div>
          )}
        </div>

        <figcaption className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
          <span className="min-w-0 truncate">
            {details.join(" · ")}
            {images.length > 1 && shownPos >= 0 ? ` · ${shownPos + 1}/${images.length}` : null}
          </span>
          {images.length > 1 ? (
            <span className="flex shrink-0 items-center gap-1">
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Older frame")}
                disabled={olderIndex === null}
                onClick={() => {
                  if (olderIndex !== null) setPicked(olderIndex);
                }}
              >
                <ChevronLeftIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Newer frame")}
                disabled={newerIndex === null}
                onClick={() => {
                  if (newerIndex !== null)
                    setPicked(newerIndex === latest.index ? null : newerIndex);
                }}
              >
                <ChevronRightIcon />
              </Button>
              {picked !== null && shown.index !== latest.index ? (
                <Button size="xs" variant="outline" onClick={() => setPicked(null)}>
                  <T>Latest</T>
                </Button>
              ) : null}
              <Button
                size="xs"
                variant={historyOpen ? "secondary" : "ghost-muted"}
                aria-expanded={historyOpen}
                onClick={() => setHistoryOpen(!historyOpen)}
              >
                <HistoryIcon className="size-3" />
                <T>
                  History (<Var>{images.length}</Var>)
                </T>
              </Button>
            </span>
          ) : null}
        </figcaption>
      </figure>

      {queueBusy ? (
        <p className="flex items-center gap-1.5 text-muted-foreground text-xs">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
          {waitingCount > 0 ? (
            <T>
              Queue: processing 1 frame · <Var>{waitingCount}</Var> waiting
            </T>
          ) : (
            <T>Queue: processing 1 frame</T>
          )}
        </p>
      ) : null}

      {historyOpen && images.length > 1 ? (
        <ul className="grid max-h-72 grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-1.5 overflow-y-auto rounded-md border border-border/60 bg-muted/30 p-1.5 text-xs">
          {images.toReversed().map((image) => {
            const key = frameCacheKey(environmentId, image);
            const thumbUrl = loadedUrls[key] ?? frameUrlCache.peek(key);
            const state = resolveFramePreviewState(image.previewState, thumbUrl !== undefined);
            const time = formatFrameTime(image.takenAt);
            const secondary = formatFrameSecondaryDetails(image);
            const selected = image.index === shown.index;
            return (
              <li key={image.index}>
                <button
                  type="button"
                  aria-current={selected ? "true" : undefined}
                  onClick={() => setPicked(image.index === latest.index ? null : image.index)}
                  className={
                    selected
                      ? "flex w-full items-center gap-2 rounded-md border border-ring/50 bg-secondary p-1.5 text-left"
                      : "flex w-full items-center gap-2 rounded-md border border-border/40 bg-background/40 p-1.5 text-left hover:bg-muted/60"
                  }
                >
                  <span className="flex aspect-[3/2] w-16 shrink-0 items-center justify-center overflow-hidden rounded bg-black">
                    {thumbUrl !== undefined ? (
                      <img src={thumbUrl} alt="" className="size-full object-cover" />
                    ) : state === "failed" ? (
                      <AlertCircleIcon className="size-3.5 text-destructive" />
                    ) : state === "queued" ? (
                      <ClockIcon className="size-3.5 text-white/60" />
                    ) : (
                      <ImageIcon className="size-3.5 text-white/50" />
                    )}
                  </span>
                  <span className="grid min-w-0 flex-1 gap-0.5">
                    <span className="flex items-center gap-1.5 font-medium">
                      <FrameStateDot state={state} />
                      <span className="truncate">{formatFramePrimaryLabel(image)}</span>
                    </span>
                    {secondary === "" ? null : (
                      <span className="truncate text-2xs text-muted-foreground">{secondary}</span>
                    )}
                    <span className="flex items-center justify-between gap-1 text-2xs text-muted-foreground">
                      {time === "" ? null : <span className="shrink-0 font-mono">{time}</span>}
                      <span className="truncate">
                        <FrameStateLabel state={state} />
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
