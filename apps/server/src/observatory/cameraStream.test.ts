import type * as NodeNet from "node:net";

import { expect, it } from "@effect/vitest";
import {
  decodeObservatoryCameraFrame,
  encodeObservatoryCameraFrame,
  OBSERVATORY_CAMERA_TIMESCALE,
  ObservatoryCameraStreamReady,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import * as NodeWS from "@effect/platform-node/NodeWS";

import { runPierCameraSocket, runRemotePierCameraSocket } from "./cameraStream.ts";

const decodeReady = Schema.decodeUnknownSync(Schema.fromJsonString(ObservatoryCameraStreamReady));

it.effect("sends stream metadata before H.264 access units", () =>
  Effect.gen(function* () {
    const writes: Array<string | Uint8Array | Socket.CloseEvent> = [];
    let connected = false;
    const socket = Socket.make({
      reader: Effect.sync(() => {
        connected = true;
        return { pull: Effect.never, upgrade: Socket.SocketUpgradeError.unsupported };
      }),
      writer: Effect.succeed({
        write: (value) =>
          Effect.sync(() => {
            expect(connected, "WebSocket writes need an acquired reader connection").toBe(true);
            writes.push(value);
          }),
        writeAll: (values) => Effect.sync(() => void writes.push(...values)),
      }),
    });
    yield* runPierCameraSocket(
      socket,
      Effect.succeed({
        codec: "avc1.42C01F",
        units: Stream.make(
          { timestamp: 90_000, keyframe: true, data: Uint8Array.of(0, 0, 0, 1, 0x65) },
          { timestamp: 93_000, keyframe: false, data: Uint8Array.of(0, 0, 0, 1, 0x41) },
        ),
      }),
    );
    expect(decodeReady(writes[0])).toEqual({
      type: "ready",
      version: 1,
      codec: "avc1.42C01F",
      timescale: OBSERVATORY_CAMERA_TIMESCALE,
    });
    expect(decodeObservatoryCameraFrame(writes[1] as Uint8Array)).toMatchObject({
      timestamp: 90_000,
      keyframe: true,
    });
    expect(decodeObservatoryCameraFrame(writes[2] as Uint8Array)).toMatchObject({
      timestamp: 93_000,
      keyframe: false,
    });
  }),
);

it.effect("releases the camera when a viewer disconnects while waiting for video", () =>
  Effect.gen(function* () {
    const waiting = yield* Deferred.make<void>();
    const closed = yield* Deferred.make<void>();
    let released = false;
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Deferred.await(closed).pipe(
          Effect.andThen(
            Effect.fail(
              new Socket.SocketError({ reason: new Socket.SocketCloseError({ code: 1000 }) }),
            ),
          ),
        ),
        upgrade: Socket.SocketUpgradeError.unsupported,
      }),
      writer: Effect.succeed({ write: () => Effect.void, writeAll: () => Effect.void }),
    });
    const serving = yield* runPierCameraSocket(
      socket,
      Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            released = true;
          }),
        );
        yield* Deferred.succeed(waiting, undefined);
        return yield* Effect.never;
      }),
    ).pipe(Effect.scoped, Effect.forkChild);
    yield* Deferred.await(waiting);
    yield* Deferred.succeed(closed, undefined);
    yield* Fiber.join(serving);
    expect(released).toBe(true);
  }),
);

it.effect("bridges metadata and binary frames from a remote rig WebSocket with bearer auth", () =>
  Effect.gen(function* () {
    const wss = new NodeWS.WebSocketServer({ port: 0, host: "127.0.0.1" });
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => new Promise<void>((resolve) => wss.close(() => resolve()))),
    );
    yield* Effect.promise(
      () => new Promise<void>((resolve) => wss.once("listening", () => resolve())),
    );
    const seenAuth: Array<string | undefined> = [];
    wss.on("connection", (ws, req) => {
      seenAuth.push(req.headers.authorization);
      ws.send(
        JSON.stringify({
          type: "ready",
          version: 1,
          codec: "avc1.42C01F",
          timescale: OBSERVATORY_CAMERA_TIMESCALE,
        }),
      );
      ws.send(
        encodeObservatoryCameraFrame({
          timestamp: 90_000,
          keyframe: true,
          data: Uint8Array.of(0, 0, 0, 1, 0x65),
        }),
      );
      ws.close(1000, "done");
    });
    const addr = wss.address() as NodeNet.AddressInfo;

    const writes: Array<string | Uint8Array | Socket.CloseEvent> = [];
    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Effect.never,
        upgrade: Socket.SocketUpgradeError.unsupported,
      }),
      writer: Effect.succeed({
        write: (value) => Effect.sync(() => void writes.push(value)),
        writeAll: (values) => Effect.sync(() => void writes.push(...values)),
      }),
    });

    yield* runRemotePierCameraSocket(socket, {
      url: `ws://127.0.0.1:${addr.port}/ws/observatory/camera`,
      token: "rig-tok",
    });

    expect(seenAuth).toEqual(["Bearer rig-tok"]);
    expect(decodeReady(writes[0])).toEqual({
      type: "ready",
      version: 1,
      codec: "avc1.42C01F",
      timescale: OBSERVATORY_CAMERA_TIMESCALE,
    });
    expect(decodeObservatoryCameraFrame(writes[1] as Uint8Array)).toMatchObject({
      timestamp: 90_000,
      keyframe: true,
    });
  }).pipe(Effect.scoped),
);
