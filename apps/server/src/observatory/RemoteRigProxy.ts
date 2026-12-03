import {
  ObservatoryCameraServerAction,
  ObservatoryCameraServerStatus,
  ObservatoryGuiding,
  ObservatoryImageResult,
  type ObservatoryRemoteRig,
  type ObservatorySequence,
  ObservatorySequenceCommand,
  ObservatoryStatus,
  type ObservatorySettings,
  encodeRemoteRigTarget,
  parseRemoteRigTarget,
  settingsSecretLiteral,
} from "@t3tools/contracts";
import {
  type EquipmentAction,
  type GuidingHistory,
  type MountAction,
  ObservatoryDriver,
  type ObservatoryStatus as DriverObservatoryStatus,
  ObservatoryDriverError,
} from "@t3tools/observatory-core/driver";
import { Target } from "@t3tools/observatory-core/target";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpClient, HttpClientRequest } from "effect/http";

import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";

export interface ResolvedRemoteRig {
  readonly rig: ObservatoryRemoteRig;
  readonly subInstance?: string;
  readonly targetId: string;
}

export function resolveRemoteRigFromSettings(
  settings: ObservatorySettings,
  instanceId?: string,
): ResolvedRemoteRig | undefined {
  const parsed = parseRemoteRigTarget(instanceId);
  if (parsed !== undefined) {
    const rig = settings.remoteRigs.find((candidate) => candidate.id === parsed.rigId);
    if (rig === undefined) return undefined;
    return {
      rig,
      ...(parsed.subInstance === undefined ? {} : { subInstance: parsed.subInstance }),
      targetId: encodeRemoteRigTarget(rig.id, parsed.subInstance),
    };
  }
  const trimmed = instanceId?.trim() ?? "";
  if (trimmed === "" && settings.provider === "none" && settings.remoteRigs.length > 0) {
    const first = settings.remoteRigs[0]!;
    return { rig: first, targetId: encodeRemoteRigTarget(first.id) };
  }
  return undefined;
}

const isDriverError = Schema.is(ObservatoryDriverError);

const normalizeBaseUrl = (operation: string, url: string) => {
  const trimmed = url.trim().replace(/\/+$/, "");
  if (!URL.canParse(trimmed)) {
    return Effect.fail(
      new ObservatoryDriverError({
        operation,
        reason: "notConfigured",
        detail: `Remote rig URL "${url}" is invalid.`,
      }),
    );
  }
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return Effect.fail(
      new ObservatoryDriverError({
        operation,
        reason: "notConfigured",
        detail: "Remote rig URL must start with http:// or https://.",
      }),
    );
  }
  return Effect.succeed(trimmed);
};

const resolveRemoteRigToken = Effect.fn("RemoteRigProxy.resolveToken")(function* (
  rig: ObservatoryRemoteRig,
  operation: string,
) {
  if (typeof rig.token === "string") {
    const token = settingsSecretLiteral(rig.token).trim();
    if (token === "") {
      return yield* new ObservatoryDriverError({
        operation,
        reason: "refused",
        detail: `No bearer token is configured for remote rig "${rig.name}".`,
      });
    }
    return token;
  }
  const resolver = yield* Effect.serviceOption(SecretResolver.SecretResolver);
  if (Option.isNone(resolver)) {
    return yield* new ObservatoryDriverError({
      operation,
      reason: "refused",
      detail: `Remote rig "${rig.name}" references a secret provider that is unavailable here.`,
    });
  }
  return yield* requireSettingsSecret(resolver.value, rig.token).pipe(
    Effect.mapError(
      (error) =>
        new ObservatoryDriverError({
          operation,
          reason: "refused",
          detail: `Could not read bearer token for "${rig.name}": ${error.message}`,
        }),
    ),
  );
});

export const remoteRigWebSocketUrl = Effect.fn("RemoteRigProxy.wsUrl")(function* (
  rig: ObservatoryRemoteRig,
  subInstance?: string,
) {
  const baseUrl = yield* normalizeBaseUrl("camera stream", rig.url);
  const url = new URL(`${baseUrl}/ws/observatory/camera`);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (subInstance) url.searchParams.set("instance", subInstance);
  const token = yield* resolveRemoteRigToken(rig, "camera stream");
  return { url: url.toString(), token };
});

