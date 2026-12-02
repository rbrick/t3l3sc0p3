// @effect-diagnostics globalDateInEffect:off - astronomy-engine's public API uses native Date values.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import type { ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import { allocateExposures, planNight } from "@t3tools/observatory-core/planner";
import { resolveTarget, type TargetNotFoundError } from "@t3tools/observatory-core/target";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { HttpClient } from "effect/http";

import * as Observatory from "../../../observatory/Observatory.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as PierCamera from "../../../observatory/PierCamera.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ObservatoryToolkit } from "./tools.ts";

const toFailure = (error: ObservatoryDriverError | TargetNotFoundError) =>
  new OrchestratorMcpFailure({
    code:
      error._tag === "TargetNotFoundError" || error.reason === "refused"
        ? "invalid_request"
        : "provider_unavailable",
    message: error.message,
  });

const withDriver = <A, E, R>(
  use: (
    driver: Effect.Success<Observatory.Observatory["Service"]["driver"]>,
  ) => Effect.Effect<A, E, R>,
) =>
  Observatory.Observatory.pipe(
    Effect.flatMap((observatory) => observatory.driver),
    Effect.flatMap(use),
  );

/** Makes the calling thread the rig's controller, refusing to take it from another thread unasked. */
const claimRig = Effect.fn("handlers.claimRig")(function* (takeover: boolean | undefined) {
  const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
    Effect.flatMap((context) => McpInvocationContext.requireThreadScope(context, "This tool")),
  );
  const { controller } = yield* Observatory.Observatory;
  const current = yield* Ref.get(controller);
  if (current !== undefined && current !== scope.thread.threadId && takeover !== true) {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const title = yield* threads.getThreadShell(current).pipe(
      Effect.option,
      Effect.map((shell) => Option.getOrUndefined(shell)?.title),
    );
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Thread ${title === undefined ? current : `'${title}' (${current})`} controls this rig. Tell the user and ask before taking over, then retry with takeover: true.`,
    });
  }
  yield* Ref.set(controller, scope.thread.threadId);
});

export const layer = McpToolAccess.toLayer(ObservatoryToolkit, {
  t3_observatory_camera_server: McpToolAccess.actsAsCaller(({ action }) =>
    PierCamera.PierCamera.pipe(
      Effect.flatMap((camera) => camera.server(action)),
      Effect.mapError(toFailure),
    ),
  ),
  t3_observatory_status: McpToolAccess.reads(() =>
    Effect.all({
      driver: Observatory.Observatory.pipe(Effect.flatMap((observatory) => observatory.driver)),
      settings: Observatory.Observatory.pipe(Effect.flatMap((observatory) => observatory.settings)),
      lastLoaded: Observatory.Observatory.pipe(
        Effect.flatMap((observatory) => Ref.get(observatory.loadedSequence)),
      ),
      pierCamera: PierCamera.PierCamera.pipe(Effect.flatMap((camera) => camera.status)),
    }).pipe(
      Effect.flatMap(({ driver, settings, lastLoaded, pierCamera }) =>
        driver.status.pipe(Effect.map((status) => ({ status, settings, lastLoaded, pierCamera }))),
      ),
      Effect.map(({ status, settings, lastLoaded, pierCamera }) => {
        const loadedSequence = Observatory.resolveLoadedSequenceName(status.sequence, lastLoaded);
        return {
          driver: status.driver,
          devices: status.devices,
          pierCamera: {
            state: pierCamera.state,
            ...(pierCamera.state === "offline" ? { detail: pierCamera.detail } : {}),
          },
          ...(status.site === undefined ? {} : { site: status.site }),
          mount: status.mount,
          camera: {
            connected: status.camera.connected,
            name: status.camera.name,
            exposing: status.camera.exposing,
            ...(status.camera.temperatureC === undefined
              ? {}
              : { temperatureC: status.camera.temperatureC }),
          },
          filters: status.filters,
          ...(status.safe === undefined ? {} : { safe: status.safe }),
          savedSequences: settings.sequences.map((sequence) => sequence.name),
          ...(loadedSequence === undefined ? {} : { loadedSequence }),
          ...(status.sequence?.running === true
            ? { runningPath: status.sequence.runningPath }
            : {}),
          recentImages: status.recentImages.map((image) => ({
            takenAt: image.takenAt,
            targetName: image.targetName,
            filter: image.filter,
            exposureSec: image.exposureSec,
            ...(image.hfr === undefined ? {} : { hfr: image.hfr }),
            ...(image.stars === undefined ? {} : { stars: image.stars }),
          })),
        };
      }),
      Effect.mapError(toFailure),
    ),
  ),

  t3_observatory_plan: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const driver = yield* observatory.driver;
      const status = yield* driver.status;
      if (status.site === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "provider_unavailable",
          message: "Connect the mount so its site coordinates are known, then plan again.",
        });
      }
      const from = input.from === undefined ? new Date() : new Date(input.from);
      if (Number.isNaN(from.getTime())) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `\`from\` is not an ISO time: ${input.from}`,
        });
      }
      const target = yield* resolveTarget(input.target).pipe(
        Effect.provideService(HttpClient.HttpClient, observatory.http),
      );
      const night = planNight({
        site: status.site,
        target,
        from,
        minAltitudeDeg: input.minAltitudeDeg ?? 30,
      });
      const exposures = allocateExposures({
        windowMinutes: night.window?.minutes ?? 0,
        filters: input.filters,
        setupMinutes: input.setupMinutes ?? 15,
        overheadSec: input.overheadSec ?? 8,
      });
      return {
        target,
        site: status.site,
        ...(night.dark === undefined
          ? {}
          : { dark: { start: night.dark.start.toISOString(), end: night.dark.end.toISOString() } }),
        ...(night.window === undefined
          ? {}
          : {
              window: {
                start: night.window.start.toISOString(),
                end: night.window.end.toISOString(),
                minutes: Math.round(night.window.minutes),
                peakAltitudeDeg: Math.round(night.window.peakAltitudeDeg * 10) / 10,
              },
            }),
        moon: {
          illumination: Math.round(night.moon.illumination * 100) / 100,
          separationDeg: Math.round(night.moon.separationDeg),
        },
        exposures,
      };
    }).pipe(
      Effect.catchTags({
        ObservatoryDriverError: (error) => Effect.fail(toFailure(error)),
        TargetNotFoundError: (error) => Effect.fail(toFailure(error)),
      }),
    ),
  ),

  t3_observatory_frame: McpToolAccess.reads(({ target, raDeg, decDeg, positionAngleDeg }) =>
    Effect.succeed({
      block: [
        "```t3-frame",
        JSON.stringify({ target, raDeg, decDeg, positionAngleDeg: positionAngleDeg ?? 0 }),
        "```",
      ].join("\n"),
    }),
  ),

  t3_observatory_sequence_read: McpToolAccess.reads(() =>
    withDriver((driver) => driver.readSequence).pipe(
      Effect.map((sequence) => ({ sequence })),
      Effect.catchTags({ ObservatoryDriverError: (error) => Effect.fail(toFailure(error)) }),
    ),
  ),

  t3_observatory_sequence_load: McpToolAccess.actsAsCaller(({ saved, sequence, save, takeover }) =>
    Effect.gen(function* () {
      if ((saved === undefined) === (sequence === undefined)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Give exactly one of `saved` or `sequence`.",
        });
      }
      yield* claimRig(takeover);
      const observatory = yield* Observatory.Observatory;
      const loaded = yield* observatory.loadSequence(sequence ?? { saved: saved ?? "" });
      if (save !== false && sequence !== undefined) yield* observatory.saveSequence(sequence);
      return { loaded: loaded.name };
    }).pipe(Effect.catchTags({ ObservatoryDriverError: (error) => Effect.fail(toFailure(error)) })),
  ),

  t3_observatory_sequence_run: McpToolAccess.actsAsCaller(({ action, takeover }) =>
    Effect.gen(function* () {
      yield* claimRig(takeover);
      const observatory = yield* Observatory.Observatory;
      const driver = yield* observatory.driver;
      if (action === "start" && (yield* driver.status).safe === false) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The safety monitor reports unsafe conditions; the sequence was not started.",
        });
      }
      yield* driver.runSequence(action);
      return { action };
    }).pipe(Effect.catchTags({ ObservatoryDriverError: (error) => Effect.fail(toFailure(error)) })),
  ),

  t3_observatory_mount: McpToolAccess.actsAsCaller(({ action, target, center, takeover }) =>
    Effect.gen(function* () {
      yield* claimRig(takeover);
      const observatory = yield* Observatory.Observatory;
      const driver = yield* observatory.driver;
      if (action !== "slew") {
        return yield* driver.mount({ action });
      }
      if (target === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "A slew needs `target`.",
        });
      }
      return yield* driver.mount({ action, target, center: center ?? false });
    }).pipe(
      Effect.map((result) => ({ result })),
      Effect.catchTags({ ObservatoryDriverError: (error) => Effect.fail(toFailure(error)) }),
    ),
  ),
});
