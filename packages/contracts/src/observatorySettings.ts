import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";
import { SettingsSecretValue } from "./settingsSecretValue.ts";

// The telescope rig settings, kept apart from settings.ts so upstream syncs rarely touch it.

export const ObservatoryProviderKind = Schema.Literals(["none", "nina"]);
export type ObservatoryProviderKind = typeof ObservatoryProviderKind.Type;

const NINA_DEFAULT_API_PORT = 1888;

export const ObservatorySessionStep = Schema.Literals([
  "connectSafetyMonitor",
  "waitUntilSafe",
  "connectAll",
  "disconnectAll",
  "connectFlatPanel",
  "disconnectFlatPanel",
  "openCover",
  "closeCover",
  "findHome",
  "unpark",
  "park",
  "cool",
  "warm",
  "stopGuiding",
  "stopTracking",
  "waitForDawn",
]);
export type ObservatorySessionStep = typeof ObservatorySessionStep.Type;

/** A reusable imaging plan for one target, which the control provider turns into its own sequence. */
export const ObservatorySequence = Schema.Struct({
  name: TrimmedString.check(Schema.isMinLength(1)),
  target: Schema.Struct({
    name: TrimmedString.check(Schema.isMinLength(1)),
    raDeg: Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 360 })),
    decDeg: Schema.Number.check(Schema.isBetween({ minimum: -90, maximum: 90 })),
    positionAngleDeg: Schema.optionalKey(
      Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 360 })),
    ),
  }),
  exposures: Schema.Array(
    Schema.Struct({
      /** A filter wheel name; omit without a filter wheel. */
      filter: Schema.optionalKey(TrimmedString.check(Schema.isMinLength(1))),
      exposureSec: Schema.Number.check(Schema.isGreaterThan(0)),
      count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      gain: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
      binning: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4 }))),
    }),
  ).check(Schema.isMinLength(1)),
  /** Cools at the start and warms after the run; omit for an uncooled camera. */
  coolToC: Schema.optionalKey(Schema.Number.check(Schema.isBetween({ minimum: -50, maximum: 30 }))),
  autofocus: Schema.Boolean,
  /** Plate-solve and center on the target; otherwise only slew to it. */
  center: Schema.Boolean,
  /** Dither after this many frames; omit to never dither. */
  ditherEvery: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  park: Schema.Boolean.annotate({
    description:
      "End by sending the mount home (Find Home, facing north) when teardown is omitted. Prefer findHome over park in steps: NINA's park position may differ.",
  }),
  guide: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Start guiding after focusing; end with stopGuiding." }),
  ),
  minAltitudeDeg: Schema.optionalKey(
    Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 90 })).annotate({
      description: "Wait until the target is above this altitude before imaging.",
    }),
  ),
  dawnOffsetMin: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: -240, maximum: 240 })).annotate({
      description: "Minutes after nautical dawn (negative: before) for the waitForDawn step.",
    }),
  ),
  waitForDusk: Schema.optionalKey(
    Schema.Boolean.annotate({ description: "Wait for astronomical dusk before imaging." }),
  ),
  /** Replaces the default start (unpark, then cool). */
  startup: Schema.optionalKey(
    Schema.Array(ObservatorySessionStep).annotate({
      description:
        "Ordered steps before imaging, replacing the default unpark and cool, e.g. connectSafetyMonitor, waitUntilSafe, connectAll, findHome, openCover, disconnectFlatPanel, cool, unpark. cool uses coolToC.",
    }),
  ),
  onUnsafe: Schema.optionalKey(
    Schema.Array(ObservatorySessionStep).annotate({
      description:
        "Steps run when the safety monitor turns unsafe during imaging (roof closing), e.g. stopGuiding, findHome. It interrupts the running exposure. Needs NINA's Sequencer Powerups plugin.",
    }),
  ),
  /** Replaces the default end (warm, then find home). */
  teardown: Schema.optionalKey(
    Schema.Array(ObservatorySessionStep).annotate({
      description:
        "Ordered steps after imaging, replacing the default warm and find home, e.g. stopGuiding, stopTracking, connectFlatPanel, closeCover, findHome, waitForDawn, warm, disconnectAll. Disconnecting frees devices from NINA and ASCOM; nothing is powered off.",
    }),
  ),
  /** Optional NINA instance id this sequence belongs to; omit when shared across instances. */
  instanceId: Schema.optionalKey(TrimmedNonEmptyString),
});
export type ObservatorySequence = typeof ObservatorySequence.Type;

