// @effect-diagnostics globalDateInEffect:off - astronomy-engine's public API uses native Date values.
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import type { ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import { allocateExposures, planNight } from "@t3tools/observatory-core/planner";
import { resolveTarget, type TargetNotFoundError } from "@t3tools/observatory-core/target";
import * as Effect from "effect/Effect";
import { HttpClient } from "effect/http";

import * as Observatory from "../../../observatory/Observatory.ts";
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
  rig: string | undefined,
  use: (
    driver: Effect.Success<ReturnType<Observatory.Observatory["Service"]["driver"]>>["driver"],
  ) => Effect.Effect<A, E, R>,
) =>
  Observatory.Observatory.pipe(
    Effect.flatMap((observatory) => observatory.driver(rig)),
    Effect.flatMap(({ driver }) => use(driver)),
  );

const requireTemplates = (driver: { readonly name: string; readonly sequencing: string }) =>
  driver.sequencing === "templates"
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "capability_denied",
          message: `${driver.name} has no sequencer to load templates into.`,
        }),
      );

export const layer = McpToolAccess.toLayer(ObservatoryToolkit, {
  t3_observatory_status: McpToolAccess.reads(({ rig }) =>
    Observatory.Observatory.pipe(
      Effect.flatMap((observatory) =>
        Effect.all({ selected: observatory.driver(rig), availableRigs: observatory.rigs }),
      ),
      Effect.flatMap(({ selected, availableRigs }) =>
        Effect.all({
          rig: Effect.succeed({ id: selected.id, name: selected.name }),
          availableRigs: Effect.succeed(availableRigs),
          status: selected.driver.status,
          templates:
            selected.driver.sequencing === "templates"
              ? selected.driver.listTemplates
              : Effect.succeed<ReadonlyArray<string>>([]),
          sequencing: Effect.succeed(selected.driver.sequencing),
        }),
      ),
      Effect.map(({ rig, availableRigs, status, templates, sequencing }) => ({
        rig,
        availableRigs,
        driver: status.driver,
        sequencing,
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
        templates,
      })),
      Effect.mapError(toFailure),
    ),
  ),

  t3_observatory_plan: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const { driver } = yield* observatory.driver(input.rig);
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

  t3_observatory_sequence_read: McpToolAccess.reads(({ rig }) =>
    withDriver(rig, (driver) =>
      requireTemplates(driver).pipe(Effect.andThen(driver.readSequence)),
    ).pipe(
      Effect.map((sequence) => ({ sequence })),
      Effect.catchTags({ ObservatoryDriverError: (error) => Effect.fail(toFailure(error)) }),
    ),
  ),

  t3_observatory_sequence_prepare: McpToolAccess.actsAsCaller(({ rig, template, target, edits }) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const { driver } = yield* observatory.driver(rig);
      yield* requireTemplates(driver);
      yield* driver.prepareSequence({ template, target, edits: edits ?? [] });
    }).pipe(
      Effect.as({ prepared: true }),
      Effect.catchTags({ ObservatoryDriverError: (error) => Effect.fail(toFailure(error)) }),
    ),
  ),

  t3_observatory_sequence_run: McpToolAccess.actsAsCaller(({ rig, action }) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const { driver } = yield* observatory.driver(rig);
      yield* requireTemplates(driver);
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

  t3_observatory_camera_status: McpToolAccess.reads(({ rig }) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const selected = yield* observatory.rig(rig);
      const status = yield* (yield* PierCamera.PierCamera).status(selected.id);
      return {
        rig: selected.id,
        state: status.state,
        ...(status.state === "online" && status.codec !== undefined ? { codec: status.codec } : {}),
        ...(status.state === "offline" ? { detail: status.detail } : {}),
      };
    }).pipe(Effect.mapError(toFailure)),
  ),

  t3_observatory_mount: McpToolAccess.actsAsCaller(({ rig, action, target, center }) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const { driver } = yield* observatory.driver(rig);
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
