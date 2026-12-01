import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as CameraServerInstall from "./CameraServerInstall.ts";

it.effect(
  "keeps failed downloads unpublished and discovers ZWO cameras with NINA's 64-bit SDK",
  () => {
    let valid = false;
    let requests = 0;
    const devices = [
      { id: "usb-device-stable-id", name: "USB Video Device", driver: "usb" },
      { id: "zwo:1", name: "ZWO ASI662MC", driver: "zwo" },
    ];
    const environment: NodeJS.ProcessEnv = { PATH: "" };
    let listedSdk: string | undefined;
    const http = HttpClient.make((request) =>
      Effect.sync(() => {
        requests++;
        return HttpClientResponse.fromWeb(request, new Response("fixture-executable"));
      }),
    );
    const processes = ProcessRunner.ProcessRunner.of({
      run: ({ args }) =>
        Effect.sync(() => {
          if (args[0] === "--list-cameras") listedSdk = args[args.indexOf("--sdk") + 1];
          return {
            code: ChildProcessSpawner.ExitCode(0),
            stderr: "",
            timedOut: false,
            stdout:
              args[0] === "--version"
                ? valid
                  ? "astrocam-rtsp 0.2.2"
                  : "unexpected executable"
                : JSON.stringify(devices),
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          };
        }),
    });
    return Effect.gen(function* () {
      const store = yield* CameraServerInstall.CameraServerInstall;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      environment["ProgramFiles"] = path.join(config.stateDir, "Program Files");
      const sdk = path.join(
        environment["ProgramFiles"],
        "N.I.N.A. - Nighttime Imaging",
        "External",
        "x64",
        "ASICamera2.dll",
      );
      const wrongSdk = path.join(
        environment["ProgramFiles"],
        "N.I.N.A. - Nighttime Imaging",
        "External",
        "x86",
        "ASICamera2.dll",
      );
      for (const file of [wrongSdk, sdk]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, "SDK fixture");
      }
      expect(yield* store.installed).toBe(false);
      expect((yield* store.download.pipe(Effect.flip)).detail).toContain("version check");
      expect(yield* store.installed).toBe(false);
      valid = true;
      const executable = yield* store.download;
      expect(yield* fs.readFileString(executable)).toBe("fixture-executable");
      expect(yield* store.executable).toBe(executable);
      expect(yield* store.sdk()).toBe(sdk);
      expect(yield* store.sdk("custom-sdk.dll")).toBe("custom-sdk.dll");
      expect(yield* store.devices()).toEqual(devices);
      expect(listedSdk).toBe(sdk);
      expect(requests).toBe(2);
    }).pipe(
      Effect.provide(
        CameraServerInstall.layer.pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
          Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, processes)),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-camera-download-" }),
          ),
          Layer.provideMerge(NodeServices.layer),
        ),
      ),
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Architecture, "x64"),
      Effect.provideService(HostProcess.Environment, environment),
    );
  },
);
