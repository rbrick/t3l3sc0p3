// @effect-diagnostics globalDateInEffect:off - astronomy-engine's public API uses native Date values.
import { OrchestratorMcpFailure, parseRemoteRigTarget } from "@t3tools/contracts";
import type { ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import { allocateExposures, planNight } from "@t3tools/observatory-core/planner";
import { resolveTarget, type TargetNotFoundError } from "@t3tools/observatory-core/target";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { HttpClient } from "effect/http";

import * as Observatory from "../../../observatory/Observatory.ts";
import {
  proxyRemoteCameraServer,
  proxyRemoteDriverStatus,
  resolveRemoteRigFromSettings,
} from "../../../observatory/RemoteRigProxy.ts";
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

/**
 * Resolves which NINA instance / remote rig an MCP call targets. Mutating and instance-specific
 * tools fail cleanly when multiple instances exist and none was named.
 */
const resolveMcpInstance = Effect.fn("handlers.resolveMcpInstance")(function* (
  instance: string | undefined,
  options: { readonly allowImplicitFirst?: boolean } = {},
) {
  const observatory = yield* Observatory.Observatory;
  const instances = yield* observatory.listInstances.pipe(Effect.orElseSucceed(() => []));
  const trimmed = instance?.trim();
  if (trimmed !== undefined && trimmed !== "") return trimmed;
  if (instances.length > 1 && options.allowImplicitFirst !== true) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Multiple rigs/instances are configured (${instances.map((i) => `${i.id} (${i.name})`).join(", ")}). Pass \`instance\` to choose which one.`,
    });
  }
  return instances[0]?.id;
});