const requestRemoteJson = Effect.fn("RemoteRigProxy.requestJson")(function* (input: {
  readonly http: HttpClient.HttpClient;
  readonly rig: ObservatoryRemoteRig;
  readonly subInstance?: string;
  readonly operation: string;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly query?: Record<string, string | number | undefined>;
  readonly body?: unknown;
  readonly timeoutMs?: number;
}) {
  const baseUrl = yield* normalizeBaseUrl(input.operation, input.rig.url);
  const token = yield* resolveRemoteRigToken(input.rig, input.operation);
  const url = new URL(`${baseUrl}${input.path}`);
  if (input.subInstance) url.searchParams.set("instance", input.subInstance);
  if (input.query) {
    for (const [key, value] of Object.entries(input.query)) {
      if (value !== undefined) url.searchParams.set(key, String(value));
    }
  }

  let request =
    input.method === "POST"
      ? HttpClientRequest.post(url.toString())
      : HttpClientRequest.get(url.toString());
  request = request.pipe(HttpClientRequest.setHeader("authorization", `Bearer ${token}`));
  if (input.body !== undefined) {
    request = request.pipe(
      HttpClientRequest.bodyText(JSON.stringify(input.body), "application/json"),
    );
  }

  const response = yield* input.http.execute(request).pipe(
    Effect.timeout(input.timeoutMs ?? 30_000),
    Effect.mapError(
      (error) =>
        new ObservatoryDriverError({
          operation: input.operation,
          reason: "unreachable",
          detail: `Remote rig "${input.rig.name}" did not answer (${String(error)})`,
        }),
    ),
  );

  const rawText = yield* response.text.pipe(
    Effect.mapError(
      () =>
        new ObservatoryDriverError({
          operation: input.operation,
          reason: "unreachable",
          detail: `Remote rig "${input.rig.name}" dropped the response.`,
        }),
    ),
  );

  let parsed: unknown = {};
  if (rawText.trim() !== "") {
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return yield* new ObservatoryDriverError({
        operation: input.operation,
        reason: "unreachable",
        detail: `Remote rig "${input.rig.name}" returned invalid JSON (HTTP ${response.status}).`,
      });
    }
  }

  if (response.status >= 400) {
    const errorObj =
      typeof parsed === "object" && parsed !== null
        ? (parsed as { readonly detail?: unknown; readonly error?: unknown })
        : {};
    const detail =
      typeof errorObj.detail === "string"
        ? errorObj.detail
        : `Remote rig "${input.rig.name}" answered HTTP ${response.status}.`;
    const reason =
      response.status === 401 || response.status === 403 || errorObj.error === "refused"
        ? "refused"
        : errorObj.error === "notConfigured"
          ? "notConfigured"
          : "unreachable";
    return yield* new ObservatoryDriverError({
      operation: input.operation,
      reason,
      detail,
    });
  }

  return parsed;
});

const decodeWith =
  <A, I>(operation: string, schema: Schema.Codec<A, I>) =>
  (value: unknown): Effect.Effect<A, ObservatoryDriverError> =>
    Schema.decodeUnknownEffect(schema)(value).pipe(
      Effect.mapError((error) =>
        isDriverError(error)
          ? error
          : new ObservatoryDriverError({
              operation,
              reason: "unreachable",
              detail: `Unexpected response from remote rig: ${String(error)}`,
            }),
      ),
    );

export const proxyRemoteStatus = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: "status",
    method: "GET",
    path: "/api/observatory/status",
  }).pipe(Effect.flatMap(decodeWith("status", ObservatoryStatus)));

const RemoteDriverStatusSchema = Schema.Struct({
  driver: Schema.String,
  devices: ObservatoryStatus.fields.devices,
  site: Schema.optionalKey(
    Schema.Struct({
      latitudeDeg: Schema.Number,
      longitudeDeg: Schema.Number,
      elevationM: Schema.Number,
    }),
  ),
  mount: Schema.Struct({
    connected: Schema.Boolean,
    raDeg: Schema.Number,
    decDeg: Schema.Number,
    altitudeDeg: Schema.Number,
    azimuthDeg: Schema.Number,
    sideOfPier: Schema.Literals(["east", "west", "unknown"]),
    parked: Schema.Boolean,
    tracking: Schema.Boolean,
    slewing: Schema.Boolean,
  }),
  camera: Schema.Struct({
    connected: Schema.Boolean,
    name: Schema.String,
    temperatureC: Schema.optionalKey(Schema.Number),
    targetTemperatureC: Schema.optionalKey(Schema.Number),
    coolerOn: Schema.optionalKey(Schema.Boolean),
    canSetTemperature: Schema.optionalKey(Schema.Boolean),
    exposing: Schema.Boolean,
  }),
  filters: Schema.Array(Schema.String),
  currentFilter: Schema.optionalKey(Schema.String),
  safe: Schema.optionalKey(Schema.Boolean),
  sequence: Schema.optionalKey(
    Schema.Struct({
      running: Schema.Boolean,
      runningPath: Schema.Array(Schema.String),
      loadedTargets: Schema.optionalKey(Schema.Array(Schema.String)),
    }),
  ),
  recentImages: Schema.Array(
    Schema.Struct({
      index: Schema.Int,
      imageType: Schema.String,
      takenAt: Schema.String,
      targetName: Schema.String,
      filter: Schema.String,
      exposureSec: Schema.Number,
      hfr: Schema.optionalKey(Schema.Number),
      stars: Schema.optionalKey(Schema.Number),
    }),
  ),
  optics: Schema.optionalKey(
    Schema.Struct({
      widthPx: Schema.Number,
      heightPx: Schema.Number,
      pixelSizeUm: Schema.Number,
      focalLengthMm: Schema.Number,
    }),
  ),
  pierCamera: ObservatoryStatus.fields.pierCamera,
  savedSequences: Schema.Array(Schema.String),
  loadedSequence: Schema.optionalKey(Schema.String),
});
export type RemoteDriverStatus = typeof RemoteDriverStatusSchema.Type;

