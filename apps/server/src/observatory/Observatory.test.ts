import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import type { ObservatorySettings } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ProcessRunner from "../processRunner.ts";
import { WindowsVerbatimSpawn } from "../process/windowsVerbatimSpawn.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Observatory from "./Observatory.ts";

/** NINA as the host sees it: whether its process runs, and whether its API answers. */
const fakeHost = (initial: { readonly running: boolean; readonly apiUp: boolean }) => {
  const state = { ...initial, launched: [] as Array<string>, loaded: [] as Array<string> };
  const http = HttpClient.make((request, url) =>
    Effect.sync(() => {
      if (!state.apiUp) {
        return HttpClientResponse.fromWeb(request, new Response("starting", { status: 503 }));
      }
      const path = url.pathname.replace("/v2/api", "");
      if (path === "/sequence/load" && request.body._tag === "Uint8Array") {
        state.loaded.push(JSON.parse(new TextDecoder().decode(request.body.body)).Name);
      }
      const response =
        path === "/equipment/filterwheel/info"
          ? { Connected: true, AvailableFilters: [{ Name: "L" }] }
          : "2.2.15.0";
      return HttpClientResponse.fromWeb(
        request,
        new Response(JSON.stringify({ Response: response, Success: true })),
      );
    }),
  );
  const processes = ProcessRunner.ProcessRunner.of({
    run: () =>
      Effect.sync(() => ({
        stdout: state.running
          ? '"NINA.exe","4242","Console","1","812,000 K"\r\n'
          : "INFO: No tasks.",
        stderr: "",
        code: ChildProcessSpawner.ExitCode(0),
        timedOut: false,
        stdoutTruncated: false,
        stderrTruncated: false,
        stdoutInvalidUtf8: false,
        stderrInvalidUtf8: false,
      })),
  });
  const spawn = (command: string, args: ReadonlyArray<string>) =>
    Effect.sync(() => {
      state.launched.push([command, ...args].join(" "));
      state.running = true;
      state.apiUp = true;
    });
  return { state, http, processes, spawn };
};

const ninaSettings = (nina: Partial<ObservatorySettings["nina"]>): ObservatorySettings => ({
  provider: "nina",
  nina: { executablePath: "", port: 1888, autoStart: true, instances: [], ...nina },
  pierCameraRtspUrl: "",
  cameraServer: {
    executablePath: "astrocam-rtsp",
    camera: "zwo",
    sdkPath: "",
    deviceId: "",
    autoWhiteBalance: true,
  },
  remoteRigs: [],
  sequences: [],
});

const withObservatory = <A, E>(
  settings: ObservatorySettings,
  host: ReturnType<typeof fakeHost>,
  use: (observatory: Observatory.Observatory["Service"]) => Effect.Effect<A, E>,
  environment: NodeJS.ProcessEnv = {},
) =>
  Observatory.Observatory.pipe(
    Effect.flatMap(use),
    Effect.provide(
      Layer.effect(Observatory.Observatory, Observatory.make).pipe(
        Layer.provide(ServerSettings.ServerSettingsService.layerTest({ observatory: settings })),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, host.http)),
        Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, host.processes)),
        Layer.provide(Layer.succeed(WindowsVerbatimSpawn, host.spawn)),
        Layer.provide(Layer.succeed(HostProcess.Environment, environment)),
        Layer.provide(NodeServices.layer),
      ),
    ),
  );

/** A stand-in NINA.exe, so the launcher's existence check passes. */
const fakeExecutable = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const install = path.join(root, "N.I.N.A. - Nighttime Imaging 'N' Astronomy");
  yield* fs.makeDirectory(install);
  const executable = path.join(install, "NINA.exe");
  yield* fs.writeFileString(executable, "");
  return { root, executable };
});

