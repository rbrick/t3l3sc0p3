import {
  decodeObservatoryCameraFrame,
  OBSERVATORY_CAMERA_STREAM_PATH,
  ObservatoryCameraStreamReady,
  type ObservatoryCameraFrame,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type { HttpClient } from "effect/http";

import type { PreparedConnection } from "../connection/model.ts";
import { environmentEndpointUrl } from "../environment/endpoint.ts";
import type { RemoteEnvironmentRequestError } from "../rpc/http.ts";
import { mintMediaTicket } from "../state/deviceHubAccess.ts";

const decodeReady = Schema.decodeUnknownSync(Schema.fromJsonString(ObservatoryCameraStreamReady));

export const observatoryCameraStreamUrl = (input: {
  readonly httpBaseUrl: string;
  readonly ticket?: string;
  readonly instance?: string | undefined;
}) => {
  const url = new URL(environmentEndpointUrl(input.httpBaseUrl, OBSERVATORY_CAMERA_STREAM_PATH));
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (input.ticket !== undefined) url.searchParams.set("wsTicket", input.ticket);
  if (input.instance !== undefined && input.instance !== "") {
    url.searchParams.set("instance", input.instance);
  }
  return url.toString();
};

export const resolveObservatoryCameraStreamUrl = Effect.fn(
  "clientRuntime.observatory.resolveCameraStreamUrl",
)(function* (
  prepared: PreparedConnection,
  options?: { readonly instance?: string | undefined },
): Effect.fn.Return<string, RemoteEnvironmentRequestError, HttpClient.HttpClient> {
  const ticket = prepared.httpAuthorization === null ? undefined : yield* mintMediaTicket(prepared);
  return observatoryCameraStreamUrl({
    httpBaseUrl: prepared.httpBaseUrl,
    ...(ticket === undefined ? {} : { ticket: Redacted.value(ticket.ticket) }),
    ...(options?.instance ? { instance: options.instance } : {}),
  });
});

export type ObservatoryCameraSocketEvent =
  | { readonly type: "ready"; readonly value: ObservatoryCameraStreamReady }
  | { readonly type: "frame"; readonly value: ObservatoryCameraFrame }
  | { readonly type: "error"; readonly code: "connection" | "metadata" | "frame" }
  | { readonly type: "closed"; readonly code: number };

export const openObservatoryCameraSocket = (input: {
  readonly url: string;
  readonly signal: AbortSignal;
  readonly onEvent: (event: ObservatoryCameraSocketEvent) => void;
  readonly createSocket?: (url: string) => WebSocket;
}) => {
  const socket = (input.createSocket ?? ((url) => new WebSocket(url)))(input.url);
  socket.binaryType = "arraybuffer";
  socket.addEventListener("message", ({ data }) => {
    if (typeof data === "string") {
      try {
        input.onEvent({ type: "ready", value: decodeReady(data) });
      } catch {
        input.onEvent({ type: "error", code: "metadata" });
        socket.close(1002, "invalid metadata");
      }
      return;
    }
    if (!(data instanceof ArrayBuffer)) return;
    const frame = decodeObservatoryCameraFrame(new Uint8Array(data));
    if (frame === undefined) {
      input.onEvent({ type: "error", code: "frame" });
      socket.close(1002, "invalid frame");
      return;
    }
    input.onEvent({ type: "frame", value: frame });
  });
  socket.addEventListener("error", () => input.onEvent({ type: "error", code: "connection" }));
  socket.addEventListener("close", ({ code }) => input.onEvent({ type: "closed", code }));
  const close = () => socket.close(1000, "viewer closed");
  input.signal.addEventListener("abort", close, { once: true });
  if (input.signal.aborted) close();
  return socket;
};
