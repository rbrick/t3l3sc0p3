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

const imageDetails = (image: ObservatoryImage) =>
  [
    image.targetName,
    image.filter,
    `${image.exposureSec} s`,
    image.hfr === undefined ? null : `HFR ${image.hfr.toFixed(2)}`,
    image.stars === undefined ? null : `★ ${image.stars}`,
  ].filter((part) => part !== null && part !== "");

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
  images,
  imageQueue,
  onQueueProgress,
}: {
  readonly environmentId: EnvironmentId;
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
  const [loadedFrame, setLoadedFrame] = useState<{
    readonly key: string;
    readonly url: string;
  } | null>(null);
  const [fetchStatus, setFetchStatus] = useState<FetchStatus | null>(null);

  const latest = images.at(-1);
  const shown =
    (picked !== null ? images.find((image) => image.index === picked) : undefined) ?? latest;
  const shownIndex = shown?.index ?? null;
  const cacheKey = shown === undefined ? null : frameCacheKey(environmentId, shown);
  const cachedUrl = cacheKey === null ? undefined : frameUrlCache.get(cacheKey);
  const retryNonce =
    retryRequest !== null && retryRequest.key === cacheKey ? retryRequest.nonce : 0;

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
      const options = shouldRetry ? { retry: true } : undefined;
      shouldRetry = false;
      void runEnvironmentSpeech(getObservatoryImage(connection, shownIndex, options), {
        signal: abort.signal,
      })
        .then((result) => {
          if (abort.signal.aborted) return;
          if (result.status === "ready") {
            const url = `data:image/jpeg;base64,${result.jpegBase64}`;
            frameUrlCache.set(cacheKey, url);
            setLoadedFrame({ key: cacheKey, url });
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
  }, [cacheKey, onQueueProgress, prepared, retryNonce, shownIndex]);

  if (shown === undefined || latest === undefined || cacheKey === null) return null;

  const activeUrl = cachedUrl ?? (loadedFrame?.key === cacheKey ? loadedFrame.url : undefined);
  const activeStatus = fetchStatus?.key === cacheKey ? fetchStatus : null;
  const shownPos = images.findIndex((image) => image.index === shown.index);
  const olderIndex = pickAdjacentFrameIndex(images, shown.index, "older");
  const newerIndex = pickAdjacentFrameIndex(images, shown.index, "newer");
  const details = imageDetails(shown);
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

      {images.length > 1 ? (
        <div className="flex gap-1 overflow-x-auto pb-1">
          {images.toReversed().map((image) => {
            const key = frameCacheKey(environmentId, image);
            const state = resolveFramePreviewState(image.previewState, frameUrlCache.has(key));
            return (
              <Button
                key={image.index}
                size="xs"
                variant={image.index === shown.index ? "secondary" : "ghost-muted"}
                aria-pressed={image.index === shown.index}
                title={imageDetails(image).join(" · ")}
                onClick={() => setPicked(image.index === latest.index ? null : image.index)}
              >
                <FrameStateDot state={state} />
                {image.filter || `${image.exposureSec} s`}
                {image.hfr === undefined ? null : ` ${image.hfr.toFixed(1)}`}
              </Button>
            );
          })}
        </div>
      ) : null}

      {historyOpen && images.length > 1 ? (
        <ul className="grid max-h-56 gap-1 overflow-y-auto rounded-md border border-border/60 bg-muted/30 p-1.5 text-xs">
          {images.toReversed().map((image) => {
            const key = frameCacheKey(environmentId, image);
            const state = resolveFramePreviewState(image.previewState, frameUrlCache.has(key));
            const time = formatFrameTime(image.takenAt);
            const selected = image.index === shown.index;
            return (
              <li key={image.index}>
                <button
                  type="button"
                  aria-current={selected ? "true" : undefined}
                  onClick={() => setPicked(image.index === latest.index ? null : image.index)}
                  className={
                    selected
                      ? "flex w-full items-center justify-between gap-2 rounded bg-secondary px-2 py-1 text-left"
                      : "flex w-full items-center justify-between gap-2 rounded px-2 py-1 text-left hover:bg-muted/60"
                  }
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <FrameStateDot state={state} />
                    {time === "" ? null : (
                      <span className="shrink-0 font-mono text-muted-foreground">{time}</span>
                    )}
                    <span className="truncate">{imageDetails(image).join(" · ")}</span>
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    <FrameStateLabel state={state} />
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
