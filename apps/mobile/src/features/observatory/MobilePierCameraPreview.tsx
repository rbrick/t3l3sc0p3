import {
  openObservatoryCameraSocket,
  resolveObservatoryCameraStreamUrl,
} from "@t3tools/client-runtime/observatory/camera";
import { createFmp4Muxer, type Fmp4Output } from "@t3tools/client-runtime/observatory/fmp4";
import { controlObservatoryCameraServer } from "@t3tools/client-runtime/observatory/status";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import type {
  EnvironmentId,
  ObservatoryCameraServerAction,
  ObservatoryCameraServerStatus,
  ObservatoryStatus,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react-native";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { Button } from "../../components/ui/Button";
import { runMobileObservatoryEffect } from "../../state/observatoryStatus";
import { usePreparedConnection } from "../../state/session";
import {
  PIER_CAMERA_BASE_URL,
  buildPierCameraHtml,
  parsePierCameraMessage,
  uint8ArrayToBase64,
} from "./pierCameraHtml";

type StreamState = "connecting" | "streaming" | "unsupported" | "error";

interface EncodedSegment {
  readonly type: "init" | "media";
  readonly codec: string;
  readonly keyframe: boolean;
  readonly b64: string;
}

export function MobilePierCameraPreview({
  environmentId,
  instanceId,
  pierCamera,
  canOperate,
  active,
  onRefreshStatus,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly pierCamera: ObservatoryStatus["pierCamera"];
  readonly canOperate: boolean;
  readonly active: boolean;
  readonly onRefreshStatus: () => void;
}) {
  const gt = useGT();
  const prepared = usePreparedConnection(environmentId);
  const webViewRef = useRef<WebView<object> | null>(null);
  const webViewReadyRef = useRef(false);
  const lastInitRef = useRef<EncodedSegment | null>(null);

  const [watching, setWatching] = useState(() => pierCamera.state === "online");
  const [attempt, setAttempt] = useState(0);
  const streamKey = `${environmentId}:${instanceId ?? "default"}:${attempt}`;
  const [streamReport, setStreamReport] = useState<{
    readonly key: string;
    readonly state: StreamState;
  }>({ key: streamKey, state: "connecting" });
  const [serverControlsOpen, setServerControlsOpen] = useState(false);
  const [serverStatus, setServerStatus] = useState<ObservatoryCameraServerStatus | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);

  const html = useMemo(() => buildPierCameraHtml("#09090b"), []);
  const shouldStream = active && watching && prepared._tag === "Some";
  const streamState: StreamState =
    streamReport.key === streamKey ? streamReport.state : "connecting";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Manages an external camera WebSocket and fMP4 muxer feeding the mounted WebView.
  useEffect(() => {
    if (!shouldStream) return;
    const abort = new AbortController();
    const muxer = createFmp4Muxer();
    let currentCodec = "avc1.42C01F";
    lastInitRef.current = null;
    webViewReadyRef.current = false;

    const injectSegment = (segment: EncodedSegment) => {
      const view = webViewRef.current;
      if (!view || !webViewReadyRef.current) return;
      const script = `window.__t3PushSegment&&window.__t3PushSegment(${JSON.stringify(segment.type)},${JSON.stringify(segment.codec)},${segment.keyframe ? "true" : "false"},${JSON.stringify(segment.b64)});true;`;
      view.injectJavaScript(script);
    };

    const pushOutputs = (outputs: ReadonlyArray<Fmp4Output>) => {
      for (const output of outputs) {
        if (output.type === "init") currentCodec = output.codec;
        const encoded: EncodedSegment = {
          type: output.type,
          codec: output.type === "init" ? output.codec : currentCodec,
          keyframe: output.type === "media" ? output.keyframe : false,
          b64: uint8ArrayToBase64(output.data),
        };
        if (encoded.type === "init") lastInitRef.current = encoded;
        injectSegment(encoded);
      }
    };

    void runMobileObservatoryEffect(
      resolveObservatoryCameraStreamUrl(prepared.value, { instance: instanceId }),
      { signal: abort.signal },
    )
      .then((url) => {
        if (abort.signal.aborted) return;
        openObservatoryCameraSocket({
          url,
          signal: abort.signal,
          onEvent: (event) => {
            if (abort.signal.aborted) return;
            if (event.type === "error") {
              setStreamReport({
                key: streamKey,
                state: event.code === "connection" ? "error" : "unsupported",
              });
            } else if (event.type === "closed") {
              setStreamReport({ key: streamKey, state: "error" });
            } else if (event.type === "frame") {
              pushOutputs(muxer.push(event.value));
            }
          },
        });
      })
      .catch(() => {
        if (!abort.signal.aborted) setStreamReport({ key: streamKey, state: "error" });
      });

    return () => {
      abort.abort();
    };
  }, [instanceId, prepared, shouldStream, streamKey]);

  const runServerAction = (action: ObservatoryCameraServerAction) => {
    if (prepared._tag === "None" || serverBusy) return;
    setServerBusy(true);
    setServerError(null);
    void runMobileObservatoryEffect(
      controlObservatoryCameraServer(prepared.value, action, { instance: instanceId }),
    )
      .then((next) => {
        setServerStatus(next);
        onRefreshStatus();
        if (action === "start" && next.running) {
          setWatching(true);
          setAttempt((n) => n + 1);
        }
      })
      .catch((cause) => {
        setServerError(errorDisplayMessage(cause) ?? String(cause));
      })
      .finally(() => {
        setServerBusy(false);
      });
  };

  const toggleServerControls = () => {
    const nextOpen = !serverControlsOpen;
    setServerControlsOpen(nextOpen);
    if (nextOpen && serverStatus === null && prepared._tag === "Some") {
      runServerAction("status");
    }
  };

  const handleWebViewMessage = (event: WebViewMessageEvent) => {
    const message = parsePierCameraMessage(event.nativeEvent.data);
    if (!message) return;
    if (message.type === "ready") {
      webViewReadyRef.current = true;
      const cachedInit = lastInitRef.current;
      if (cachedInit !== null && webViewRef.current) {
        const script = `window.__t3PushSegment&&window.__t3PushSegment(${JSON.stringify(cachedInit.type)},${JSON.stringify(cachedInit.codec)},false,${JSON.stringify(cachedInit.b64)});true;`;
        webViewRef.current.injectJavaScript(script);
      }
      return;
    }
    setStreamReport({ key: streamKey, state: message.state });
  };

  return (
    <View className="gap-3 rounded-[20px] border border-border bg-card p-4">
      <View className="flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-2">
          <SymbolView name="camera" size={16} tintColorClassName="accent-icon" />
          <AppText textRole="headline" className="font-t3-semibold text-foreground">
            <T>Pier camera</T>
          </AppText>
        </View>
        <View className="flex-row items-center gap-2">
          {canOperate ? (
            <Button
              size="compact"
              tone="secondary"
              icon="server.rack"
              label={gt("Server")}
              onPress={toggleServerControls}
            />
          ) : null}
          <Button
            size="compact"
            tone={watching ? "secondary" : "primary"}
            icon={watching ? "stop.fill" : "play"}
            label={watching ? gt("Stop") : gt("Watch")}
            onPress={() => {
              if (!watching) setAttempt((n) => n + 1);
              setWatching((prev) => !prev);
            }}
          />
        </View>
      </View>

      {serverControlsOpen && canOperate ? (
        <View className="gap-2 rounded-xl border border-border bg-subtle p-3">
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <AppText textRole="footnote" className="flex-1 text-foreground-muted">
              {serverStatus === null
                ? gt("Checking camera server…")
                : serverStatus.running
                  ? gt("Camera server running")
                  : (serverStatus.detail ?? gt("Camera server stopped"))}
            </AppText>
            <View className="flex-row items-center gap-2">
              {serverStatus?.running ? (
                <Button
                  size="compact"
                  tone="danger"
                  disabled={serverBusy}
                  loading={serverBusy}
                  label={gt("Stop server")}
                  onPress={() => runServerAction("stop")}
                />
              ) : (
                <Button
                  size="compact"
                  tone="primary"
                  disabled={serverBusy}
                  loading={serverBusy}
                  label={gt("Start server")}
                  onPress={() => runServerAction("start")}
                />
              )}
            </View>
          </View>
          {serverError ? (
            <AppText textRole="caption" className="text-danger-foreground">
              {serverError}
            </AppText>
          ) : null}
        </View>
      ) : null}

      {watching ? (
        <View
          className="overflow-hidden rounded-xl border border-border"
          style={{ height: 210, backgroundColor: "#09090b" }}
        >
          <WebView<object>
            key={streamKey}
            ref={webViewRef}
            source={{ html, baseUrl: PIER_CAMERA_BASE_URL }}
            originWhitelist={["*"]}
            scrollEnabled={false}
            bounces={false}
            allowsInlineMediaPlayback
            mediaPlaybackRequiresUserAction={false}
            mixedContentMode="always"
            contentInsetAdjustmentBehavior="never"
            setSupportMultipleWindows={false}
            style={{ flex: 1, backgroundColor: "#09090b" }}
            onMessage={handleWebViewMessage}
            onError={() => setStreamReport({ key: streamKey, state: "error" })}
            onHttpError={() => setStreamReport({ key: streamKey, state: "error" })}
            onShouldStartLoadWithRequest={(req) =>
              req.url === "about:blank" || req.url === PIER_CAMERA_BASE_URL
            }
          />
          {streamState !== "streaming" ? (
            <View
              className="absolute inset-0 items-center justify-center gap-3 px-4"
              style={{ backgroundColor: "rgba(9, 9, 11, 0.78)" }}
            >
              {streamState === "connecting" ? (
                <>
                  <AppActivityIndicator colorClassName="accent-primary-foreground" />
                  <AppText textRole="footnote" className="text-center text-white">
                    <T>Connecting to pier camera…</T>
                  </AppText>
                </>
              ) : streamState === "unsupported" ? (
                <AppText textRole="footnote" className="text-center text-white">
                  <T>H.264 MSE playback is unavailable on this WebView.</T>
                </AppText>
              ) : (
                <>
                  <AppText textRole="footnote" className="text-center text-white">
                    {pierCamera.detail ?? gt("Pier camera stream interrupted.")}
                  </AppText>
                  <Button
                    size="compact"
                    tone="secondary"
                    icon="arrow.clockwise"
                    label={gt("Retry")}
                    onPress={() => {
                      webViewReadyRef.current = false;
                      setAttempt((n) => n + 1);
                    }}
                  />
                </>
              )}
            </View>
          ) : null}
        </View>
      ) : (
        <View className="rounded-xl bg-subtle px-3 py-2.5">
          <AppText textRole="footnote" className="text-foreground-muted">
            {pierCamera.state === "online"
              ? gt("Camera is ready. Tap Watch to open the live video feed.")
              : (pierCamera.detail ?? gt("Pier camera is offline."))}
          </AppText>
        </View>
      )}
    </View>
  );
}
