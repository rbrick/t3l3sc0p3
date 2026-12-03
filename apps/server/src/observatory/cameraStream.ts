// @effect-diagnostics nodeBuiltinImport:off -- Bound the native WebSocket buffer for a media route.
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  AuthOrchestrationReadScope,
  encodeObservatoryCameraFrame,
  OBSERVATORY_CAMERA_STREAM_PATH,
  OBSERVATORY_CAMERA_TIMESCALE,
  ObservatoryCameraStreamReady,
  parseRemoteRigTarget,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Socket from "effect/socket/Socket";
import * as NodeWS from "@effect/platform-node/NodeWS";

import { authenticateMediaRequest, failEnvironmentInternal } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as Observatory from "./Observatory.ts";
import * as PierCamera from "./PierCamera.ts";
import { remoteRigWebSocketUrl, resolveRemoteRigFromSettings } from "./RemoteRigProxy.ts";

const MAX_SOCKET_BUFFER_BYTES = 8 * 1024 * 1024;
const encodeReady = Schema.encodeSync(Schema.fromJsonString(ObservatoryCameraStreamReady));

type RemoteCameraFrame =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "binary"; readonly value: Uint8Array }
  | { readonly kind: "close"; readonly code: number; readonly reason: string };

export const runRemotePierCameraSocket = Effect.fn("observatory.runRemotePierCameraSocket")(
  function* (
    socket: Socket.Socket,
    target: { readonly url: string; readonly token: string },
    canWrite: (bytes: number) => boolean = () => true,
  ) {
    const reader = yield* socket.reader;
    const writer = yield* socket.writer;
    const queue = yield* Queue.unbounded<RemoteCameraFrame>();
    const upstream = yield* Effect.acquireRelease(
      Effect.sync(
        () =>
          new NodeWS.WebSocket(target.url, {
            headers: { authorization: `Bearer ${target.token}` },
            perMessageDeflate: false,
          }),
      ),
      (ws) =>
        Effect.sync(() => {
          try {
            ws.terminate();
          } catch {
            // Ignore close errors.
          }
        }),
    );
    upstream.binaryType = "arraybuffer";

    let opened = false;
    const offerSync = (item: RemoteCameraFrame) => Effect.runSync(Queue.offer(queue, item));

    const send = Effect.gen(function* () {
      upstream.on("open", () => {
        opened = true;
      });
      upstream.on("message", (raw, isBinary) => {
        if (isBinary) {
          const chunk =
            raw instanceof ArrayBuffer
              ? new Uint8Array(raw)
              : Array.isArray(raw)
                ? Buffer.concat(raw)
                : new Uint8Array(raw as Buffer);
          offerSync({ kind: "binary", value: chunk });
          return;
        }
        const text = typeof raw === "string" ? raw : raw.toString("utf8");
        offerSync({ kind: "text", value: text });
      });
      upstream.on("close", (code, reason) => {
        if (opened) {
          offerSync({
            kind: "close",
            code: code === 1005 || code === 1006 ? 1000 : code,
            reason: reason.toString("utf8"),
          });
        } else {
          offerSync({ kind: "close", code: 4503, reason: "camera unavailable" });
        }
      });
      upstream.on("error", () => {
        if (!opened) {
          offerSync({ kind: "close", code: 4503, reason: "camera unavailable" });
        }
      });

      while (true) {
        const next = yield* Queue.take(queue);
        if (next.kind === "close") {
          yield* writer.write(new Socket.CloseEvent(next.code, next.reason)).pipe(Effect.ignore);
          break;
        }
        if (next.kind === "text") {
          yield* writer.write(next.value);
          continue;
        }
        if (!canWrite(next.value.byteLength)) {
          yield* writer.write(new Socket.CloseEvent(1009, "camera viewer too slow"));
          break;
        }
        yield* writer.write(next.value);
      }
    });

    return yield* Effect.raceFirst(send, reader.pull.pipe(Effect.forever)).pipe(
      Effect.catchReason("SocketError", "SocketCloseError", () => Effect.void),
    );
  },
);