export const proxyRemoteDriverStatus = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: "status",
    method: "GET",
    path: "/api/observatory/driver-status",
  }).pipe(Effect.flatMap(decodeWith("status", RemoteDriverStatusSchema)));

const proxyRemoteGuiding = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: "read guiding",
    method: "GET",
    path: "/api/observatory/guiding",
  }).pipe(
    Effect.flatMap(
      decodeWith(
        "read guiding",
        Schema.Struct({ guiding: Schema.optionalKey(ObservatoryGuiding) }),
      ),
    ),
  );

export const proxyRemoteImage = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  index: number,
  options?: { readonly retry?: boolean; readonly subInstance?: string },
) =>
  requestRemoteJson({
    http,
    rig,
    ...(options?.subInstance === undefined ? {} : { subInstance: options.subInstance }),
    operation: "read image",
    method: "GET",
    path: "/api/observatory/image",
    query: { index, ...(options?.retry ? { retry: "1" } : {}) },
    timeoutMs: 60_000,
  }).pipe(Effect.flatMap(decodeWith("read image", ObservatoryImageResult)));

export const proxyRemoteProfiles = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: "read profiles",
    method: "GET",
    path: "/api/observatory/profiles",
  }).pipe(
    Effect.flatMap(
      decodeWith(
        "read profiles",
        Schema.Struct({
          profiles: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
        }),
      ),
    ),
  );

export const proxyRemoteTarget = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  name: string,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: "resolve target",
    method: "GET",
    path: "/api/observatory/target",
    query: { name },
  }).pipe(Effect.flatMap(decodeWith("resolve target", Target)));

const CommandAckSchema = Schema.Union([
  Schema.Struct({ ok: Schema.Literal(true), message: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ ok: Schema.Literal(false), detail: Schema.String }),
]);

export const proxyRemoteSequenceCommand = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  command: Schema.Schema.Type<typeof ObservatorySequenceCommand>,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: `${command.action} sequence`,
    method: "POST",
    path: "/api/observatory/sequence",
    body: command,
    timeoutMs: command.action === "launch" ? 190_000 : 30_000,
  }).pipe(Effect.flatMap(decodeWith("sequence", CommandAckSchema)));

export const proxyRemoteSequenceLoad = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  sequence: ObservatorySequence,
  subInstance?: string,
  save = true,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: "load sequence",
    method: "POST",
    path: "/api/observatory/sequence-load",
    body: { sequence, save },
  }).pipe(Effect.flatMap(decodeWith("load sequence", Schema.Struct({ loaded: Schema.String }))));

const proxyRemoteSequenceState = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: "read sequence",
    method: "GET",
    path: "/api/observatory/sequence-state",
  }).pipe(Effect.flatMap(decodeWith("read sequence", Schema.Struct({ sequence: Schema.Unknown }))));

const proxyRemoteMount = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  action: MountAction,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: `${action.action} mount`,
    method: "POST",
    path: "/api/observatory/mount",
    body: action,
  }).pipe(Effect.flatMap(decodeWith("mount", Schema.Struct({ result: Schema.String }))));

const proxyRemoteEquipmentCommand = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  command: EquipmentAction,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: `equipment ${command.target}.${command.action}`,
    method: "POST",
    path: "/api/observatory/equipment",
    body: command,
  }).pipe(Effect.flatMap(decodeWith("equipment", CommandAckSchema)));

export const proxyRemoteCameraServer = (
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  action: ObservatoryCameraServerAction,
  subInstance?: string,
) =>
  requestRemoteJson({
    http,
    rig,
    ...(subInstance === undefined ? {} : { subInstance }),
    operation: "camera server",
    method: "POST",
    path: "/api/observatory/camera-server",
    body: { action },
    timeoutMs:
      action === "download" || action === "devices" || action === "start" ? 120_000 : 30_000,
  }).pipe(Effect.flatMap(decodeWith("camera server", ObservatoryCameraServerStatus)));