/** Makes the calling thread the rig's controller, refusing to take it from another thread unasked. */
const claimRig = Effect.fn("handlers.claimRig")(function* (
  takeover: boolean | undefined,
  instanceId: string | undefined,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext.pipe(
    Effect.flatMap((context) => McpInvocationContext.requireThreadScope(context, "This tool")),
  );
  const observatory = yield* Observatory.Observatory;
  const controller = yield* observatory.controllerFor(instanceId).pipe(Effect.mapError(toFailure));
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
  t3_observatory_camera_server: McpToolAccess.actsAsCaller(({ action, instance }) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const targetInstance = yield* resolveMcpInstance(instance);
      const settings = yield* observatory.settings.pipe(Effect.option);
      const remote =
        settings._tag === "Some"
          ? resolveRemoteRigFromSettings(settings.value, targetInstance)
          : undefined;
      if (remote !== undefined) {
        return yield* proxyRemoteCameraServer(
          observatory.http,
          remote.rig,
          action,
          remote.subInstance,
        );
      }
      if (parseRemoteRigTarget(targetInstance) !== undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Unknown remote rig "${targetInstance}".`,
        });
      }
      return yield* PierCamera.PierCamera.pipe(Effect.flatMap((camera) => camera.server(action)));
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "ObservatoryDriverError" ? toFailure(error) : error,
      ),
    ),
  ),
  t3_observatory_status: McpToolAccess.reads(({ instance }) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const targetInstance = yield* resolveMcpInstance(instance, { allowImplicitFirst: true });
      const [settings, instances] = yield* Effect.all([
        observatory.settings,
        observatory.listInstances,
      ]);
      const remote = resolveRemoteRigFromSettings(settings, targetInstance);
      if (remote !== undefined) {
        const [remoteStatus, lastLoaded] = yield* Effect.all([
          proxyRemoteDriverStatus(observatory.http, remote.rig, remote.subInstance),
          observatory.loadedSequenceFor(targetInstance).pipe(Effect.flatMap(Ref.get)),
        ]);
        const loadedSequence =
          Observatory.resolveLoadedSequenceName(remoteStatus.sequence, lastLoaded) ??
          remoteStatus.loadedSequence;
        return {
          instanceId: remote.targetId,
          instanceName: remote.rig.name,
          ...(instances.length === 0 ? {} : { instances }),
          driver: remoteStatus.driver,
          devices: remoteStatus.devices,
          pierCamera: {
            state: remoteStatus.pierCamera.state,
            ...(remoteStatus.pierCamera.detail === undefined
              ? {}
              : { detail: remoteStatus.pierCamera.detail }),
          },
          ...(remoteStatus.site === undefined ? {} : { site: remoteStatus.site }),
          mount: remoteStatus.mount,
          camera: {
            connected: remoteStatus.camera.connected,
            name: remoteStatus.camera.name,
            exposing: remoteStatus.camera.exposing,
            ...(remoteStatus.camera.temperatureC === undefined
              ? {}
              : { temperatureC: remoteStatus.camera.temperatureC }),
          },
          filters: remoteStatus.filters,
          ...(remoteStatus.safe === undefined ? {} : { safe: remoteStatus.safe }),
          savedSequences: settings.sequences
            .filter(
              (sequence) =>
                sequence.instanceId === undefined || sequence.instanceId === remote.targetId,
            )
            .map((sequence) => sequence.name),
          ...(loadedSequence === undefined ? {} : { loadedSequence }),
          ...(remoteStatus.sequence?.running === true
            ? { runningPath: remoteStatus.sequence.runningPath }
            : {}),
          recentImages: remoteStatus.recentImages.map((image) => ({
            takenAt: image.takenAt,
            targetName: image.targetName,
            filter: image.filter,
            exposureSec: image.exposureSec,
            ...(image.hfr === undefined ? {} : { hfr: image.hfr }),
            ...(image.stars === undefined ? {} : { stars: image.stars }),
          })),
        };
      }
      const [driver, lastLoaded, pierCamera] = yield* Effect.all([
        observatory.driverFor(targetInstance),
        observatory.loadedSequenceFor(targetInstance).pipe(Effect.flatMap(Ref.get)),
        PierCamera.PierCamera.pipe(Effect.flatMap((camera) => camera.status)),
      ]);
      const resolvedInstance = instances.find((item) => item.id === targetInstance);
      const status = yield* driver.status;
      const loadedSequence = Observatory.resolveLoadedSequenceName(status.sequence, lastLoaded);
      return {
        ...(resolvedInstance === undefined
          ? {}
          : { instanceId: resolvedInstance.id, instanceName: resolvedInstance.name }),
        ...(instances.length === 0 ? {} : { instances }),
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
        savedSequences: settings.sequences
          .filter(
            (sequence) =>
              sequence.instanceId === undefined ||
              resolvedInstance === undefined ||
              sequence.instanceId === resolvedInstance.id,
          )
          .map((sequence) => sequence.name),
        ...(loadedSequence === undefined ? {} : { loadedSequence }),
        ...(status.sequence?.running === true ? { runningPath: status.sequence.runningPath } : {}),
        recentImages: status.recentImages.map((image) => ({
          takenAt: image.takenAt,
          targetName: image.targetName,
          filter: image.filter,
          exposureSec: image.exposureSec,
          ...(image.hfr === undefined ? {} : { hfr: image.hfr }),
          ...(image.stars === undefined ? {} : { stars: image.stars }),
        })),
      };
    }).pipe(
      Effect.mapError((error) =>
        error._tag === "ObservatoryDriverError" ? toFailure(error) : error,
      ),
    ),
  ),

  t3_observatory_plan: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const targetInstance = yield* resolveMcpInstance(input.instance);
      const driver = yield* observatory.driverFor(targetInstance);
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

  t3_observatory_targets: McpToolAccess.reads(({ instance, limit, ...query }) =>
    Effect.gen(function* () {
      const observatory = yield* Observatory.Observatory;
      const targetInstance = yield* resolveMcpInstance(instance);
      const found = yield* observatory.targets({ ...query, limit: limit ?? 8 }, targetInstance);
      const round = (value: number, digits = 1) => Number(value.toFixed(digits));
      const targets = found.targets.map((target) => ({
        id: target.id,
        ...(target.name === undefined ? {} : { name: target.name }),
        kind: target.kind,
        raDeg: round(target.raDeg, 4),
        decDeg: round(target.decDeg, 4),
        sizeArcmin: target.majorArcmin,
        altitudeDeg: round(target.altitudeDeg),
        hoursUp: round(target.minutesUp / 60),
        ...(target.fill === undefined ? {} : { fill: round(target.fill, 2) }),
        moonSeparationDeg: Math.round(target.moonSeparationDeg),
      }));
      return {
        evaluatedAt: found.evaluatedAt,
        moon: {
          illumination: round(found.moon.illumination, 2),
          altitudeDeg: round(found.moon.altitudeDeg),
        },
        targets,
        total: found.total,
        block: [
          "```t3-targets",
          JSON.stringify({ ...(found.fov === undefined ? {} : { fov: found.fov }), targets }),
          "```",
        ].join("\n"),
      };
    }).pipe(Effect.catchTags({ ObservatoryDriverError: (error) => Effect.fail(toFailure(error)) })),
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

  t3_observatory_sequence_read: McpToolAccess.reads(({ instance }) =>
    Effect.gen(function* () {
      const targetInstance = yield* resolveMcpInstance(instance);
      const observatory = yield* Observatory.Observatory;
      const driver = yield* observatory.driverFor(targetInstance);
      const sequence = yield* driver.readSequence;
      return { sequence };
    }).pipe(Effect.catchTags({ ObservatoryDriverError: (error) => Effect.fail(toFailure(error)) })),
  ),

  t3_observatory_sequence_load: McpToolAccess.actsAsCaller(
    ({ saved, sequence, save, takeover, instance }) =>
      Effect.gen(function* () {
        if ((saved === undefined) === (sequence === undefined)) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Give exactly one of `saved` or `sequence`.",
          });
        }
        const targetInstance = yield* resolveMcpInstance(instance);
        yield* claimRig(takeover, targetInstance);
        const observatory = yield* Observatory.Observatory;
        const loaded = yield* observatory.loadSequence(
          sequence ?? { saved: saved ?? "" },
          targetInstance,
        );
        if (save !== false && sequence !== undefined) {
          const explicitInstance = instance?.trim();
          const scopedInstanceId =
            explicitInstance && explicitInstance !== ""
              ? explicitInstance
              : targetInstance !== undefined && targetInstance !== "default"
                ? targetInstance
                : undefined;
          yield* observatory.saveSequence(
            scopedInstanceId !== undefined && sequence.instanceId === undefined
              ? { ...sequence, instanceId: scopedInstanceId }
              : sequence,
          );
        }
        return { loaded: loaded.name };
      }).pipe(
        Effect.catchTags({ ObservatoryDriverError: (error) => Effect.fail(toFailure(error)) }),
      ),
  ),

  t3_observatory_sequence_run: McpToolAccess.actsAsCaller(({ action, takeover, instance }) =>
    Effect.gen(function* () {
      const targetInstance = yield* resolveMcpInstance(instance);
      yield* claimRig(takeover, targetInstance);
      const observatory = yield* Observatory.Observatory;
      const driver = yield* observatory.driverFor(targetInstance);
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

  t3_observatory_mount: McpToolAccess.actsAsCaller(
    ({ action, target, center, takeover, instance }) =>
      Effect.gen(function* () {
        const targetInstance = yield* resolveMcpInstance(instance);
        yield* claimRig(takeover, targetInstance);
        const observatory = yield* Observatory.Observatory;
        const driver = yield* observatory.driverFor(targetInstance);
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
