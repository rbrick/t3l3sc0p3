import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as CameraServerInstall from "./CameraServerInstall.ts";

it.effect("keeps failed downloads unpublished, then installs once and lists stable USB ids", () => {
  let valid = false;
  let requests = 0;
  const devices = [{ id: "usb-device-stable-id", name: "USB Video Device" }];
  const http = HttpClient.make((request) =>
    Effect.sync(() => {
      requests++;
      return HttpClientResponse.fromWeb(request, new Response("fixture-executable"));
    }),
  );
  const processes = ProcessRunner.ProcessRunner.of({
    run: ({ args }) =>
      Effect.succeed({
        code: ChildProcessSpawner.ExitCode(0),
        stderr: "",
        timedOut: false,
        stdout:
          args[0] === "--version"
            ? valid
              ? "astrocam-rtsp 0.2.1"
              : "unexpected executable"
            : JSON.stringify(devices),
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      }),
  });
  return Effect.gen(function* () {
    const store = yield* CameraServerInstall.CameraServerInstall;
    const fs = yield* FileSystem.FileSystem;
    expect(yield* store.installed).toBe(false);
    expect((yield* store.download.pipe(Effect.flip)).detail).toContain("version check");
    expect(yield* store.installed).toBe(false);
    valid = true;
    const executable = yield* store.download;
    expect(yield* fs.readFileString(executable)).toBe("fixture-executable");
    expect(yield* store.executable).toBe(executable);
    expect(yield* store.devices).toEqual(devices);
    expect(requests).toBe(2);
  }).pipe(
    Effect.provide(
      CameraServerInstall.layer.pipe(
        Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
        Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, processes)),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-camera-download-" })),
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
    Effect.provideService(HostProcess.Platform, "win32"),
    Effect.provideService(HostProcess.Architecture, "x64"),
  );
});
