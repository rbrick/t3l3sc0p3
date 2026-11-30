import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as NodeNet from "node:net";

import * as ServerSettings from "../serverSettings.ts";
import * as Observatory from "./Observatory.ts";
import * as PierCamera from "./PierCamera.ts";

const SDP = [
  "v=0",
  "m=video 0 RTP/AVP 96",
  "a=rtpmap:96 H264/90000",
  "a=fmtp:96 packetization-mode=1;sprop-parameter-sets=Z0LAHw==,aM48gA==",
  "a=control:trackID=0",
].join("\r\n");

const reply = (cseq: string, headers: Record<string, string> = {}, body = "") =>
  [
    "RTSP/1.0 200 OK",
    `CSeq: ${cseq}`,
    ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
    `Content-Length: ${Buffer.byteLength(body)}`,
    "",
    body,
  ].join("\r\n");

const rtp = (sequence: number, timestamp: number, nal: ReadonlyArray<number>) => {
  const packet = Buffer.alloc(12 + nal.length);
  packet[0] = 0x80;
  packet[1] = 0x80 | 96;
  packet.writeUInt16BE(sequence, 2);
  packet.writeUInt32BE(timestamp, 4);
  Buffer.from(nal).copy(packet, 12);
  const frame = Buffer.alloc(4);
  frame[0] = 0x24;
  frame.writeUInt16BE(packet.length, 2);
  return Buffer.concat([frame, packet]);
};

/** Answers DESCRIBE/SETUP/PLAY like astrocam-rtsp, then sends a keyframe and a delta frame. */
const fakeCamera = Effect.acquireRelease(
  Effect.callback<{
    readonly port: number;
    readonly connections: () => number;
    readonly server: NodeNet.Server;
  }>((resume) => {
    let connections = 0;
    const server = NodeNet.createServer((socket) => {
      connections++;
      let pending = "";
      socket.on("data", (chunk) => {
        pending += chunk.toString("latin1");
        let end = pending.indexOf("\r\n\r\n");
        while (end !== -1) {
          const request = pending.slice(0, end);
          pending = pending.slice(end + 4);
          const method = request.split(" ")[0];
          const cseq = /CSeq: (\d+)/.exec(request)?.[1] ?? "0";
          if (method === "DESCRIBE") socket.write(reply(cseq, {}, SDP));
          else if (method === "SETUP") socket.write(reply(cseq, { Session: "s1" }));
          else if (method === "PLAY") {
            socket.write(reply(cseq, { Session: "s1" }));
            socket.write(rtp(1, 0, [0x65, 0x88]));
            socket.write(rtp(2, 3000, [0x41, 0x9a]));
          } else socket.write(reply(cseq));
          end = pending.indexOf("\r\n\r\n");
        }
      });
      socket.on("error", () => {});
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as NodeNet.AddressInfo;
      resume(Effect.succeed({ port: address.port, connections: () => connections, server }));
    });
  }),
  ({ server }) => Effect.callback<void>((resume) => void server.close(() => resume(Effect.void))),
);

const cameraLayer = (cameraUrl: string) =>
  PierCamera.layer.pipe(
    Layer.provideMerge(Observatory.layer),
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        observatoryRigs: [
          {
            id: "piercam",
            name: "Pier",
            ninaUrl: "http://nina:1888",
            pierCameraRtspUrl: cameraUrl,
          },
          { id: "bare", name: "No camera", ninaUrl: "http://nina:1888" },
        ],
      }),
    ),
  );

const firstUnit = (feed: PierCamera.PierCameraFeed) =>
  Stream.runHead(feed.units).pipe(Effect.map(Option.getOrThrow));

const withCamera = <A, E>(
  use: (
    pier: PierCamera.PierCamera["Service"],
    camera: Effect.Success<typeof fakeCamera>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const camera = yield* fakeCamera;
    return yield* PierCamera.PierCamera.pipe(
      Effect.flatMap((pier) => use(pier, camera)),
      Effect.provide(cameraLayer(`rtsp://127.0.0.1:${camera.port}/piercam`)),
    );
  }).pipe(Effect.scoped);

describe("PierCamera", () => {
  it.live("reports a reachable camera's codec without playing it", () =>
    withCamera((pier) =>
      Effect.gen(function* () {
        expect(yield* pier.status("piercam")).toEqual({ state: "online", codec: "avc1.42C01F" });
        expect(yield* pier.status("bare")).toEqual({ state: "notConfigured" });
      }),
    ),
  );

  it.live("reports an unreachable camera as offline", () =>
    withCamera((pier, camera) =>
      Effect.gen(function* () {
        yield* Effect.callback<void>(
          (resume) => void camera.server.close(() => resume(Effect.void)),
        );
        expect(yield* pier.status("piercam")).toMatchObject({
          state: "offline",
          reason: "unreachable",
        });
      }),
    ),
  );

  it.live("shares one camera connection and starts late viewers at the last keyframe", () =>
    withCamera((pier, camera) =>
      Effect.gen(function* () {
        const first = yield* pier.watch("piercam");
        expect(first.codec).toBe("avc1.42C01F");
        expect((yield* firstUnit(first)).keyframe).toBe(true);

        const late = yield* pier.watch("piercam");
        const replayed = yield* Stream.runCollect(Stream.take(late.units, 2));
        expect(replayed.map((unit) => unit.keyframe)).toEqual([true, false]);
        expect(camera.connections()).toBe(1);
      }).pipe(Effect.scoped),
    ),
  );

  it.live("refuses to stream a rig without a pier camera", () =>
    withCamera((pier) =>
      Effect.gen(function* () {
        const error = yield* pier.watch("bare").pipe(Effect.flip);
        expect(error._tag === "PierCameraError" && error.reason).toBe("unsupported");
      }).pipe(Effect.scoped),
    ),
  );
});
