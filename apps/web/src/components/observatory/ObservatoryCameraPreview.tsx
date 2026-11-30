import { usePreparedConnection } from "~/state/session";
import {
  openObservatoryCameraSocket,
  resolveObservatoryCameraStreamUrl,
} from "@t3tools/client-runtime/observatory/camera";
import { OBSERVATORY_CAMERA_TIMESCALE, type EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";

type CameraState = "connecting" | "streaming" | "unsupported" | "error";

const errorState = (code: "connection" | "metadata" | "frame"): CameraState =>
  code === "connection" ? "error" : "unsupported";

export function ObservatoryCameraPreview({
  environmentId,
  rigId,
}: {
  readonly environmentId: EnvironmentId;
  readonly rigId: string;
}) {
  const prepared = usePreparedConnection(environmentId);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const supported = typeof VideoDecoder !== "undefined" && typeof EncodedVideoChunk !== "undefined";
  const [state, setState] = useState<CameraState>(supported ? "connecting" : "unsupported");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A selected remote camera owns an external WebSocket and WebCodecs decoder for this mounted viewer.
  useEffect(() => {
    if (prepared._tag === "None") return;
    if (!supported) return;
    const abort = new AbortController();
    let decoder: VideoDecoder | undefined;
    let firstTimestamp: number | undefined;
    let previousTimestamp: number | undefined;
    let wrapOffset = 0;
    const timestampMicros = (timestamp: number) => {
      if (
        previousTimestamp !== undefined &&
        previousTimestamp > 0xc0000000 &&
        timestamp < 0x40000000
      ) {
        wrapOffset += 0x1_0000_0000;
      }
      previousTimestamp = timestamp;
      const extended = wrapOffset + timestamp;
      firstTimestamp ??= extended;
      return Math.round(((extended - firstTimestamp) * 1_000_000) / OBSERVATORY_CAMERA_TIMESCALE);
    };
    void runEnvironmentSpeech(resolveObservatoryCameraStreamUrl(prepared.value, rigId), {
      signal: abort.signal,
    })
      .then((url) => {
        if (abort.signal.aborted) return;
        openObservatoryCameraSocket({
          url,
          signal: abort.signal,
          onEvent: (event) => {
            if (event.type === "error") {
              setState(errorState(event.code));
              return;
            }
            if (event.type === "closed") {
              if (!abort.signal.aborted && event.code !== 1000) setState("error");
              return;
            }
            if (event.type === "ready") {
              if (event.value.codec === undefined) {
                setState("unsupported");
                return;
              }
              decoder = new VideoDecoder({
                output: (frame) => {
                  const canvas = canvasRef.current;
                  if (canvas) {
                    if (canvas.width !== frame.displayWidth) canvas.width = frame.displayWidth;
                    if (canvas.height !== frame.displayHeight) canvas.height = frame.displayHeight;
                    canvas.getContext("2d")?.drawImage(frame, 0, 0);
                    setState("streaming");
                  }
                  frame.close();
                },
                error: () => setState("error"),
              });
              decoder.configure({ codec: event.value.codec, optimizeForLatency: true });
              return;
            }
            if (decoder?.state !== "configured") return;
            decoder.decode(
              new EncodedVideoChunk({
                type: event.value.keyframe ? "key" : "delta",
                timestamp: timestampMicros(event.value.timestamp),
                data: event.value.data,
              }),
            );
          },
        });
      })
      .catch(() => {
        if (!abort.signal.aborted) setState("error");
      });
    return () => {
      abort.abort();
      if (decoder?.state !== "closed") decoder?.close();
    };
  }, [prepared, rigId, supported]);

  return (
    <div className="relative aspect-video overflow-hidden rounded-lg border border-border/60 bg-black">
      <canvas ref={canvasRef} className="size-full object-contain" />
      {state !== "streaming" ? (
        <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-white/75 text-sm">
          {state === "connecting" ? (
            <T>Connecting to pier camera…</T>
          ) : state === "unsupported" ? (
            <T>This browser cannot decode the pier camera stream.</T>
          ) : (
            <T>The pier camera is unavailable.</T>
          )}
        </div>
      ) : null}
    </div>
  );
}
