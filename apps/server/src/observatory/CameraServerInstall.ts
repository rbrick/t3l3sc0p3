import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpClient } from "effect/http";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { ObservatoryCameraDevice } from "@t3tools/contracts";
import { ObservatoryDriverError } from "@t3tools/observatory-core/driver";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";

const VERSION = "0.2.2";
const DOWNLOAD_URL = `https://github.com/rbrick/astrocam-rtsp/releases/download/v${VERSION}/astrocam-rtsp-windows-x64.exe`;
const isDriverError = Schema.is(ObservatoryDriverError);
const decodeDevices = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(ObservatoryCameraDevice)),
);

export class CameraServerInstall extends Context.Service<
  CameraServerInstall,
  {
    readonly installed: Effect.Effect<boolean>;
    readonly executable: Effect.Effect<string>;
    readonly download: Effect.Effect<string, ObservatoryDriverError>;
    readonly sdk: (configured?: string) => Effect.Effect<string | undefined>;
    readonly devices: (
      configuredSdk?: string,
    ) => Effect.Effect<ReadonlyArray<typeof ObservatoryCameraDevice.Type>, ObservatoryDriverError>;
  }
>()("t3/observatory/CameraServerInstall") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const http = yield* HttpClient.HttpClient;
  const processes = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const architecture = yield* HostProcess.Architecture;
  const environment = yield* HostProcess.Environment;
  const directory = path.join(config.stateDir, "tools", "astrocam-rtsp", VERSION);
  const executable = path.join(directory, "astrocam-rtsp.exe");
  const installed = fs.exists(executable).pipe(Effect.orElseSucceed(() => false));
  const failure = (detail: string) =>
    new ObservatoryDriverError({ operation: "camera server", reason: "unreachable", detail });
  const sdk = Effect.fn("CameraServerInstall.sdk")(function* (configured = "") {
    if (configured !== "") return configured;
    if (platform !== "win32") return undefined;
    const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false));
    for (const directory of [
      path.dirname(executable),
      ...(environment["PATH"] ?? environment["Path"] ?? "")
        .split(path.sep === "\\" ? ";" : ":")
        .slice(0, 64),
    ]) {
      if (!directory) continue;
      const candidate = path.join(directory.replace(/^"|"$/g, ""), "ASICamera2.dll");
      if (yield* exists(candidate)) return candidate;
    }
    const roots = [
      ...new Set(
        [
          environment["ProgramW6432"],
          environment["ProgramFiles"],
          environment["LOCALAPPDATA"] && path.join(environment["LOCALAPPDATA"], "Programs"),
        ].filter((root): root is string => Boolean(root)),
      ),
    ];
    const pending: Array<{ directory: string; depth: number }> = [];
    for (const root of roots) {
      for (const name of yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []))) {
        if (/^(N\.I\.N\.A|NINA|ZWO|ASIStudio)/i.test(name))
          pending.push({ directory: path.join(root, name), depth: 0 });
      }
    }
    let inspected = 0;
    while (pending.length > 0 && inspected < 5000) {
      const current = pending.shift()!;
      for (const name of yield* fs
        .readDirectory(current.directory)
        .pipe(Effect.orElseSucceed(() => []))) {
        if (++inspected > 5000) break;
        if (/^(x86|win32|32bit)$/i.test(name)) continue;
        const candidate = path.join(current.directory, name);
        if (name.toLowerCase() === "asicamera2.dll") return candidate;
        if (
          current.depth < 5 &&
          (yield* fs.stat(candidate).pipe(
            Effect.map((info) => info.type === "Directory"),
            Effect.orElseSucceed(() => false),
          ))
        )
          pending.push({ directory: candidate, depth: current.depth + 1 });
      }
    }
    return undefined;
  });
  const download = Effect.fn("CameraServerInstall.download")(
    function* () {
      if (yield* installed) return executable;
      if (platform !== "win32" || architecture !== "x64")
        return yield* failure(
          "Automatic camera server installation currently supports Windows x64. Set a custom executable path on other systems.",
        );
      yield* fs.makeDirectory(directory, { recursive: true });
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const temporary = yield* fs.makeTempDirectoryScoped({ directory, prefix: "download-" });
          const partial = path.join(temporary, "astrocam-rtsp.exe");
          const response = yield* http.get(DOWNLOAD_URL);
          if (response.status !== 200)
            return yield* failure(`Camera server download failed (HTTP ${response.status}).`);
          let bytes = 0;
          yield* response.stream.pipe(
            Stream.tap((chunk) => {
              bytes += chunk.length;
              return bytes > 32 * 1024 * 1024
                ? Effect.fail(failure("Camera server download exceeded 32 MB."))
                : Effect.void;
            }),
            Stream.run(fs.sink(partial)),
          );
          const version = yield* processes.run({
            command: partial,
            args: ["--version"],
            timeout: "10 seconds",
            maxOutputBytes: 4096,
          });
          if (version.code !== 0 || !version.stdout.includes(`astrocam-rtsp ${VERSION}`))
            return yield* failure("The downloaded camera server did not pass its version check.");
          yield* fs.rename(partial, executable);
          return executable;
        }),
      );
    },
    Effect.timeout("90 seconds"),
    Effect.mapError((cause) =>
      isDriverError(cause)
        ? cause
        : failure(
            "Could not download the camera server. Check internet access and write access to the T3 data folder.",
          ),
    ),
  );
  const devices = Effect.fn("CameraServerInstall.devices")(
    function* (configuredSdk?: string) {
      const command = yield* download();
      const sdkPath = yield* sdk(configuredSdk);
      const result = yield* processes.run({
        command,
        args: ["--list-cameras", ...(sdkPath === undefined ? [] : ["--sdk", sdkPath])],
        timeout: "15 seconds",
        maxOutputBytes: 256 * 1024,
      });
      if (result.code !== 0)
        return yield* failure(
          result.stderr.trim() ||
            "Could not list cameras. Check the ZWO SDK path or Windows camera privacy settings.",
        );
      return yield* decodeDevices(result.stdout);
    },
    Effect.mapError((cause) =>
      isDriverError(cause) ? cause : failure("Could not read the camera device list."),
    ),
  );
  return CameraServerInstall.of({
    installed,
    executable: installed.pipe(Effect.map((ready) => (ready ? executable : "astrocam-rtsp"))),
    download: download(),
    devices,
    sdk,
  });
});

export const layer = Layer.effect(CameraServerInstall, make);
