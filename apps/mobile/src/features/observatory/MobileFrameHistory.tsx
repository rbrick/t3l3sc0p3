import { getObservatoryImage } from "@t3tools/client-runtime/observatory/status";
import type { EnvironmentId, ObservatoryStatus } from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useState } from "react";
import { Image, Pressable, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { IconButton } from "../../components/ui/IconButton";
import { runMobileObservatoryEffect } from "../../state/observatoryStatus";
import { usePreparedConnection } from "../../state/session";

type ObservatoryImage = NonNullable<ObservatoryStatus["recentImages"]>[number];

const MAX_CACHED_FRAMES = 32;
const QUEUE_POLL_MS = 1_500;

type FrameFetchState =
  | { readonly key: string; readonly type: "loading" }
  | {
      readonly key: string;
      readonly type: "queued" | "processing";
      readonly queuePosition: number;
      readonly queueLength: number;
    }
  | { readonly key: string; readonly type: "failed"; readonly detail: string }
  | { readonly key: string; readonly type: "error" };

function frameKey(image: ObservatoryImage): string {
  return `${image.index}:${image.takenAt}`;
}

function appendCachedFrame(
  prev: ReadonlyMap<string, string>,
  key: string,
  uri: string,
): ReadonlyMap<string, string> {
  const next = new Map(prev);
  next.delete(key);
  next.set(key, uri);
  while (next.size > MAX_CACHED_FRAMES) {
    const oldest = next.keys().next().value;
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  return next;
}

function formatMeta(image: ObservatoryImage): string {
  const parts: string[] = [];
  if (image.targetName) parts.push(image.targetName);
  if (image.filter) parts.push(image.filter);
  parts.push(`${image.exposureSec}s`);
  if (image.hfr !== undefined && image.hfr > 0) parts.push(`HFR ${image.hfr.toFixed(2)}`);
  if (image.stars !== undefined && image.stars >= 0) parts.push(`★ ${image.stars}`);
  return parts.join(" · ");
}

export function MobileFrameHistory({
  environmentId,
  instanceId,
  images,
  active,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly images: ReadonlyArray<ObservatoryImage>;
  readonly active: boolean;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);

  const [cache, setCache] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [selectedIndex, setSelectedIndex] = useState<number | null>(
    () => images[images.length - 1]?.index ?? null,
  );
  const [historyOpen, setHistoryOpen] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);
  const [fetchState, setFetchState] = useState<FrameFetchState | null>(null);

  const selected =
    (selectedIndex !== null ? images.find((image) => image.index === selectedIndex) : undefined) ??
    images[images.length - 1];
  const selectedPosition = selected
    ? images.findIndex((image) => image.index === selected.index)
    : -1;
  const selectedKey = selected ? frameKey(selected) : null;
  const cachedUri = selectedKey ? cache.get(selectedKey) : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetches the selected frame from the rig queue and polls while queued/processing.
  useEffect(() => {
    if (
      !active ||
      prepared._tag === "None" ||
      selected === undefined ||
      selectedKey === null ||
      (cachedUri !== undefined && retryNonce === 0)
    ) {
      return;
    }

    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let manualRetry = retryNonce > 0;

    const loadFrame = () => {
      if (abort.signal.aborted) return;
      setFetchState((prev) =>
        prev?.key === selectedKey && (prev.type === "queued" || prev.type === "processing")
          ? prev
          : { key: selectedKey, type: "loading" },
      );

      const useRetry = manualRetry;
      manualRetry = false;

      void runMobileObservatoryEffect(
        getObservatoryImage(prepared.value, selected.index, {
          instance: instanceId,
          ...(useRetry ? { retry: true } : {}),
        }),
        { signal: abort.signal },
      )
        .then((result) => {
          if (abort.signal.aborted) return;
          if (result.status === "ready") {
            const uri = `data:image/jpeg;base64,${result.jpegBase64}`;
            setCache((prev) => appendCachedFrame(prev, selectedKey, uri));
            setFetchState(null);
            return;
          }
          if (result.status === "failed") {
            setFetchState({ key: selectedKey, type: "failed", detail: result.detail });
            return;
          }
          setFetchState({
            key: selectedKey,
            type: result.status,
            queuePosition: result.queuePosition,
            queueLength: result.queueLength,
          });
          timer = setTimeout(loadFrame, QUEUE_POLL_MS);
        })
        .catch(() => {
          if (!abort.signal.aborted) {
            setFetchState({ key: selectedKey, type: "error" });
          }
        });
    };

    loadFrame();
    return () => {
      abort.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [active, cachedUri, instanceId, prepared, retryNonce, selected, selectedKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Populates cached thumbnails sequentially when the history grid is expanded.
  useEffect(() => {
    if (!active || !historyOpen || prepared._tag === "None") return;
    const missing = [...images]
      .reverse()
      .filter((image) => !cache.has(frameKey(image)) && image.previewState === "ready")
      .slice(0, 9);
    if (missing.length === 0) return;

    const abort = new AbortController();
    void (async () => {
      for (const frame of missing) {
        if (abort.signal.aborted) break;
        const result = await runMobileObservatoryEffect(
          getObservatoryImage(prepared.value, frame.index, { instance: instanceId }),
          { signal: abort.signal },
        ).catch(() => null);
        if (abort.signal.aborted || result?.status !== "ready") continue;
        const key = frameKey(frame);
        const uri = `data:image/jpeg;base64,${result.jpegBase64}`;
        setCache((prev) => appendCachedFrame(prev, key, uri));
      }
    })();
    return () => abort.abort();
  }, [active, cache, historyOpen, images, instanceId, prepared]);

  if (selected === undefined) return null;

  const prevFrame = selectedPosition > 0 ? images[selectedPosition - 1] : undefined;
  const nextFrame =
    selectedPosition >= 0 && selectedPosition < images.length - 1
      ? images[selectedPosition + 1]
      : undefined;
  const statusForSelected = fetchState?.key === selectedKey ? fetchState : null;

  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card p-4">
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-2">
          <SymbolView name="photo" size={16} tintColorClassName="accent-icon" />
          <AppText textRole="headline" className="font-t3-semibold text-foreground">
            <T>Latest image</T>
          </AppText>
        </View>
        <Button
          size="compact"
          tone={historyOpen ? "primary" : "secondary"}
          icon="square.grid.2x2"
          label={gt("History ({count})", { count: images.length })}
          onPress={() => setHistoryOpen((open) => !open)}
        />
      </View>

      <View
        className="items-center justify-center overflow-hidden rounded-xl border border-border"
        style={{ height: 240, backgroundColor: "#09090b" }}
      >
        {cachedUri ? (
          <Image
            source={{ uri: cachedUri }}
            resizeMode="contain"
            style={{ width: "100%", height: "100%" }}
            accessibilityLabel={formatMeta(selected)}
          />
        ) : statusForSelected?.type === "failed" || statusForSelected?.type === "error" ? (
          <View className="items-center gap-3 px-4">
            <AppText textRole="footnote" className="text-center text-white">
              {statusForSelected.type === "failed"
                ? statusForSelected.detail
                : gt("Could not load preview image.")}
            </AppText>
            <Button
              size="compact"
              tone="secondary"
              icon="arrow.clockwise"
              label={gt("Retry")}
              onPress={() => setRetryNonce((n) => n + 1)}
            />
          </View>
        ) : (
          <View className="items-center gap-2 px-4">
            <AppActivityIndicator colorClassName="accent-primary-foreground" />
            <AppText textRole="footnote" className="text-center text-white">
              {statusForSelected?.type === "queued" || statusForSelected?.type === "processing" ? (
                <T>
                  Queued (<Var>{statusForSelected.queuePosition}</Var>/
                  <Var>{statusForSelected.queueLength}</Var>)
                </T>
              ) : (
                <T>Loading preview…</T>
              )}
            </AppText>
          </View>
        )}
      </View>

      <View className="flex-row items-center justify-between gap-2">
        <View className="min-w-0 flex-1">
          <AppText textRole="caption" className="text-foreground-muted" numberOfLines={2}>
            {`${formatMeta(selected)} · ${selectedPosition + 1}/${images.length}`}
          </AppText>
        </View>
        <View className="flex-row items-center gap-1">
          <IconButton
            icon="chevron.left"
            variant="tonal"
            disabled={prevFrame === undefined}
            accessibilityLabel={gt("Previous image")}
            onPress={() => {
              if (prevFrame) setSelectedIndex(prevFrame.index);
            }}
          />
          <IconButton
            icon="chevron.right"
            variant="tonal"
            disabled={nextFrame === undefined}
            accessibilityLabel={gt("Next image")}
            onPress={() => {
              if (nextFrame) setSelectedIndex(nextFrame.index);
            }}
          />
        </View>
      </View>

      {historyOpen ? (
        <View className="flex-row flex-wrap gap-2 pt-1">
          {[...images].reverse().map((frame) => {
            const key = frameKey(frame);
            const thumb = cache.get(key);
            const isSelected = frame.index === selected.index;
            return (
              <Pressable
                key={key}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                accessibilityLabel={formatMeta(frame)}
                onPress={() => setSelectedIndex(frame.index)}
                className={
                  isSelected
                    ? "overflow-hidden rounded-xl border-2 border-primary bg-subtle"
                    : "overflow-hidden rounded-xl border border-border bg-subtle"
                }
                style={{ width: "31.5%" }}
              >
                <View
                  className="items-center justify-center"
                  style={{ height: 64, backgroundColor: "#111113" }}
                >
                  {thumb ? (
                    <Image
                      source={{ uri: thumb }}
                      resizeMode="cover"
                      style={{ width: "100%", height: "100%" }}
                    />
                  ) : (
                    <SymbolView name="photo" size={18} tintColorClassName="accent-icon-muted" />
                  )}
                </View>
                <View className="px-2 py-1.5">
                  <AppText
                    textRole="caption"
                    numberOfLines={1}
                    className="font-t3-medium text-foreground"
                  >
                    {`${frame.filter || frame.imageType} ${frame.exposureSec}s`}
                  </AppText>
                  <AppText textRole="caption" numberOfLines={1} className="text-foreground-muted">
                    {frame.hfr !== undefined && frame.hfr > 0
                      ? `HFR ${frame.hfr.toFixed(2)}`
                      : `#${frame.index + 1}`}
                  </AppText>
                </View>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}
