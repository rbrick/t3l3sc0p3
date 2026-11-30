import { expect, it } from "@effect/vitest";
import {
  decodeObservatoryCameraFrame,
  OBSERVATORY_CAMERA_TIMESCALE,
  ObservatoryCameraStreamReady,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";

import { runPierCameraSocket } from "./cameraStream.ts";

const decodeReady = Schema.decodeUnknownSync(Schema.fromJsonString(ObservatoryCameraStreamReady));

it.effect("sends stream metadata before H.264 access units", () =>
  Effect.gen(function* () {
    const writes: Array<string | Uint8Array | Socket.CloseEvent> = [];
    const socket = Socket.make({
      reader: Effect.die("unused"),
      writer: Effect.succeed({
        write: (value) => Effect.sync(() => void writes.push(value)),
        writeAll: (values) => Effect.sync(() => void writes.push(...values)),
      }),
    });
    yield* runPierCameraSocket(socket, {
      codec: "avc1.42C01F",
      units: Stream.make(
        { timestamp: 90_000, keyframe: true, data: Uint8Array.of(0, 0, 0, 1, 0x65) },
        { timestamp: 93_000, keyframe: false, data: Uint8Array.of(0, 0, 0, 1, 0x41) },
      ),
    });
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