export const runPierCameraSocket = Effect.fn("observatory.runPierCameraSocket")(function* (
  socket: Socket.Socket,
  acquireFeed: PierCamera.PierCamera["Service"]["watch"],
  canWrite: (bytes: number) => boolean = () => true,
) {
  // The reader establishes the connection even for an outbound-only WebSocket stream.
  const reader = yield* socket.reader;
  const writer = yield* socket.writer;
  const send = Effect.gen(function* () {
    const feed = yield* acquireFeed;
    const ready: ObservatoryCameraStreamReady = {
      type: "ready",
      version: 1,
      ...(feed.codec === undefined ? {} : { codec: feed.codec }),
      timescale: OBSERVATORY_CAMERA_TIMESCALE,
    };
    yield* writer.write(encodeReady(ready));
    yield* feed.units.pipe(
      Stream.map(encodeObservatoryCameraFrame),
      Stream.runForEach((frame) =>
        canWrite(frame.byteLength)
          ? writer.write(frame)
          : writer
              .write(new Socket.CloseEvent(1009, "camera viewer too slow"))
              .pipe(Effect.andThen(Effect.interrupt)),
      ),
    );
  });
  return yield* Effect.raceFirst(send, reader.pull.pipe(Effect.forever)).pipe(
    Effect.catchReason("SocketError", "SocketCloseError", () => Effect.void),
  );
});

export const routeLayer = Layer.unwrap(
  Effect.gen(function* () {
    const observatory = yield* Observatory.Observatory;
    const cameras = yield* PierCamera.PierCamera;
    const sessions = yield* SessionStore.SessionStore;
    return HttpRouter.add(
      "GET",
      OBSERVATORY_CAMERA_STREAM_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* authenticateMediaRequest(AuthOrchestrationReadScope);
        const incoming = NodeHttpServerRequest.toIncomingMessage(request);
        delete incoming.headers["sec-websocket-extensions"];
        const requestUrl = new URL(
          incoming.url ?? OBSERVATORY_CAMERA_STREAM_PATH,
          "http://localhost",
        );
        const instance = requestUrl.searchParams.get("instance") || undefined;
        const settings = yield* observatory.settings.pipe(Effect.option);
        const remote =
          settings._tag === "Some"
            ? resolveRemoteRigFromSettings(settings.value, instance)
            : undefined;
        const missingRemote = remote === undefined && parseRemoteRigTarget(instance) !== undefined;
        const remoteTarget =
          remote === undefined
            ? undefined
            : yield* remoteRigWebSocketUrl(remote.rig, remote.subInstance).pipe(Effect.option);
        const transport = incoming.socket;
        const socket = yield* request.upgrade;
        const canWrite = (bytes: number) =>
          transport.writableLength + bytes + 14 <= MAX_SOCKET_BUFFER_BYTES;
        const activeStream = missingRemote
          ? socket.writer.pipe(
              Effect.flatMap((writer) =>
                writer.write(new Socket.CloseEvent(4404, "unknown remote rig")),
              ),
            )
          : remote !== undefined
            ? remoteTarget === undefined || Option.isNone(remoteTarget)
              ? socket.writer.pipe(
                  Effect.flatMap((writer) =>
                    writer.write(new Socket.CloseEvent(4404, "remote rig not configured")),
                  ),
                )
              : runRemotePierCameraSocket(socket, remoteTarget.value, canWrite)
            : runPierCameraSocket(socket, cameras.watch, canWrite);
        const stream = Effect.scoped(
          activeStream.pipe(
            Effect.onInterrupt(() => Effect.sync(() => transport.destroy())),
            Effect.catchTags({
              ObservatoryDriverError: () =>
                socket.writer.pipe(
                  Effect.flatMap((writer) =>
                    writer.write(new Socket.CloseEvent(4404, "observatory not set up")),
                  ),
                ),
              PierCameraError: () =>
                socket.writer.pipe(
                  Effect.flatMap((writer) =>
                    writer.write(new Socket.CloseEvent(4503, "camera unavailable")),
                  ),
                ),
            }),
            Effect.as(HttpServerResponse.empty()),
          ),
        );
        return yield* Effect.raceFirst(
          stream,
          sessions.awaitInvalidation(session.sessionId).pipe(
            Effect.as(HttpServerResponse.empty()),
            Effect.catchTags({
              SessionCredentialVerificationError: (error) =>
                failEnvironmentInternal("internal_error", error),
            }),
          ),
        );
      }),
    );
  }),
);
