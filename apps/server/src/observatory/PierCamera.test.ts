import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { DEFAULT_OBSERVATORY_SETTINGS, type ObservatorySettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as Sink from "effect/Sink";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as NodeNet from "node:net";

import * as ServerSettings from "../serverSettings.ts";
import * as ServerConfig from "../config.ts";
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
/** Like astrocam-rtsp: no sprop-parameter-sets, SPS/PPS only beside the first keyframe. */
const IN_BAND_SDP = SDP.replace(";sprop-parameter-sets=Z0LAHw==,aM48gA==", "");
const IN_BAND_KEYFRAME = [
  24, 0, 4, 0x67, 0x42, 0xc0, 0x1f, 0, 4, 0x68, 0xce, 0x3c, 0x80, 0, 2, 0x65, 0x88,
];

const fakeCameraWith = (options: { readonly inBandParameterSets?: boolean } = {}) =>
  Effect.acquireRelease(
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
            if (method === "DESCRIBE")
              socket.write(reply(cseq, {}, options.inBandParameterSets ? IN_BAND_SDP : SDP));
            else if (method === "SETUP") socket.write(reply(cseq, { Session: "s1" }));
            else if (method === "PLAY") {
              socket.write(reply(cseq, { Session: "s1" }));
              socket.write(
                rtp(1, 0, options.inBandParameterSets ? IN_BAND_KEYFRAME : [0x65, 0x88]),
              );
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
const fakeCamera = fakeCameraWith();

const cameraLayer = (
  pierCameraRtspUrl: string,
  settings: Partial<ObservatorySettings> = {},
  spawner?: ChildProcessSpawner.ChildProcessSpawner["Service"],
) =>
  PierCamera.layer.pipe(
    Layer.provideMerge(Observatory.layer),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-camera-install-test-" })),
    Layer.provide(
      ServerSettings.ServerSettingsService.layerTest({
        observatory: { ...DEFAULT_OBSERVATORY_SETTINGS, pierCameraRtspUrl, ...settings },
      }),
    ),
    Layer.provide(
      spawner === undefined
        ? NodeServices.layer
        : Layer.merge(
            NodeServices.layer,
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          ),
    ),
  );

const firstUnit = (feed: PierCamera.PierCameraFeed) =>
  Stream.runHead(feed.units).pipe(Effect.map(Option.getOrThrow));

const withCamera = <A, E>(
  use: (
    pier: PierCamera.PierCamera["Service"],
    camera: Effect.Success<typeof fakeCamera>,
  ) => Effect.Effect<A, E>,
  configured = true,
) =>
  Effect.gen(function* () {
    const camera = yield* fakeCamera;
    return yield* PierCamera.PierCamera.pipe(
      Effect.flatMap((pier) => use(pier, camera)),
      Effect.provide(cameraLayer(configured ? `rtsp://127.0.0.1:${camera.port}/piercam` : "")),
    );
  }).pipe(Effect.scoped);

describe("PierCamera", () => {
  it.live("tells the first viewer the codec when the camera sends SPS only in-band", () =>
    Effect.gen(function* () {
      const camera = yield* fakeCameraWith({ inBandParameterSets: true });
      const feed = yield* PierCamera.PierCamera.pipe(
        Effect.flatMap((pier) => pier.watch),
        Effect.provide(cameraLayer(`rtsp://127.0.0.1:${camera.port}/piercam`)),
      );
      expect(feed.codec).toBe("avc1.42C01F");
      expect((yield* firstUnit(feed)).keyframe).toBe(true);
    }).pipe(Effect.scoped),
  );

  it.live("serializes local starts, stops only its child, and releases it on shutdown", () =>
    Effect.gen(function* () {
      const camera = yield* fakeCamera;
      let launches = 0;
      let stopped = 0;
      const spawner = ChildProcessSpawner.make((command) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            expect(command._tag).toBe("StandardCommand");
            if (command._tag === "StandardCommand")
              expect(command.args).toEqual(
                expect.arrayContaining([
                  "--camera",
                  "zwo",
                  "--device",
                  "zwo:7",
                  "--sdk",
                  "SDK with spaces/ASICamera2.dll",
                  "--auto-white-balance",
                  "false",
                ]),
              );
            launches++;
            let running = true;
            return ChildProcessSpawner.makeHandle({
              pid: ChildProcessSpawner.ProcessId(123),
              exitCode: Effect.never,
              isRunning: Effect.sync(() => running),
              kill: () =>
                Effect.sync(() => {
                  running = false;
                }),
              unref: Effect.succeed(Effect.void),
              stdin: Sink.drain,
              stdout: Stream.empty,
              stderr: Stream.empty,
              all: Stream.empty,
              getInputFd: () => Sink.drain,
              getOutputFd: () => Stream.empty,
            });
          }),
          (child) =>
            child.kill().pipe(
              Effect.andThen(
                Effect.sync(() => {
                  stopped++;
                }),
              ),
              Effect.orDie,
            ),
        ),
      );
      yield* Effect.gen(function* () {
        const pier = yield* PierCamera.PierCamera;
        expect(yield* pier.server("stop")).toEqual({ running: false });
        expect(stopped).toBe(0);
        const results = yield* Effect.all([pier.server("start"), pier.server("start")], {
          concurrency: "unbounded",
        });
        expect(results).toEqual([{ running: true }, { running: true }]);
        expect(launches).toBe(1);
        expect(yield* pier.server("status")).toMatchObject({ running: true });
        expect(yield* pier.server("stop")).toEqual({ running: false });
        expect(stopped).toBe(1);
        expect(yield* pier.server("start")).toEqual({ running: true });
      }).pipe(
        Effect.provide(
          cameraLayer(
            `rtsp://127.0.0.1:${camera.port}/piercam`,
            {
              cameraServer: {
                ...DEFAULT_OBSERVATORY_SETTINGS.cameraServer,
                camera: "zwo",
                deviceId: "zwo:7",
                sdkPath: "SDK with spaces/ASICamera2.dll",
                executablePath: "fixture-astrocam.exe",
                autoWhiteBalance: false,
              },
            },
            spawner,
          ),
        ),
      );
      expect(launches).toBe(2);
      expect(stopped).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.live("refuses a remote bind and preserves an executable launch failure", () =>
    Effect.gen(function* () {
      yield* Effect.gen(function* () {
        const pier = yield* PierCamera.PierCamera;
        expect(yield* pier.server("start")).toMatchObject({
          running: false,
          detail: expect.stringContaining("127.0.0.1"),
        });
      }).pipe(Effect.provide(cameraLayer("rtsp://192.0.2.1:8554/piercam")));
      yield* Effect.gen(function* () {
        const pier = yield* PierCamera.PierCamera;
        const result = yield* pier.server("start");
        expect(result).toMatchObject({
          running: false,
          detail: expect.stringContaining("Could not start"),
        });
        expect(yield* pier.server("status")).toMatchObject(result);
      }).pipe(
        Effect.provide(
          cameraLayer("", {
            cameraServer: {
              executablePath: "t3-missing-astrocam-executable",
              camera: "test-pattern",
              sdkPath: "",
              deviceId: "",
              autoWhiteBalance: true,
            },
          }),
        ),
      );
      yield* Effect.gen(function* () {
        const pier = yield* PierCamera.PierCamera;
        const result = yield* pier.server("start");
        expect(result).toMatchObject({ running: false, detail: expect.any(String) });
        expect(yield* pier.server("status")).toMatchObject(result);
      }).pipe(
        Effect.provide(
          cameraLayer("rtsp://127.0.0.1:1/piercam", {
            cameraServer: {
              executablePath: process.execPath,
              camera: "test-pattern",
              sdkPath: "",
              deviceId: "",
              autoWhiteBalance: true,
            },
          }),
        ),
      );
    }),
  );
  it.live("reports a reachable camera's codec without playing it", () =>
    withCamera((pier) =>
      Effect.gen(function* () {
        expect(yield* pier.status).toEqual({ state: "online", codec: "avc1.42C01F" });
      }),
    ),
  );

  it.live("reports an unreachable camera as offline", () =>
    withCamera((pier, camera) =>
      Effect.gen(function* () {
        yield* Effect.callback<void>(
          (resume) => void camera.server.close(() => resume(Effect.void)),
        );
        expect(yield* pier.status).toMatchObject({
          state: "offline",
          reason: "unreachable",
        });
      }),
    ),
  );

  it.live("shares one camera connection and starts late viewers at the last keyframe", () =>
    withCamera((pier, camera) =>
      Effect.gen(function* () {
        const first = yield* pier.watch;
        expect(first.codec).toBe("avc1.42C01F");
        expect((yield* firstUnit(first)).keyframe).toBe(true);

        const late = yield* pier.watch;
        const replayed = yield* Stream.runCollect(Stream.take(late.units, 2));
        expect(replayed.map((unit) => unit.keyframe)).toEqual([true, false]);
        expect(camera.connections()).toBe(1);
      }).pipe(Effect.scoped),
    ),
  );

  it.live("starts a set-up camera server on its own and reports it offline when it can't", () =>
    Effect.gen(function* () {
      const pier = yield* PierCamera.PierCamera;
      // A viewer retries the start; a missing executable leaves the camera offline, not absent.
      const error = yield* pier.watch.pipe(Effect.flip);
      expect(error._tag).toBe("PierCameraError");
      expect(yield* pier.status).toMatchObject({
        state: "offline",
        reason: "unreachable",
        detail: expect.stringContaining("Could not start"),
      });
    }).pipe(
      Effect.provide(
        cameraLayer("", {
          cameraServer: {
            executablePath: "t3-missing-astrocam-executable",
            camera: "usb",
            sdkPath: "",
            deviceId: "usb:0",
            autoWhiteBalance: true,
          },
        }),
      ),
      Effect.scoped,
    ),
  );

  it.live("reports and refuses a rig without a pier camera", () =>
    withCamera(
      (pier) =>
        Effect.gen(function* () {
          expect(yield* pier.status).toEqual({ state: "notConfigured" });
          const error = yield* pier.watch.pipe(Effect.flip);
          expect(error._tag === "PierCameraError" && error.reason).toBe("unsupported");
        }).pipe(Effect.scoped),
      false,
    ),
  );
});
