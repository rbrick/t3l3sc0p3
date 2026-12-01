// @effect-diagnostics nodeBuiltinImport:off -- Bound the native WebSocket buffer for a media route.
import * as NodeHttpServerRequest from "@effect/platform-node/NodeHttpServerRequest";
import {
  AuthOrchestrationReadScope,
  encodeObservatoryCameraFrame,
  OBSERVATORY_CAMERA_STREAM_PATH,
  OBSERVATORY_CAMERA_TIMESCALE,
  ObservatoryCameraStreamReady,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Socket from "effect/socket/Socket";

import { authenticateMediaRequest, failEnvironmentInternal } from "../auth/http.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as PierCamera from "./PierCamera.ts";

const MAX_SOCKET_BUFFER_BYTES = 8 * 1024 * 1024;
const encodeReady = Schema.encodeSync(Schema.fromJsonString(ObservatoryCameraStreamReady));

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
        const transport = incoming.socket;
        const socket = yield* request.upgrade;
        const stream = Effect.scoped(
          runPierCameraSocket(
            socket,
            cameras.watch,
            (bytes) => transport.writableLength + bytes + 14 <= MAX_SOCKET_BUFFER_BYTES,
          ).pipe(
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
