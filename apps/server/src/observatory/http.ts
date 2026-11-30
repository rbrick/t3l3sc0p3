import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentHttpApi,
  type ObservatoryStatus,
} from "@t3tools/contracts";
import { ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import * as Observatory from "./Observatory.ts";
import * as PierCamera from "./PierCamera.ts";

const pierCameraState = (status: PierCamera.PierCameraStatus): ObservatoryStatus["pierCamera"] => ({
  state: status.state,
  ...(status.state === "online" && status.codec !== undefined ? { codec: status.codec } : {}),
  ...(status.state === "offline" ? { detail: status.detail } : {}),
});

/** Never fails on a down rig: the status itself says what is offline and why. */
const readStatus = Effect.gen(function* () {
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
  return yield* observatory.driver.pipe(
    Effect.flatMap((driver) => driver.status),
    Effect.map((status): ObservatoryStatus => ({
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
      },
      ...(status.safe === undefined ? {} : { safe: status.safe }),
      pierCamera: camera,
    })),
    Effect.catchTags({
      ObservatoryDriverError: (error) =>
        Effect.succeed<ObservatoryStatus>({
          control: { state: "offline", detail: error.detail },
          devices: [],
          pierCamera: camera,
        }),
    }),
  );
}).pipe(Effect.withSpan("observatory.readStatus"));

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "observatory",
  Effect.fnUntraced(function* (handlers) {
    const observatory = yield* Observatory.Observatory;
    const pierCamera = yield* PierCamera.PierCamera;
    return handlers
      .handle(
        "status",
        Effect.fn("environment.observatory.status")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* readStatus.pipe(
            Effect.provideService(Observatory.Observatory, observatory),
            Effect.provideService(PierCamera.PierCamera, pierCamera),
          );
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
        "sequence",
        Effect.fn("environment.observatory.sequence")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          const command = args.payload;
          return yield* (
            command.action === "load"
              ? observatory.loadSequence({ saved: command.name })
              : observatory.driver.pipe(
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
      );
  }),
);
