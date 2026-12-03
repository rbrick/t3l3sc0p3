import * as NodeSocket from "@effect/platform-node/NodeSocket";
import type { AccessUnit } from "@t3tools/observatory-camera/h264";
import * as RtspSession from "@t3tools/observatory-camera/RtspSession";
import { PierCameraError } from "@t3tools/observatory-camera/RtspSession";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as RcMap from "effect/RcMap";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Schedule from "effect/Schedule";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type {
  ObservatoryCameraServerAction,
  ObservatoryCameraServerStatus,
} from "@t3tools/contracts";
import type * as Socket from "effect/socket/Socket";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";

import type { ObservatoryDriverError } from "@t3tools/observatory-core/driver";

import * as Observatory from "./Observatory.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as CameraServerInstall from "./CameraServerInstall.ts";

export { PierCameraError };

export type PierCameraStatus =
  | { readonly state: "notConfigured" }
  | { readonly state: "online"; readonly codec: string | undefined }
  | {
      readonly state: "offline";
      readonly reason: PierCameraError["reason"];
      readonly detail: string;
    };

export interface PierCameraFeed {
  readonly codec: string | undefined;
  /** Starts at the latest keyframe so a new viewer can decode at once. */
  readonly units: Stream.Stream<AccessUnit>;
}

export class PierCamera extends Context.Service<
  PierCamera,
  {
    readonly server: (
      action: ObservatoryCameraServerAction,
    ) => Effect.Effect<ObservatoryCameraServerStatus, ObservatoryDriverError>;
    readonly status: Effect.Effect<PierCameraStatus, ObservatoryDriverError>;
    /** One camera connection per address, shared by every viewer and closed shortly after the last leaves. */
    readonly watch: Effect.Effect<
      PierCameraFeed,
      PierCameraError | ObservatoryDriverError,
      Scope.Scope
    >;
  }
>()("t3/observatory/PierCamera") {}

const CONNECT_TIMEOUT = "5 seconds";
const PROBE_TIMEOUT = "10 seconds";
/** Long night exposures delay the first keyframe; astrocam-rtsp caps them near 5 seconds. */
const CODEC_TIMEOUT = "15 seconds";
const IDLE_TIME_TO_LIVE = "10 seconds";
const SUBSCRIBER_BUFFER = 256;
// A long night exposure re-sends the same frame; cap the cached group so memory stays bounded.
const MAX_CACHED_UNITS = 600;

interface Indexed {
  readonly index: number;
  readonly unit: AccessUnit;
}

interface Feed {
  readonly codec: () => string | undefined;
  /** Resolves with the codec once the first in-band SPS arrives. */
  readonly codecKnown: Effect.Effect<string>;
  readonly pubsub: PubSub.PubSub<Indexed>;
  readonly group: () => ReadonlyArray<Indexed>;
}

const dial = (url: string): Effect.Effect<Socket.Socket, PierCameraError> => {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (parsed === undefined || parsed.protocol !== "rtsp:") {
    return Effect.fail(
      new PierCameraError({
        reason: "unsupported",
        detail:
          parsed?.protocol === "rtsps:"
            ? "Encrypted RTSP (rtsps://) is not supported yet."
            : "Pier camera address is not an rtsp:// URL.",
      }),
    );
  }
  return NodeSocket.makeNet({
    host: parsed.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: parsed.port === "" ? 554 : Number(parsed.port),
    openTimeout: CONNECT_TIMEOUT,
  }).pipe(
    Effect.mapError(
      () => new PierCameraError({ reason: "unreachable", detail: "Pier camera is unreachable." }),
    ),
  );
};