export function makeRemoteRigDriver(
  http: HttpClient.HttpClient,
  rig: ObservatoryRemoteRig,
  subInstance?: string,
): ObservatoryDriver["Service"] {
  const ping = proxyRemoteStatus(http, rig, subInstance).pipe(
    Effect.flatMap((status) => {
      if (status.control.state === "online") return Effect.void;
      return Effect.fail(
        new ObservatoryDriverError({
          operation: "ping",
          reason: status.control.state === "notConfigured" ? "notConfigured" : "unreachable",
          detail:
            status.control.state === "offline"
              ? status.control.detail
              : `No control software configured on remote rig "${rig.name}".`,
        }),
      );
    }),
  );

  const status: Effect.Effect<DriverObservatoryStatus, ObservatoryDriverError> =
    proxyRemoteDriverStatus(http, rig, subInstance).pipe(
      Effect.map((remote): DriverObservatoryStatus => ({
        driver: remote.driver,
        devices: remote.devices,
        site: remote.site,
        mount: remote.mount,
        camera: {
          connected: remote.camera.connected,
          name: remote.camera.name,
          temperatureC: remote.camera.temperatureC,
          ...(remote.camera.targetTemperatureC === undefined
            ? {}
            : { targetTemperatureC: remote.camera.targetTemperatureC }),
          ...(remote.camera.coolerOn === undefined ? {} : { coolerOn: remote.camera.coolerOn }),
          ...(remote.camera.canSetTemperature === undefined
            ? {}
            : { canSetTemperature: remote.camera.canSetTemperature }),
          exposing: remote.camera.exposing,
        },
        filters: remote.filters,
        ...(remote.currentFilter === undefined ? {} : { currentFilter: remote.currentFilter }),
        safe: remote.safe,
        sequence: remote.sequence,
        recentImages: remote.recentImages.map((image) => ({
          index: image.index,
          imageType: image.imageType,
          takenAt: image.takenAt,
          targetName: image.targetName,
          filter: image.filter,
          exposureSec: image.exposureSec,
          hfr: image.hfr,
          stars: image.stars,
        })),
        optics: remote.optics,
      })),
    );

  return ObservatoryDriver.of({
    name: `Remote (${rig.name})`,
    ping,
    status,
    mount: (action) =>
      proxyRemoteMount(http, rig, action, subInstance).pipe(Effect.map((res) => res.result)),
    equipment: (action) =>
      proxyRemoteEquipmentCommand(http, rig, action, subInstance).pipe(
        Effect.flatMap((res) =>
          res.ok
            ? Effect.succeed(res.message ?? "")
            : Effect.fail(
                new ObservatoryDriverError({
                  operation: `equipment ${action.target}.${action.action}`,
                  reason: "refused",
                  detail: res.detail,
                }),
              ),
        ),
      ),
    readSequence: proxyRemoteSequenceState(http, rig, subInstance).pipe(
      Effect.map((res) => res.sequence),
    ),
    loadSequence: (sequence) =>
      proxyRemoteSequenceLoad(http, rig, sequence as ObservatorySequence, subInstance, false).pipe(
        Effect.asVoid,
      ),
    image: Effect.fn("RemoteRigProxy.image")(function* (index) {
      const result = yield* proxyRemoteImage(
        http,
        rig,
        index,
        subInstance === undefined ? undefined : { subInstance },
      );
      if (result.status === "ready") {
        return Uint8Array.from(Buffer.from(result.jpegBase64, "base64"));
      }
      return yield* new ObservatoryDriverError({
        operation: "read image",
        reason: "unreachable",
        detail:
          result.status === "failed" ? result.detail : `Remote image ${index} is ${result.status}.`,
      });
    }),
    guiding: proxyRemoteGuiding(http, rig, subInstance).pipe(
      Effect.map((res): (GuidingHistory & { readonly state: string | undefined }) | undefined =>
        res.guiding === undefined
          ? undefined
          : {
              pixelScale: res.guiding.pixelScale,
              steps: res.guiding.steps,
              rmsArcsec: res.guiding.rmsArcsec,
              state: res.guiding.state,
            },
      ),
    ),
    runSequence: (action) =>
      proxyRemoteSequenceCommand(http, rig, { action }, subInstance).pipe(
        Effect.flatMap((res) =>
          res.ok
            ? Effect.void
            : Effect.fail(
                new ObservatoryDriverError({
                  operation: `${action} sequence`,
                  reason: "refused",
                  detail: res.detail,
                }),
              ),
        ),
      ),
  });
}
