import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentHttpApi,
  type ObservatoryStatus,
} from "@t3tools/contracts";
import { ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import { resolveTarget } from "@t3tools/observatory-core/target";
import { HttpClient } from "effect/http";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInvalidRequest,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as Observatory from "./Observatory.ts";
import * as PierCamera from "./PierCamera.ts";

const pierCameraState = (status: PierCamera.PierCameraStatus): ObservatoryStatus["pierCamera"] => ({
  state: status.state,
  ...(status.state === "online" && status.codec !== undefined ? { codec: status.codec } : {}),
  ...(status.state === "offline" ? { detail: status.detail } : {}),
});

/** Never fails on a down rig: the status itself says what is offline and why. */
const readStatus = Effect.fn("observatory.readStatus")(function* (instanceId?: string) {
  const observatory = yield* Observatory.Observatory;
  const pierCamera = yield* PierCamera.PierCamera;
  const camera = yield* pierCamera.status.pipe(
    Effect.map(pierCameraState),
    Effect.orElseSucceed((): ObservatoryStatus["pierCamera"] => ({ state: "notConfigured" })),
  );
  const settings = yield* observatory.settings.pipe(Effect.option);
  if (settings._tag === "None" || settings.value.provider === "none") {
    return { control: { state: "notConfigured" }, devices: [], pierCamera: camera } as const;
  }
  const instances = yield* observatory.listInstances.pipe(Effect.orElseSucceed(() => []));
  const resolvedInstance = yield* observatory.resolveInstance(instanceId).pipe(Effect.option);
  const instanceMeta = {
    ...(resolvedInstance._tag === "Some"
      ? { instanceId: resolvedInstance.value.id, instanceName: resolvedInstance.value.name }
      : {}),
    ...(instances.length > 0 ? { instances } : {}),
  };
  // Reading status never launches the software: a dashboard refreshing would reopen a closed NINA.
  const lastLoaded = yield* observatory.loadedSequenceFor(instanceId).pipe(
    Effect.flatMap(Ref.get),
    Effect.orElseSucceed(() => undefined),
  );
  return yield* Effect.all({
    driver: observatory.connectedFor(instanceId),
    queue: observatory.imagesFor(instanceId),
  }).pipe(
    Effect.flatMap(({ driver, queue }) =>
      driver.status.pipe(
        Effect.flatMap((status) =>
          queue.annotate(status.recentImages).pipe(
            Effect.map(({ recentImages, imageQueue }): ObservatoryStatus => {
              const loadedName = Observatory.resolveLoadedSequenceName(status.sequence, lastLoaded);
              return {
                ...instanceMeta,
                control: { state: "online", driver: status.driver },
                devices: status.devices,
                mount: {
                  altitudeDeg: status.mount.altitudeDeg,
                  azimuthDeg: status.mount.azimuthDeg,
                  parked: status.mount.parked,
                  tracking: status.mount.tracking,
                  slewing: status.mount.slewing,
                },
                camera: {
                  exposing: status.camera.exposing,
                  ...(status.camera.temperatureC === undefined
                    ? {}
                    : { temperatureC: status.camera.temperatureC }),
                  ...(status.camera.targetTemperatureC === undefined
                    ? {}
                    : { targetTemperatureC: status.camera.targetTemperatureC }),
                  ...(status.camera.coolerOn === undefined
                    ? {}
                    : { coolerOn: status.camera.coolerOn }),
                  ...(status.camera.canSetTemperature === undefined
                    ? {}
                    : { canSetTemperature: status.camera.canSetTemperature }),
                },
                ...(status.filters.length === 0 ? {} : { filters: status.filters }),
                ...(status.currentFilter === undefined
                  ? {}
                  : { currentFilter: status.currentFilter }),
                ...(status.flatPanel === undefined ? {} : { flatPanel: status.flatPanel }),
                ...(status.focuser === undefined ? {} : { focuser: status.focuser }),
                ...(status.safe === undefined ? {} : { safe: status.safe }),
                ...(status.sequence === undefined
                  ? {}
                  : {
                      sequence: {
                        running: status.sequence.running,
                        runningPath: status.sequence.runningPath,
                        ...(loadedName === undefined ? {} : { loadedName }),
                      },
                    }),
                ...(status.optics === undefined ? {} : { optics: status.optics }),
                recentImages: recentImages.map((image) => ({
                  index: image.index,
                  imageType: image.imageType,
                  takenAt: image.takenAt,
                  targetName: image.targetName,
                  filter: image.filter,
                  exposureSec: image.exposureSec,
                  previewState: image.previewState,
                  ...(image.hfr === undefined ? {} : { hfr: image.hfr }),
                  ...(image.stars === undefined ? {} : { stars: image.stars }),
                })),
                ...(status.recentImages.length === 0 ? {} : { imageQueue }),
                pierCamera: camera,
              };
            }),
          ),
        ),
      ),
    ),
    Effect.catchTags({
      ObservatoryDriverError: (error) =>
        Effect.succeed<ObservatoryStatus>({
          ...instanceMeta,
          control: {
            state: "offline",
            // Status never launches; the usual cause of "unreachable" is simply that it is closed.
            detail:
              error.reason === "unreachable" && error.operation === "ping"
                ? `${settings.value.provider === "nina" ? "NINA" : "The control software"} is not running, or its Advanced API plugin is off.`
                : error.detail,
          },
          devices: [],
          pierCamera: camera,
        }),
    }),
  );
});

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "observatory",
  Effect.fnUntraced(function* (handlers) {
    const observatory = yield* Observatory.Observatory;
    const pierCamera = yield* PierCamera.PierCamera;
    return handlers
      .handle(
        "cameraServer",
        Effect.fn("environment.observatory.cameraServer")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(
            args.payload.action === "status"
              ? AuthOrchestrationReadScope
              : AuthOrchestrationOperateScope,
          );
          return yield* pierCamera.server(args.payload.action).pipe(
            Effect.catchTags({
              ObservatoryDriverError: (error) =>
                Effect.succeed({ running: false, detail: error.detail }),
            }),
          );
        }),
      )
      .handle(
        "guiding",
        Effect.fn("environment.observatory.guiding")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          // Like status, never launches NINA; a closed NINA or missing guider just has no graph.
          const guiding = yield* observatory.connectedFor(args.query.instance).pipe(
            Effect.flatMap((driver) => driver.guiding),
            Effect.orElseSucceed(() => undefined),
          );
          if (guiding === undefined) return {};
          const { state, ...rest } = guiding;
          return { guiding: { ...rest, ...(state === undefined ? {} : { state }) } };
        }),
      )
      .handle(
        "status",
        Effect.fn("environment.observatory.status")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const instance = args.query.instance;
          const controllerThreadId = yield* observatory.controllerFor(instance).pipe(
            Effect.flatMap(Ref.get),
            Effect.orElseSucceed(() => undefined),
          );
          const status = yield* readStatus(instance).pipe(
            Effect.provideService(Observatory.Observatory, observatory),
            Effect.provideService(PierCamera.PierCamera, pierCamera),
          );
          return controllerThreadId === undefined ? status : { ...status, controllerThreadId };
        }),
      )
      .handle(
        "detect",
        Effect.fn("environment.observatory.detect")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          // Only someone who can change these settings needs to see install paths on the host.
          yield* requireEnvironmentScope(AuthAccessWriteScope);
          return { paths: yield* observatory.detect(args.query.provider) };
        }),
      )
      .handle(
        "profiles",
        Effect.fn("environment.observatory.profiles")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return {
            profiles: yield* observatory.profiles.pipe(Effect.orElseSucceed(() => [])),
          };
        }),
      )
      .handle(
        "target",
        Effect.fn("environment.observatory.target")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          // Looked up by the rig, so the same catalog answers the planner and the agent.
          return yield* resolveTarget(args.query.name).pipe(
            Effect.provideService(HttpClient.HttpClient, observatory.http),
            Effect.catchTags({
              TargetNotFoundError: () => failEnvironmentInvalidRequest("invalid_command"),
            }),
          );
        }),
      )
      .handle(
        "image",
        Effect.fn("environment.observatory.image")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const settings = yield* observatory.settings.pipe(Effect.option);
          if (settings._tag === "None" || settings.value.provider === "none") {
            return yield* failEnvironmentInvalidRequest("invalid_command");
          }
          const queue = yield* observatory.imagesFor(args.query.instance).pipe(
            Effect.catchTags({
              ObservatoryDriverError: () => failEnvironmentInvalidRequest("invalid_command"),
            }),
          );
          return yield* queue.request(args.query.index, {
            retry: args.query.retry === "1",
          });
        }),
      )
      .handle(
        "sequence",
        Effect.fn("environment.observatory.sequence")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const instance = args.query.instance;
          const command = args.payload;
          if (command.action === "release") {
            return yield* observatory.controllerFor(instance).pipe(
              Effect.flatMap((controller) => Ref.set(controller, undefined)),
              Effect.as({ ok: true } as const),
              Effect.catchTags({
                ObservatoryDriverError: (error) =>
                  Effect.succeed({ ok: false, detail: error.detail } as const),
              }),
            );
          }
          return yield* (
            command.action === "launch"
              ? observatory.start(command.profileId, instance)
              : command.action === "load"
                ? observatory.loadSequence({ saved: command.name }, instance)
                : observatory.driverFor(instance).pipe(
                    Effect.tap((driver) =>
                      command.action === "start"
                        ? driver.status.pipe(
                            Effect.flatMap((status) =>
                              status.safe === false
                                ? Effect.fail(
                                    new ObservatoryDriverError({
                                      operation: "start sequence",
                                      reason: "refused",
                                      detail: "The safety monitor reports unsafe conditions.",
                                    }),
                                  )
                                : Effect.void,
                            ),
                          )
                        : Effect.void,
                    ),
                    Effect.flatMap((driver) => driver.runSequence(command.action)),
                  )
          ).pipe(
            Effect.as({ ok: true } as const),
            Effect.catchTags({
              ObservatoryDriverError: (error) =>
                Effect.succeed({ ok: false, detail: error.detail } as const),
            }),
          );
        }),
      )
      .handle(
        "equipment",
        Effect.fn("environment.observatory.equipment")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* observatory.connectedFor(args.query.instance).pipe(
            Effect.flatMap((driver) => driver.equipment(args.payload)),
            Effect.map((message) => {
              const trimmed = message.trim();
              return trimmed === ""
                ? ({ ok: true } as const)
                : ({ ok: true, message: trimmed } as const);
            }),
            Effect.catchTags({
              ObservatoryDriverError: (error) =>
                Effect.succeed({ ok: false, detail: error.detail } as const),
            }),
          );
        }),
      );
  }),
);
