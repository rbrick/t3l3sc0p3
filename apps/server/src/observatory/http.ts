import { AuthOrchestrationReadScope, EnvironmentHttpApi } from "@t3tools/contracts";
import type { ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  failEnvironmentInvalidRequest,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as Observatory from "./Observatory.ts";
import * as PierCamera from "./PierCamera.ts";

const failObservatory = Effect.fnUntraced(function* (error: ObservatoryDriverError) {
  return yield* error.reason === "notConfigured" || error.reason === "refused"
    ? failEnvironmentInvalidRequest("invalid_command")
    : failEnvironmentInternal("internal_error", error);
});

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "observatory",
  Effect.fnUntraced(function* (handlers) {
    const observatory = yield* Observatory.Observatory;
    const pierCamera = yield* PierCamera.PierCamera;
    return handlers
      .handle(
        "rigs",
        Effect.fn("environment.observatory.rigs")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* observatory.rigs.pipe(
            Effect.catchTags({ ObservatoryDriverError: failObservatory }),
          );
        }),
      )
      .handle(
        "status",
        Effect.fn("environment.observatory.status")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* Effect.gen(function* () {
            const selected = yield* observatory.driver(args.params.rig);
            const [status, templates, cameraStatus] = yield* Effect.all([
              selected.driver.status,
              selected.driver.sequencing === "templates"
                ? selected.driver.listTemplates
                : Effect.succeed<ReadonlyArray<string>>([]),
              pierCamera.status(selected.id),
            ]);
            return {
              rig: { id: selected.id, name: selected.name },
              driver: status.driver,
              sequencing: selected.driver.sequencing,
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
              pierCamera: {
                state: cameraStatus.state,
                ...(cameraStatus.state === "online" && cameraStatus.codec !== undefined
                  ? { codec: cameraStatus.codec }
                  : {}),
                ...(cameraStatus.state === "offline" ? { detail: cameraStatus.detail } : {}),
              },
            };
          }).pipe(Effect.catchTags({ ObservatoryDriverError: failObservatory }));
        }),
      );
  }),
);