describe("Observatory", () => {
  it.effect("reports a host with no control software set up", () =>
    Effect.gen(function* () {
      const host = fakeHost({ running: false, apiUp: false });
      const error = yield* withObservatory(
        { ...ninaSettings({}), provider: "none" },
        host,
        (observatory) => Effect.flip(observatory.driver),
      );
      expect(error.reason).toBe("notConfigured");
    }),
  );

  it.effect("connects to NINA that is already answering without launching it", () =>
    Effect.gen(function* () {
      const host = fakeHost({ running: true, apiUp: true });
      const driver = yield* withObservatory(
        ninaSettings({}),
        host,
        (observatory) => observatory.driver,
      );
      expect(driver.name).toBe("NINA");
      expect(host.state.launched).toEqual([]);
    }),
  );

  it.effect("starts NINA when it is down and auto-start is on", () =>
    Effect.gen(function* () {
      const { executable } = yield* fakeExecutable;
      const host = fakeHost({ running: false, apiUp: false });
      const driver = yield* withObservatory(
        ninaSettings({ executablePath: executable }),
        host,
        (observatory) => observatory.driver,
      );
      expect(driver.name).toBe("NINA");
      expect(host.state.launched).toEqual([executable]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("leaves NINA alone when auto-start is off", () =>
    Effect.gen(function* () {
      const { executable } = yield* fakeExecutable;
      const host = fakeHost({ running: false, apiUp: false });
      const error = yield* withObservatory(
        ninaSettings({ executablePath: executable, autoStart: false }),
        host,
        (observatory) => Effect.flip(observatory.driver),
      );
      expect(error.message).toContain("auto-start");
      expect(host.state.launched).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("explains a running NINA whose API never answers instead of launching another", () =>
    Effect.gen(function* () {
      const { executable } = yield* fakeExecutable;
      const host = fakeHost({ running: true, apiUp: false });
      const fiber = yield* withObservatory(
        ninaSettings({ executablePath: executable, port: 1999 }),
        host,
        (observatory) => Effect.flip(observatory.driver),
      ).pipe(Effect.forkChild);
      yield* TestClock.adjust("1 minute");
      const error = yield* Fiber.join(fiber);

      expect(error.message).toContain("Advanced API");
      expect(error.message).toContain("1999");
      expect(host.state.launched).toEqual([]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("finds NINA in Program Files", () =>
    Effect.gen(function* () {
      const { root, executable } = yield* fakeExecutable;
      const host = fakeHost({ running: false, apiUp: false });
      const found = yield* withObservatory(
        ninaSettings({}),
        host,
        (observatory) => observatory.detect("nina"),
        { ProgramFiles: root },
      );
      expect(found).toEqual([executable]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("saves sequences by name and loads a saved one into NINA", () =>
    Effect.gen(function* () {
      const host = fakeHost({ running: true, apiUp: true });
      const sequence = {
        name: "M42",
        target: { name: "M42", raDeg: 83.82, decDeg: -5.39 },
        exposures: [{ filter: "L", exposureSec: 60, count: 30 }],
        autofocus: true,
        center: true,
        park: true,
      };
      yield* withObservatory(ninaSettings({}), host, (observatory) =>
        Effect.gen(function* () {
          yield* observatory.saveSequence({ ...sequence, park: false });
          yield* observatory.saveSequence(sequence);
          const saved = (yield* observatory.settings).sequences;
          expect(saved).toEqual([sequence]);

          yield* observatory.loadSequence({ saved: "M42" });
          expect(host.state.loaded).toEqual(["M42"]);
          expect(yield* Ref.get(observatory.loadedSequence)).toEqual({
            name: "M42",
            targetName: "M42",
          });

          const missing = yield* Effect.flip(observatory.loadSequence({ saved: "M31" }));
          expect(missing.message).toContain('"M31"');
        }),
      );
    }),
  );

  it("resolves loaded sequence name from last loaded record or NINA target names", () => {
    expect(Observatory.resolveLoadedSequenceName(undefined, undefined)).toBeUndefined();
    expect(
      Observatory.resolveLoadedSequenceName({ running: false, runningPath: [] }, undefined),
    ).toBeUndefined();
    expect(
      Observatory.resolveLoadedSequenceName(
        { running: false, runningPath: [], loadedTargets: ["IC 434"] },
        { name: "Horsehead Ha 10m", targetName: "IC 434" },
      ),
    ).toBe("Horsehead Ha 10m");
    expect(
      Observatory.resolveLoadedSequenceName(
        { running: false, runningPath: [], loadedTargets: ["M31"] },
        { name: "Horsehead Ha 10m", targetName: "IC 434" },
      ),
    ).toBe("M31");
    expect(
      Observatory.resolveLoadedSequenceName(
        { running: false, runningPath: [], loadedTargets: ["M31", "M42"] },
        undefined,
      ),
    ).toBe("M31, M42");
  });

  it.effect("starts NINA with a chosen profile when a person asks, even with auto-start off", () =>
    Effect.gen(function* () {
      const { executable } = yield* fakeExecutable;
      const host = fakeHost({ running: false, apiUp: false });
      yield* withObservatory(
        ninaSettings({ executablePath: executable, autoStart: false }),
        host,
        (observatory) => observatory.start("8c1f"),
      );
      expect(host.state.launched).toEqual([`${executable} --profileid 8c1f`]);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("routes multiple named NINA instances independently and allows parallel launch", () =>
    Effect.gen(function* () {
      const { executable } = yield* fakeExecutable;
      const upPorts = new Set<number>([1888]);
      const loadedByPort = new Map<number, string[]>();
      const launched: string[] = [];

      const http = HttpClient.make((request, url) =>
        Effect.sync(() => {
          const port = Number(url.port || "80");
          if (!upPorts.has(port)) {
            return HttpClientResponse.fromWeb(request, new Response("down", { status: 503 }));
          }
          const path = url.pathname.replace("/v2/api", "");
          if (path === "/sequence/load" && request.body._tag === "Uint8Array") {
            const list = loadedByPort.get(port) ?? [];
            list.push(JSON.parse(new TextDecoder().decode(request.body.body)).Name);
            loadedByPort.set(port, list);
          }
          const response =
            path === "/equipment/filterwheel/info"
              ? { Connected: true, AvailableFilters: [{ Name: port === 1888 ? "L" : "Ha" }] }
              : path === "/image-history" || path === "/sequence/json"
                ? []
                : path.startsWith("/equipment/")
                  ? { Connected: false }
                  : "2.2.15.0";
          return HttpClientResponse.fromWeb(
            request,
            new Response(JSON.stringify({ Response: response, Success: true })),
          );
        }),
      );
      const processes = ProcessRunner.ProcessRunner.of({
        run: () =>
          Effect.sync(() => ({
            stdout: '"NINA.exe","4242","Console","1","812,000 K"\r\n',
            stderr: "",
            code: ChildProcessSpawner.ExitCode(0),
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          })),
      });
      const spawn = (command: string, args: ReadonlyArray<string>) =>
        Effect.sync(() => {
          launched.push([command, ...args].join(" "));
          upPorts.add(1889);
        });

      const settings = ninaSettings({
        executablePath: executable,
        instances: [
          { id: "wide", name: "RedCat 51", port: 1888, profileId: "prof-wide", autoStart: true },
          { id: "deep", name: "Esprit 100", port: 1889, profileId: "prof-deep", autoStart: true },
        ],
      });

      yield* Observatory.Observatory.pipe(
        Effect.flatMap((observatory) =>
          Effect.gen(function* () {
            const list = yield* observatory.listInstances;
            expect(list).toEqual([
              { id: "wide", name: "RedCat 51", port: 1888, kind: "nina" },
              { id: "deep", name: "Esprit 100", port: 1889, kind: "nina" },
            ]);

            // Instance 2 is down on port 1889 while NINA.exe is already running for port 1888:
            // must launch parallel NINA with prof-deep instead of blocking on tasklist.exe.
            const deepDriver = yield* observatory.driverFor("deep");
            expect((yield* deepDriver.status).filters).toEqual(["Ha"]);
            expect(launched).toEqual([`${executable} --profileid prof-deep`]);

            yield* observatory.loadSequence(
              {
                name: "M42",
                target: { name: "M42", raDeg: 83.82, decDeg: -5.39 },
                exposures: [{ filter: "L", exposureSec: 60, count: 10 }],
                autofocus: true,
                center: true,
                park: true,
              },
              "wide",
            );
            expect(loadedByPort.get(1888)).toEqual(["M42"]);
            expect(loadedByPort.get(1889)).toBeUndefined();
            expect(yield* Ref.get(yield* observatory.loadedSequenceFor("wide"))).toEqual({
              name: "M42",
              targetName: "M42",
            });
            expect(yield* Ref.get(yield* observatory.loadedSequenceFor("deep"))).toBeUndefined();

            const missing = yield* Effect.flip(observatory.driverFor("nope"));
            expect(missing.reason).toBe("refused");
            expect(missing.detail).toContain("wide");
          }),
        ),
        Effect.provide(
          Layer.effect(Observatory.Observatory, Observatory.make).pipe(
            Layer.provide(
              ServerSettings.ServerSettingsService.layerTest({ observatory: settings }),
            ),
            Layer.provide(Layer.succeed(HttpClient.HttpClient, http)),
            Layer.provide(Layer.succeed(ProcessRunner.ProcessRunner, processes)),
            Layer.provide(Layer.succeed(WindowsVerbatimSpawn, spawn)),
            Layer.provide(Layer.succeed(HostProcess.Environment, {})),
            Layer.provide(NodeServices.layer),
          ),
        ),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("proxies remote rigs with bearer auth and tracks central controller per rig", () =>
    Effect.gen(function* () {
      const seenAuth: Array<string | null> = [];
      const loadedRemote: Array<unknown> = [];
      const host = fakeHost({ running: false, apiUp: false });
      const remoteHttp = HttpClient.make((request, url) =>
        Effect.sync(() => {
          seenAuth.push(request.headers["authorization"] ?? null);
          if (url.pathname === "/api/observatory/driver-status") {
            return HttpClientResponse.fromWeb(
              request,
              Response.json({
                driver: "NINA",
                devices: [],
                mount: {
                  connected: true,
                  raDeg: 83.82,
                  decDeg: -5.39,
                  altitudeDeg: 50,
                  azimuthDeg: 180,
                  sideOfPier: "east",
                  parked: false,
                  tracking: true,
                  slewing: false,
                },
                camera: { connected: true, name: "ASI2600", exposing: false },
                filters: ["Ha"],
                safe: true,
                recentImages: [],
                pierCamera: { state: "online", codec: "avc1.42C01F" },
                savedSequences: [],
              }),
            );
          }
          if (url.pathname === "/api/observatory/equipment") {
            return HttpClientResponse.fromWeb(
              request,
              Response.json({ ok: true, message: "Homed" }),
            );
          }
          if (
            url.pathname === "/api/observatory/sequence-load" &&
            request.body._tag === "Uint8Array"
          ) {
            loadedRemote.push(JSON.parse(new TextDecoder().decode(request.body.body)));
            return HttpClientResponse.fromWeb(request, Response.json({ loaded: "M42" }));
          }
          return HttpClientResponse.fromWeb(request, new Response("not found", { status: 404 }));
        }),
      );

      const settings: ObservatorySettings = {
        ...ninaSettings({}),
        provider: "none",
        remoteRigs: [
          {
            id: "pier-1",
            name: "Backyard Pier",
            url: "http://100.124.45.120:3790",
            token: "remote-secret",
          },
        ],
      };

      yield* withObservatory(settings, { ...host, http: remoteHttp }, (observatory) =>
        Effect.gen(function* () {
          expect(yield* observatory.listInstances).toEqual([
            { id: "remote:pier-1", name: "Backyard Pier", kind: "remote" },
          ]);
          const driver = yield* observatory.driverFor("remote:pier-1");
          const status = yield* driver.status;
          expect(status.filters).toEqual(["Ha"]);
          expect(yield* driver.equipment({ target: "mount", action: "home" })).toBe("Homed");

          yield* observatory.loadSequence(
            {
              name: "M42",
              target: { name: "M42", raDeg: 83.82, decDeg: -5.39 },
              exposures: [{ filter: "Ha", exposureSec: 300, count: 5 }],
              autofocus: true,
              center: true,
              park: true,
            },
            "remote:pier-1",
          );
          expect(loadedRemote).toHaveLength(1);
          expect(yield* Ref.get(yield* observatory.loadedSequenceFor("remote:pier-1"))).toEqual({
            name: "M42",
            targetName: "M42",
          });
          expect(seenAuth).toEqual([
            "Bearer remote-secret",
            "Bearer remote-secret",
            "Bearer remote-secret",
          ]);

          const unknown = yield* Effect.flip(observatory.driverFor("remote:does-not-exist"));
          expect(unknown.reason).toBe("refused");
        }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