export const ObservatoryNinaInstance = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  /** The Advanced API plugin's port for this NINA instance. */
  port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(NINA_DEFAULT_API_PORT)),
  ),
  /** NINA profile id passed as `--profileid` when starting this instance; empty uses last profile. */
  profileId: TrimmedString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  autoStart: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
});
export type ObservatoryNinaInstance = typeof ObservatoryNinaInstance.Type;

export const ObservatoryRemoteRig = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  url: TrimmedNonEmptyString,
  token: SettingsSecretValue.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("")),
    Schema.annotateKey({ settingsSecret: true }),
  ),
});
export type ObservatoryRemoteRig = typeof ObservatoryRemoteRig.Type;

/** This host is the rig: one control provider, optional pier camera, and optional remote rigs. */
export const ObservatorySettings = Schema.Struct({
  provider: ObservatoryProviderKind.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("none" as const)),
  ),
  nina: Schema.Struct({
    /** NINA.exe on this host. Empty means T3 never launches NINA itself. */
    executablePath: TrimmedString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    /** The Advanced API plugin's port when `instances` is empty. */
    port: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65_535 })).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(NINA_DEFAULT_API_PORT)),
    ),
    autoStart: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
    /** Optional list of NINA instances on this host; empty falls back to the single port/autoStart above. */
    instances: Schema.Array(ObservatoryNinaInstance).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed([])),
    ),
  }).pipe(
    Schema.withDecodingDefaultKey(
      Effect.succeed({
        executablePath: "",
        port: NINA_DEFAULT_API_PORT,
        autoStart: true,
        instances: [],
      }),
    ),
  ),
  /** Empty when the rig has no pier camera. */
  pierCameraRtspUrl: TrimmedString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  cameraServer: Schema.Struct({
    executablePath: TrimmedString.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("astrocam-rtsp")),
    ),
    camera: Schema.Literals(["zwo", "test-pattern", "usb"]).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("zwo" as const)),
    ),
    sdkPath: TrimmedString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    deviceId: TrimmedString.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    autoWhiteBalance: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
  }).pipe(
    Schema.withDecodingDefaultKey(
      Effect.succeed({
        executablePath: "astrocam-rtsp",
        camera: "zwo" as const,
        sdkPath: "",
        deviceId: "",
        autoWhiteBalance: true,
      }),
    ),
  ),
  /** Standalone rig servers proxied by this T3 host. */
  remoteRigs: Schema.Array(ObservatoryRemoteRig).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
  /** Saved sequences, unique by name. */
  sequences: Schema.Array(ObservatorySequence).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed([])),
  ),
});
export type ObservatorySettings = typeof ObservatorySettings.Type;

export function resolveNinaInstances(
  settings: ObservatorySettings,
): ReadonlyArray<ObservatoryNinaInstance> {
  if (settings.provider !== "nina") return [];
  if (settings.nina.instances.length > 0) return settings.nina.instances;
  return [
    {
      id: "default",
      name: "NINA",
      port: settings.nina.port,
      profileId: "",
      autoStart: settings.nina.autoStart,
    },
  ];
}

export const DEFAULT_OBSERVATORY_SETTINGS: ObservatorySettings = {
  provider: "none",
  nina: { executablePath: "", port: NINA_DEFAULT_API_PORT, autoStart: true, instances: [] },
  pierCameraRtspUrl: "",
  cameraServer: {
    executablePath: "astrocam-rtsp",
    camera: "zwo",
    sdkPath: "",
    deviceId: "",
    autoWhiteBalance: true,
  },
  remoteRigs: [],
  sequences: [],
};
