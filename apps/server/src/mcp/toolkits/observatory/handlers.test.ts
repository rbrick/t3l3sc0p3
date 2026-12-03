import { describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_OBSERVATORY_SETTINGS,
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import type { ImageSummary, ObservatoryDriver } from "@t3tools/observatory-core/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as Observatory from "../../../observatory/Observatory.ts";
import type { ObservatoryImageQueue } from "@t3tools/observatory-nina/ObservatoryImageQueue";
import * as PierCamera from "../../../observatory/PierCamera.ts";
import * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as ObservatoryHandlers from "./handlers.ts";
import { ObservatoryToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:observatory-test");
const threadA = ThreadId.make("thread:observatory-a");
const threadB = ThreadId.make("thread:observatory-b");

const sequence = {
  name: "M42",
  target: { name: "M42", raDeg: 83.82, decDeg: -5.39 },
  exposures: [{ filter: "L", exposureSec: 60, count: 10 }],
  autofocus: true,
  center: true,
  park: true,
};

const makeDeps = (
  controller: Ref.Ref<ThreadId | undefined>,
  callerThreadId: ThreadId,
  options: {
    readonly loadedSequence?: Observatory.LoadedSequenceRecord | undefined;
    readonly loadedTargets?: ReadonlyArray<string> | undefined;
    readonly savedCalls?: Array<string>;
    readonly instances?: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly port: number;
    }>;
  } = {},
) => {
  const loadedSequenceRef = Ref.makeUnsafe(options.loadedSequence);
  const instances = options.instances ?? [{ id: "default", name: "NINA", port: 1888 }];
  const driver: ObservatoryDriver["Service"] = {
    name: "NINA",
    ping: Effect.void,
    status: Effect.succeed({
      driver: "NINA",
      devices: [],
      site: undefined,
      mount: {
        connected: true,
        raDeg: 0,
        decDeg: 0,
        altitudeDeg: 45,
        azimuthDeg: 180,
        sideOfPier: "east",
        parked: false,
        tracking: true,
        slewing: false,
      },
      camera: { connected: true, name: "Cam", temperatureC: -10, exposing: false },
      filters: ["L"],
      safe: true,
      sequence: {
        running: false,
        runningPath: [],
        ...(options.loadedTargets === undefined ? {} : { loadedTargets: options.loadedTargets }),
      },
      recentImages: [],
      optics: undefined,
    }),
    mount: () => Effect.succeed("Slewed."),
    equipment: () => Effect.succeed("Done."),
    readSequence: Effect.succeed({}),
    loadSequence: () => Effect.void,
    image: () => Effect.succeed(Uint8Array.of()),
    guiding: Effect.succeed(undefined),
    runSequence: () => Effect.void,
  };
  const images: ObservatoryImageQueue = {
    annotate: (recentImages: ReadonlyArray<ImageSummary>) =>
      Effect.succeed({
        recentImages: recentImages.map((image) => ({
          ...image,
          previewState: "idle" as const,
        })),
        imageQueue: { queuedIndices: [], readyCount: 0, failedCount: 0 },
      }),
    request: () => Effect.succeed({ status: "failed" as const, detail: "unused" }),
  };

  return Layer.mergeAll(
    Layer.succeed(McpInvocationContext.McpInvocationContext, {
      environmentId,
      requestNamespace: `provider:${callerThreadId}`,
      thread: {
        threadId: callerThreadId,
        providerSessionId: `provider:${callerThreadId}`,
        providerInstanceId: ProviderInstanceId.make("codex"),
      },
      client: undefined,
      capabilities: new Set(["orchestration" as const]),
      issuedAt: 0,
    }),
    Layer.mock(ThreadManagement.ThreadManagementService)({
      getThreadShell: (id) =>
        Effect.succeed({
          ...liveThreadShell(id),
          title: id === threadA ? "Orion night" : "Andromeda check",
        }),
    }),
    Layer.mock(Observatory.Observatory)({
      targets: (query) =>
        Effect.succeed({
          evaluatedAt: "2026-12-03T04:00:00.000Z",
          moon: { illumination: 0.312, altitudeDeg: -40.25 },
          fov: { widthDeg: 2.99, heightDeg: 2 },
          targets: [
            {
              id: "Sh2-129",
              name: "Flying Bat Nebula",
              kind: "emission" as const,
              raDeg: 317.93712,
              decDeg: 59.96111,
              majorArcmin: 140,
              minorArcmin: 140,
              aliases: [],
              altitudeDeg: 62.345,
              azimuthDeg: 320,
              minutesUp: 250,
              fill: 1.16667,
              moonSeparationDeg: 101.6,
            },
          ].slice(0, query.limit ?? 24),
          total: 140,
        }),
      controller,
      loadedSequence: loadedSequenceRef,
      controllerFor: () => Effect.succeed(controller),
      loadedSequenceFor: () => Effect.succeed(loadedSequenceRef),
      listInstances: Effect.succeed(instances.map((item) => ({ ...item, kind: "nina" as const }))),
      resolveInstance: (id) => {
        const match = id ? instances.find((item) => item.id === id) : instances[0];
        return Effect.succeed({
          id: match?.id ?? "default",
          name: match?.name ?? "NINA",
          port: match?.port ?? 1888,
          profileId: "",
          autoStart: true,
        });
      },
      settings: Effect.succeed({ ...DEFAULT_OBSERVATORY_SETTINGS, sequences: [sequence] }),
      driver: Effect.succeed(driver),
      driverFor: () => Effect.succeed(driver),
      connected: Effect.succeed(driver),
      connectedFor: () => Effect.succeed(driver),
      loadSequence: (input) =>
        Effect.gen(function* () {
          const resolved = "saved" in input ? sequence : input;
          yield* Ref.set(loadedSequenceRef, {
            name: resolved.name,
            targetName: resolved.target.name,
          });
          return resolved;
        }),
      saveSequence: (saved) =>
        Effect.sync(() => {
          options.savedCalls?.push(saved.name);
        }),
      images,
      imagesFor: () => Effect.succeed(images),
      http: HttpClient.make(() => Effect.die("unused")),
    }),
    Layer.mock(PierCamera.PierCamera)({
      status: Effect.succeed({ state: "notConfigured" }),
      server: () => Effect.succeed({ running: false }),
    }),
  ).pipe(Layer.provideMerge(FetchHttpClient.layer));
};

const callAs = <Name extends keyof typeof ObservatoryToolkit.tools>(
  controller: Ref.Ref<ThreadId | undefined>,
  callerThreadId: ThreadId,
  name: Name,
  params: Record<string, unknown>,
  options: Parameters<typeof makeDeps>[2] = {},
) => {
  const deps = makeDeps(controller, callerThreadId, options);
  return Effect.gen(function* () {
    const toolkit = yield* ObservatoryToolkit;
    const chunks = yield* toolkit
      .handle(name as never, params as never)
      .pipe(Stream.unwrap, Stream.runCollect);
    return chunks.at(-1);
  }).pipe(
    Effect.provide(
      McpToolAccess.HandlersLayer.layer(ObservatoryHandlers.layer).pipe(Layer.provideMerge(deps)),
    ),
  );
};

describe("observatory MCP takeover", () => {
  it.effect(
    "claims the rig on mutating calls and refuses another thread until takeover: true",
    () =>
      Effect.gen(function* () {
        const controller = yield* Ref.make<ThreadId | undefined>(undefined);

        const first = yield* callAs(controller, threadA, "t3_observatory_sequence_load", {
          sequence,
        });
        expect(first?.isFailure).toBe(false);
        expect(yield* Ref.get(controller)).toBe(threadA);

        for (const call of [
          ["t3_observatory_sequence_run", { action: "start" }] as const,
          ["t3_observatory_sequence_load", { sequence }] as const,
          ["t3_observatory_mount", { action: "park" }] as const,
        ]) {
          const refused = yield* callAs(controller, threadB, call[0], call[1]);
          expect(refused?.isFailure).toBe(true);
          expect(refused?.result).toMatchObject({
            code: "invalid_request",
            message: expect.stringContaining("Orion night"),
          });
          expect(refused?.result).toMatchObject({
            message: expect.stringContaining("takeover: true"),
          });
          expect(yield* Ref.get(controller)).toBe(threadA);
        }

        const taken = yield* callAs(controller, threadB, "t3_observatory_sequence_run", {
          action: "start",
          takeover: true,
        });
        expect(taken?.isFailure).toBe(false);
        expect(yield* Ref.get(controller)).toBe(threadB);

        yield* Ref.set(controller, undefined);
        const reclaimed = yield* callAs(controller, threadA, "t3_observatory_mount", {
          action: "unpark",
        });
        expect(reclaimed?.isFailure).toBe(false);
        expect(yield* Ref.get(controller)).toBe(threadA);
      }),
  );
});

describe("observatory MCP framing", () => {
  it.effect("returns a t3-frame block the chat renders as a framing card", () =>
    Effect.gen(function* () {
      const controller = yield* Ref.make<ThreadId | undefined>(undefined);
      const framed = yield* callAs(controller, threadA, "t3_observatory_frame", {
        target: "Horsehead Nebula",
        raDeg: 85.25,
        decDeg: -2.46,
      });
      expect(framed?.isFailure).toBe(false);
      const { block } = framed!.result as { block: string };
      expect(block.startsWith("```t3-frame\n")).toBe(true);
      expect(JSON.parse(block.split("\n")[1]!)).toEqual({
        target: "Horsehead Nebula",
        raDeg: 85.25,
        decDeg: -2.46,
        positionAngleDeg: 0,
      });
      // Framing reads only; it never claims the rig.
      expect(yield* Ref.get(controller)).toBeUndefined();
    }),
  );
});

describe("observatory MCP target selector", () => {
  it.effect("lists targets compactly with a t3-targets block for preview cards", () =>
    Effect.gen(function* () {
      const controller = yield* Ref.make<ThreadId | undefined>(undefined);
      const found = yield* callAs(controller, threadA, "t3_observatory_targets", {
        kinds: ["emission"],
      });
      expect(found?.isFailure).toBe(false);
      const result = found!.result as {
        targets: ReadonlyArray<unknown>;
        total: number;
        block: string;
      };
      expect(result.total).toBe(140);
      expect(result.targets[0]).toEqual({
        id: "Sh2-129",
        name: "Flying Bat Nebula",
        kind: "emission",
        raDeg: 317.9371,
        decDeg: 59.9611,
        sizeArcmin: 140,
        altitudeDeg: 62.3,
        hoursUp: 4.2,
        fill: 1.17,
        moonSeparationDeg: 102,
      });
      expect(result.block.startsWith("```t3-targets\n")).toBe(true);
      expect(JSON.parse(result.block.split("\n")[1]!)).toMatchObject({
        fov: { widthDeg: 2.99, heightDeg: 2 },
        targets: [{ id: "Sh2-129" }],
      });
      expect(yield* Ref.get(controller)).toBeUndefined();
    }),
  );
});

describe("observatory sequence saving and status", () => {
  it.effect("saves new sequences loaded by agents unless save: false is given", () =>
    Effect.gen(function* () {
      const controller = yield* Ref.make<ThreadId | undefined>(undefined);
      const savedCalls: Array<string> = [];

      const defaultLoad = yield* callAs(
        controller,
        threadA,
        "t3_observatory_sequence_load",
        { sequence },
        { savedCalls },
      );
      expect(defaultLoad?.isFailure).toBe(false);
      expect(savedCalls).toEqual(["M42"]);

      const oneOff = yield* callAs(
        controller,
        threadA,
        "t3_observatory_sequence_load",
        { sequence: { ...sequence, name: "M42 OneOff" }, save: false },
        { savedCalls },
      );
      expect(oneOff?.isFailure).toBe(false);
      expect(savedCalls).toEqual(["M42"]);

      const bySaved = yield* callAs(
        controller,
        threadA,
        "t3_observatory_sequence_load",
        { saved: "M42" },
        { savedCalls },
      );
      expect(bySaved?.isFailure).toBe(false);
      expect(savedCalls).toEqual(["M42"]);
    }),
  );

  it.effect("reports loadedSequence in status when NINA reports loaded targets", () =>
    Effect.gen(function* () {
      const controller = yield* Ref.make<ThreadId | undefined>(undefined);
      const matched = yield* callAs(
        controller,
        threadA,
        "t3_observatory_status",
        { environmentId },
        {
          loadedSequence: { name: "Horsehead Ha 10m", targetName: "Horsehead Nebula" },
          loadedTargets: ["Horsehead Nebula"],
        },
      );
      expect(matched?.isFailure).toBe(false);
      expect((matched?.result as { loadedSequence?: string } | undefined)?.loadedSequence).toBe(
        "Horsehead Ha 10m",
      );

      const fallback = yield* callAs(
        controller,
        threadA,
        "t3_observatory_status",
        { environmentId },
        { loadedTargets: ["NGC 7000"] },
      );
      expect(fallback?.isFailure).toBe(false);
      expect((fallback?.result as { loadedSequence?: string } | undefined)?.loadedSequence).toBe(
        "NGC 7000",
      );

      const empty = yield* callAs(controller, threadA, "t3_observatory_status", { environmentId });
      expect(empty?.isFailure).toBe(false);
      expect(
        (empty?.result as { loadedSequence?: string } | undefined)?.loadedSequence,
      ).toBeUndefined();
    }),
  );

  it.effect(
    "lists multiple instances on status and requires explicit `instance` on mutating calls",
    () =>
      Effect.gen(function* () {
        const controller = yield* Ref.make<ThreadId | undefined>(undefined);
        const instances = [
          { id: "widefield", name: "RedCat 51", port: 1888 },
          { id: "deep", name: "Esprit 100", port: 1889 },
        ];

        const status = yield* callAs(
          controller,
          threadA,
          "t3_observatory_status",
          { environmentId },
          { instances },
        );
        expect(status?.isFailure).toBe(false);
        expect(status?.result).toMatchObject({
          instanceId: "widefield",
          instanceName: "RedCat 51",
          instances: [
            { id: "widefield", name: "RedCat 51", port: 1888, kind: "nina" },
            { id: "deep", name: "Esprit 100", port: 1889, kind: "nina" },
          ],
        });

        const ambiguous = yield* callAs(
          controller,
          threadA,
          "t3_observatory_mount",
          { action: "park" },
          { instances },
        );
        expect(ambiguous?.isFailure).toBe(true);
        expect(ambiguous?.result).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("widefield"),
        });

        const targeted = yield* callAs(
          controller,
          threadA,
          "t3_observatory_mount",
          { action: "park", instance: "deep" },
          { instances },
        );
        expect(targeted?.isFailure).toBe(false);
      }),
  );
});
