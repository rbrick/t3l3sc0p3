import { usePreparedConnection } from "~/state/session";
import {
  openObservatoryCameraSocket,
  resolveObservatoryCameraStreamUrl,
} from "@t3tools/client-runtime/observatory/camera";
import type { EnvironmentId } from "@t3tools/contracts";
import { T } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { createFmp4Muxer, type Fmp4Output } from "@t3tools/client-runtime/observatory/fmp4";

type CameraState = "connecting" | "streaming" | "unsupported" | "error";

/** Older than this behind the live edge, the viewer skips ahead instead of playing catch-up. */
const MAX_LATENCY_SEC = 1;
/** Seconds of video kept behind the playhead; the rest is evicted so the buffer never fills. */
const KEEP_BEHIND_SEC = 10;
/** A queue this long means appends are falling behind; drop to the next keyframe. */
const MAX_QUEUED_SEGMENTS = 90;

// iOS Safari only offers the managed variant.
const MediaSourceType: typeof MediaSource | undefined =
  (globalThis as { ManagedMediaSource?: typeof MediaSource }).ManagedMediaSource ??
  globalThis.MediaSource;

export function ObservatoryCameraPreview({
  environmentId,
  instanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
}) {
  const prepared = usePreparedConnection(environmentId);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<CameraState>(
    MediaSourceType === undefined ? "unsupported" : "connecting",
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A selected remote camera owns an external WebSocket and MediaSource for this mounted viewer.
  useEffect(() => {
    const video = videoRef.current;
    if (prepared._tag === "None" || MediaSourceType === undefined || video === null) return;
    const abort = new AbortController();
    const mediaSource = new MediaSourceType();
    const objectUrl = URL.createObjectURL(mediaSource);
    video.disableRemotePlayback = true;
    video.src = objectUrl;
    const muxer = createFmp4Muxer();
    const queue: Fmp4Output[] = [];
    let sourceBuffer: SourceBuffer | undefined;
    let waitForKeyframe = false;

    const pump = () => {
      if (abort.signal.aborted || mediaSource.readyState !== "open") return;
      if (sourceBuffer === undefined) {
        const init = queue.find((output) => output.type === "init");
        if (init?.type !== "init") return;
        const mime = `video/mp4; codecs="${init.codec}"`;
        if (!MediaSourceType.isTypeSupported(mime)) {
          setState("unsupported");
          abort.abort();
          return;
        }
        sourceBuffer = mediaSource.addSourceBuffer(mime);
        sourceBuffer.mode = "segments";
        sourceBuffer.addEventListener("updateend", pump, { signal: abort.signal });
        sourceBuffer.addEventListener("error", () => setState("error"), { signal: abort.signal });
      }
      if (sourceBuffer.updating) return;
      const { buffered } = sourceBuffer;
      if (buffered.length > 0) {
        const end = buffered.end(buffered.length - 1);
        if (end - video.currentTime > MAX_LATENCY_SEC) video.currentTime = end - 0.1;
        if (video.currentTime - buffered.start(0) > KEEP_BEHIND_SEC * 2) {
          sourceBuffer.remove(buffered.start(0), video.currentTime - KEEP_BEHIND_SEC);
          return;
        }
      }
      const next = queue.shift();
      if (next !== undefined) sourceBuffer.appendBuffer(next.data);
    };

    const enqueue = (outputs: ReadonlyArray<Fmp4Output>) => {
      for (const output of outputs) {
        if (output.type === "media") {
          if (waitForKeyframe && !output.keyframe) continue;
          waitForKeyframe = false;
          if (queue.length >= MAX_QUEUED_SEGMENTS) {
            queue.splice(0, queue.length, ...queue.filter((queued) => queued.type === "init"));
            waitForKeyframe = !output.keyframe;
            if (waitForKeyframe) continue;
          }
        }
        queue.push(output);
      }
      pump();
    };

    mediaSource.addEventListener("sourceopen", pump, { signal: abort.signal });
    // Autoplay is not guaranteed to fire "playing", so drop the overlay at the first frame
    // and start playback explicitly.
    video.addEventListener("loadeddata", () => setState("streaming"), { signal: abort.signal });
    video.addEventListener("canplay", () => void video.play().catch(() => undefined), {
      signal: abort.signal,
    });
    void runEnvironmentSpeech(
      resolveObservatoryCameraStreamUrl(prepared.value, { instance: instanceId }),
      {
        signal: abort.signal,
      },
    )
      .then((url) => {
        if (abort.signal.aborted) return;
        openObservatoryCameraSocket({
          url,
          signal: abort.signal,
          onEvent: (event) => {
            if (event.type === "error") {
              setState(event.code === "connection" ? "error" : "unsupported");
              return;
            }
            if (event.type === "closed") {
              if (!abort.signal.aborted && event.code !== 1000) setState("error");
              return;
            }
            if (event.type === "ready") {
              // The server names the codec from the camera's SPS; only H.264 is packaged here.
              if (event.value.codec !== undefined && !event.value.codec.startsWith("avc1.")) {
                setState("unsupported");
                abort.abort();
              }
              return;
            }
            enqueue(muxer.push(event.value));
          },
        });
      })
      .catch(() => {
        if (!abort.signal.aborted) setState("error");
      });
    return () => {
      abort.abort();
      video.removeAttribute("src");
      video.load();
      URL.revokeObjectURL(objectUrl);
    };
  }, [instanceId, prepared]);

  return (
    <div className="relative aspect-video overflow-hidden rounded-lg border border-border/60 bg-black">
      <video ref={videoRef} className="size-full object-contain" autoPlay muted playsInline />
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
