import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type { ObservatoryDriver } from "@t3tools/observatory-core/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";

import * as Observatory from "../../../observatory/Observatory.ts";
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

const makeDeps = (controller: Ref.Ref<ThreadId | undefined>, callerThreadId: ThreadId) => {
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
      sequence: { running: false, runningPath: [] },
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
      controller,
      driver: Effect.succeed(driver),
      connected: Effect.succeed(driver),
      loadSequence: () => Effect.succeed(sequence),
      saveSequence: () => Effect.void,
      images: {
        annotate: (recentImages) =>
          Effect.succeed({
            recentImages: recentImages.map((image) => ({ ...image, previewState: "idle" })),
            imageQueue: { queuedIndices: [], readyCount: 0, failedCount: 0 },
          }),
        request: () => Effect.succeed({ status: "failed", detail: "unused" }),
      },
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
  params: Parameters<ObservatoryToolkit["Service"]["handle"]>[1],
) => {
  const deps = makeDeps(controller, callerThreadId);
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
