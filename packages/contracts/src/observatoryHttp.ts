import * as Schema from "effect/Schema";
import * as HttpApiEndpoint from "effect/http-api/HttpApiEndpoint";
import * as HttpApiGroup from "effect/http-api/HttpApiGroup";

import {
  ObservatoryCameraServerStatus,
  ObservatoryEquipmentCommand,
  ObservatoryGuiding,
  ObservatoryImageResult,
  ObservatoryCameraServerAction,
  ObservatorySequenceCommand,
  ObservatoryStatus,
} from "./observatory.ts";
import { ObservatoryTargetSort, ObservatoryTargets } from "./observatoryTargets.ts";
// Type-only: environmentHttp.ts imports this module, so a value import would be circular.
import type {
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthInvalidError,
  EnvironmentInternalError,
  EnvironmentRequestInvalidError,
  EnvironmentScopeRequiredError,
  OptionalBearerHeaders,
} from "./environmentHttp.ts";

/**
 * The telescope rig's HTTP endpoints, kept out of environmentHttp.ts so upstream syncs rarely
 * touch them. The shared headers, errors and auth come in as arguments because they live there.
 */
export const makeObservatoryHttpApi = (shared: {
  readonly headers: typeof OptionalBearerHeaders;
  readonly error: readonly [
    typeof EnvironmentAuthInvalidError,
    typeof EnvironmentScopeRequiredError,
    typeof EnvironmentRequestInvalidError,
    typeof EnvironmentInternalError,
  ];
  readonly auth: typeof EnvironmentAuthenticatedAuth;
}) =>
  HttpApiGroup.make("observatory")
    .add(
      HttpApiEndpoint.post("cameraServer", "/api/observatory/camera-server", {
        headers: shared.headers,
        query: Schema.Struct({ instance: Schema.optionalKey(Schema.String) }),
        payload: Schema.Struct({ action: ObservatoryCameraServerAction }),
        success: ObservatoryCameraServerStatus,
        error: shared.error,
      }).middleware(shared.auth),
    )
    .add(
      HttpApiEndpoint.get("guiding", "/api/observatory/guiding", {
        headers: shared.headers,
        query: Schema.Struct({ instance: Schema.optionalKey(Schema.String) }),
        success: Schema.Struct({ guiding: Schema.optionalKey(ObservatoryGuiding) }),
        error: shared.error,
      }).middleware(shared.auth),
    )
    .add(
      HttpApiEndpoint.get("status", "/api/observatory/status", {
        headers: shared.headers,
        query: Schema.Struct({ instance: Schema.optionalKey(Schema.String) }),
        success: ObservatoryStatus,
        error: shared.error,
      }).middleware(shared.auth),
    )
    .add(
      HttpApiEndpoint.get("detect", "/api/observatory/detect", {
        headers: shared.headers,
        query: Schema.Struct({ provider: Schema.Literal("nina") }),
        success: Schema.Struct({ paths: Schema.Array(Schema.String) }),
        error: shared.error,
      }).middleware(shared.auth),
    )
    .add(
      HttpApiEndpoint.get("profiles", "/api/observatory/profiles", {
        headers: shared.headers,
        query: Schema.Struct({ instance: Schema.optionalKey(Schema.String) }),
        success: Schema.Struct({
          profiles: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
        }),
        error: shared.error,
      }).middleware(shared.auth),
    )
    .add(
      HttpApiEndpoint.get("target", "/api/observatory/target", {
        headers: shared.headers,
        query: Schema.Struct({
          name: Schema.String,
          instance: Schema.optionalKey(Schema.String),
        }),
        success: Schema.Struct({
          name: Schema.String,
          raDeg: Schema.Number,
          decDeg: Schema.Number,
        }),
        error: shared.error,
      }).middleware(shared.auth),
    )
    .add(
      HttpApiEndpoint.get("targets", "/api/observatory/targets", {
        headers: shared.headers,
        query: Schema.Struct({
          instance: Schema.optionalKey(Schema.String),
          /** Comma-separated target kinds; empty for all. */
          kinds: Schema.optionalKey(Schema.String),
          query: Schema.optionalKey(Schema.String),
          sort: Schema.optionalKey(ObservatoryTargetSort),
          minAltitudeDeg: Schema.optionalKey(Schema.NumberFromString),
          limit: Schema.optionalKey(Schema.NumberFromString.check(Schema.isInt())),
        }),
        success: ObservatoryTargets,
        error: shared.error,
      }).middleware(shared.auth),
    )
    .add(
      HttpApiEndpoint.get("image", "/api/observatory/image", {
        headers: shared.headers,
        query: Schema.Struct({
          index: Schema.NumberFromString.check(Schema.isInt()),
          retry: Schema.optionalKey(Schema.Literal("1")),
          instance: Schema.optionalKey(Schema.String),
        }),
        success: ObservatoryImageResult,
        error: shared.error,
      }).middleware(shared.auth),
    )
    .add(
      HttpApiEndpoint.post("sequence", "/api/observatory/sequence", {
        headers: shared.headers,
        query: Schema.Struct({ instance: Schema.optionalKey(Schema.String) }),
        payload: ObservatorySequenceCommand,
        success: Schema.Union([
          Schema.Struct({ ok: Schema.Literal(true) }),
          Schema.Struct({ ok: Schema.Literal(false), detail: Schema.String }),
        ]),
        error: shared.error,
      }).middleware(shared.auth),
    )
    .add(
      HttpApiEndpoint.post("equipment", "/api/observatory/equipment", {
        headers: shared.headers,
        query: Schema.Struct({ instance: Schema.optionalKey(Schema.String) }),
        payload: ObservatoryEquipmentCommand,
        success: Schema.Union([
          Schema.Struct({ ok: Schema.Literal(true), message: Schema.optionalKey(Schema.String) }),
          Schema.Struct({ ok: Schema.Literal(false), detail: Schema.String }),
        ]),
        error: shared.error,
      }).middleware(shared.auth),
    );