const make = Effect.gen(function* () {
  const observatory = yield* Observatory.Observatory;
  const installer = yield* CameraServerInstall.CameraServerInstall;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const lifetime = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  let managed:
    | { scope: Scope.Closeable; child: ChildProcessSpawner.ChildProcessHandle; output: string }
    | undefined;
  let lastError: string | undefined;

  const server = Effect.fn("PierCamera.server")(function* (action: ObservatoryCameraServerAction) {
    return yield* lock
      .withPermit(
        Effect.gen(function* () {
          const running =
            managed === undefined
              ? false
              : yield* managed.child.isRunning.pipe(Effect.orElseSucceed(() => false));
          if (action === "devices") {
            const settings = yield* observatory.settings;
            return {
              running,
              installed: true,
              devices: yield* installer.devices(settings.cameraServer.sdkPath),
            };
          }
          if (action === "download") {
            yield* installer.download;
            return { running, installed: true };
          }
          if (action === "status") {
            const detail = managed?.output.trim() || lastError;
            return {
              running,
              installed: yield* installer.installed,
              ...(!running && detail ? { detail } : {}),
            };
          }
          if (action === "stop" || !running) {
            if (managed !== undefined) yield* Scope.close(managed.scope, Exit.void);
            managed = undefined;
          }
          if (action === "stop") return { running: false };
          if (running) return { running: true };
          const settings = yield* observatory.settings;
          if (settings.cameraServer.camera === "usb" && !settings.cameraServer.deviceId)
            return { running: false, detail: "Select a USB video device first." };
          const executable =
            settings.cameraServer.executablePath === "astrocam-rtsp"
              ? settings.cameraServer.camera === "usb" ||
                settings.cameraServer.deviceId.startsWith("zwo:")
                ? yield* installer.download
                : yield* installer.executable
              : settings.cameraServer.executablePath;
          const address = settings.pierCameraRtspUrl || "rtsp://127.0.0.1:8554/piercam";
          if (!URL.canParse(address))
            return { running: false, detail: "The pier camera address is invalid." };
          const url = new URL(address);
          if (
            url.protocol !== "rtsp:" ||
            url.hostname !== "127.0.0.1" ||
            url.username ||
            url.password ||
            url.search ||
            url.hash
          ) {
            return {
              running: false,
              detail:
                "The local camera server needs an rtsp://127.0.0.1 address without credentials or query parameters.",
            };
          }
          if (settings.cameraServer.executablePath === "")
            return { running: false, detail: "Set the path to astrocam-rtsp first." };
          const scope = yield* Scope.fork(lifetime);
          const args = [
            "--bind",
            `127.0.0.1:${url.port || "554"}`,
            "--path",
            url.pathname.slice(1),
            "--camera",
            settings.cameraServer.camera,
          ];
          if (!settings.cameraServer.autoWhiteBalance) args.push("--auto-white-balance", "false");
          if (settings.cameraServer.camera === "zwo") {
            const sdkPath = yield* installer.sdk(settings.cameraServer.sdkPath);
            if (sdkPath !== undefined) args.push("--sdk", sdkPath);
          }
          if (settings.cameraServer.camera !== "test-pattern" && settings.cameraServer.deviceId)
            args.push("--device", settings.cameraServer.deviceId);
          const spawned = yield* spawner
            .spawn(
              ChildProcess.make(executable, args, {
                shell: false,
                detached: false,
                stdin: "ignore",
                stdout: "pipe",
                stderr: "pipe",
              }),
            )
            .pipe(Effect.provideService(Scope.Scope, scope), Effect.result);
          if (spawned._tag === "Failure") {
            yield* Scope.close(scope, Exit.void);
            return {
              running: false,
              detail:
                "Could not start astrocam-rtsp. Check its executable path and camera SDK installation.",
            };
          }
          const process = { scope, child: spawned.success, output: "" };
          managed = process;
          yield* Stream.merge(process.child.stdout, process.child.stderr).pipe(
            Stream.decodeText(),
            Stream.runForEach((chunk) =>
              Effect.sync(() => {
                process.output = (process.output + chunk).slice(-4096);
              }),
            ),
            Effect.ignore,
            Effect.forkIn(scope),
          );
          const ready = yield* dial(address).pipe(
            Effect.flatMap((socket) => RtspSession.probe(address, socket)),
            Effect.scoped,
            Effect.retry(Schedule.spaced("250 millis")),
            Effect.raceFirst(
              process.child.exitCode.pipe(
                Effect.flatMap(() =>
                  Effect.fail(
                    new PierCameraError({
                      reason: "unreachable",
                      detail: "The local RTSP server exited.",
                    }),
                  ),
                ),
              ),
            ),
            Effect.timeout("15 seconds"),
            Effect.result,
          );
          if (ready._tag === "Failure") {
            yield* Scope.close(scope, Exit.void);
            managed = undefined;
            return {
              running: false,
              detail:
                process.output.trim() ||
                "The local RTSP server did not become ready. Check the camera, SDK, and port.",
            };
          }
          return { running: true };
        }),
      )
      .pipe(
        Effect.tap((next) =>
          Effect.sync(() => {
            if (action !== "status") lastError = "detail" in next ? next.detail : undefined;
          }),
        ),
        Effect.tapError((error) =>
          Effect.sync(() => {
            lastError = error.detail;
          }),
        ),
      );
  });

  const feeds = yield* RcMap.make({
    idleTimeToLive: IDLE_TIME_TO_LIVE,
    lookup: Effect.fnUntraced(function* (
      url: string,
    ): Effect.fn.Return<Feed, PierCameraError, Scope.Scope> {
      const session = yield* RtspSession.play(url, yield* dial(url));
      const pubsub = yield* PubSub.sliding<Indexed>(SUBSCRIBER_BUFFER);
      yield* Effect.addFinalizer(() => PubSub.shutdown(pubsub));
      // Cameras like astrocam-rtsp send SPS only in-band, so the codec is known at the first keyframe.
      const codecKnown = yield* Deferred.make<string>();
      let index = 0;
      let group: Array<Indexed> = [];
      yield* session.next.pipe(
        Effect.flatMap((units) =>
          Effect.forEach(
            units,
            (unit) => {
              const indexed = { index: ++index, unit };
              if (unit.keyframe) group = [indexed];
              else if (group.length > 0 && group.length < MAX_CACHED_UNITS) group.push(indexed);
              else group = [];
              const codec = session.description().codec;
              return PubSub.publish(pubsub, indexed).pipe(
                Effect.andThen(
                  codec === undefined ? Effect.void : Deferred.succeed(codecKnown, codec),
                ),
              );
            },
            { discard: true },
          ),
        ),
        Effect.forever,
        // A dropped camera ends every viewer's stream; the next viewer reconnects.
        Effect.ensuring(Effect.andThen(RcMap.invalidate(feeds, url), PubSub.shutdown(pubsub))),
        Effect.ignore,
        Effect.forkScoped,
      );
      return {
        codec: () => session.description().codec,
        codecKnown: Deferred.await(codecKnown),
        pubsub,
        group: () => group,
      };
    }),
  });

  const cameraUrl = observatory.settings.pipe(
    Effect.map(
      (settings) =>
        settings.pierCameraRtspUrl ||
        (managed === undefined ? "" : "rtsp://127.0.0.1:8554/piercam"),
    ),
  );

  /** T3 runs the camera server itself: no external RTSP URL, and a camera device was chosen. */
  const managedCamera = observatory.settings.pipe(
    Effect.map(
      (settings) =>
        settings.pierCameraRtspUrl === "" &&
        (settings.cameraServer.deviceId !== "" || settings.cameraServer.camera === "test-pattern"),
    ),
    Effect.orElseSucceed(() => false),
  );

  /** Starts T3's camera server if the rig has one set up and it isn't running. */
  const ensureCameraServer = Effect.gen(function* () {
    if (managed !== undefined || !(yield* managedCamera)) return;
    yield* server("start").pipe(Effect.ignore);
  });

  const status: PierCamera["Service"]["status"] = Effect.gen(function* () {
    const url = yield* cameraUrl;
    if (url === "") {
      // A set-up camera whose server is down is offline, not absent, so viewers still see it.
      if (!(yield* managedCamera)) return { state: "notConfigured" } as const;
      return {
        state: "offline",
        reason: "unreachable",
        detail: lastError ?? "The pier camera server is not running.",
      } as const;
    }
    return yield* dial(url).pipe(
      Effect.flatMap((socket) => RtspSession.probe(url, socket)),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: PROBE_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new PierCameraError({ reason: "timeout", detail: "Pier camera did not answer." }),
          ),
      }),
      Effect.map(({ codec }): PierCameraStatus => ({ state: "online", codec })),
      Effect.catchTags({
        PierCameraError: (error) =>
          Effect.succeed<PierCameraStatus>({
            state: "offline",
            reason: error.reason,
            detail: error.detail,
          }),
      }),
    );
  });

  const watch: PierCamera["Service"]["watch"] = Effect.gen(function* () {
    yield* ensureCameraServer;
    const url = yield* cameraUrl;
    if (url === "") {
      return yield* new PierCameraError({
        reason: "unsupported",
        detail: "This rig has no pier camera configured.",
      });
    }
    const feed = yield* RcMap.get(feeds, url);
    const subscription = yield* PubSub.subscribe(feed.pubsub);
    const codec =
      feed.codec() ??
      (yield* feed.codecKnown.pipe(
        Effect.timeoutOption(CODEC_TIMEOUT),
        Effect.map(Option.getOrUndefined),
      ));
    // Units published after subscribing may also be in the snapshot; the index drops duplicates.
    const replay = feed.group();
    const last = replay.at(-1)?.index ?? 0;
    return {
      codec,
      units: Stream.concat(
        Stream.fromIterable(replay),
        Stream.fromSubscription(subscription).pipe(Stream.filter((item) => item.index > last)),
      ).pipe(Stream.map((item) => item.unit)),
    };
  });

  // After a restart, bring the pier camera back without anyone opening the camera settings.
  yield* ensureCameraServer.pipe(Effect.forkScoped);

  return PierCamera.of({ status, watch, server });
});

export const layer = Layer.effect(PierCamera, make).pipe(
  Layer.provide(CameraServerInstall.layer),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(ProcessRunner.layer),
);
