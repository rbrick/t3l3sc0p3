import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";

export const OBSERVATORY_CAMERA_STREAM_PATH = "/ws/observatory/camera";
export const OBSERVATORY_CAMERA_TIMESCALE = 90_000;

export const ObservatoryCameraStreamReady = Schema.Struct({
  type: Schema.Literal("ready"),
  version: Schema.Literal(1),
  codec: Schema.optionalKey(Schema.String),
  timescale: Schema.Literal(OBSERVATORY_CAMERA_TIMESCALE),
});
export type ObservatoryCameraStreamReady = typeof ObservatoryCameraStreamReady.Type;

export const ObservatoryDeviceKind = Schema.Literals([
  "mount",
  "camera",
  "filterWheel",
  "focuser",
  "rotator",
  "guider",
  "dome",
  "flatPanel",
  "switch",
  "weather",
  "safetyMonitor",
]);
export type ObservatoryDeviceKind = typeof ObservatoryDeviceKind.Type;

export const ObservatoryPierCameraState = Schema.Struct({
  state: Schema.Literals(["notConfigured", "online", "offline"]),
  codec: Schema.optionalKey(Schema.String),
  detail: Schema.optionalKey(Schema.String),
});

export const ObservatoryImagePreviewState = Schema.Literals([
  "idle",
  "queued",
  "processing",
  "ready",
  "failed",
]);
export type ObservatoryImagePreviewState = typeof ObservatoryImagePreviewState.Type;

export const ObservatoryImageResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    jpegBase64: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literals(["queued", "processing"]),
    queuePosition: Schema.Int,
    queueLength: Schema.Int,
  }),
  Schema.Struct({
    status: Schema.Literal("failed"),
    detail: Schema.String,
  }),
]);
export type ObservatoryImageResult = typeof ObservatoryImageResult.Type;

export const ObservatoryInstanceSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  port: Schema.optionalKey(Schema.Number),
  kind: Schema.optionalKey(Schema.Literals(["nina", "remote"])),
});
export type ObservatoryInstanceSummary = typeof ObservatoryInstanceSummary.Type;

const REMOTE_RIG_TARGET_PREFIX = "remote:";

export function encodeRemoteRigTarget(rigId: string, subInstance?: string): string {
  const cleanId = rigId.trim();
  const cleanSub = subInstance?.trim();
  return cleanSub
    ? `${REMOTE_RIG_TARGET_PREFIX}${cleanId}/${cleanSub}`
    : `${REMOTE_RIG_TARGET_PREFIX}${cleanId}`;
}

export function parseRemoteRigTarget(
  target?: string,
): { readonly rigId: string; readonly subInstance?: string } | undefined {
  if (target === undefined) return undefined;
  const trimmed = target.trim();
  if (!trimmed.startsWith(REMOTE_RIG_TARGET_PREFIX)) return undefined;
  const rest = trimmed.slice(REMOTE_RIG_TARGET_PREFIX.length);
  if (rest === "") return undefined;
  const slash = rest.indexOf("/");
  if (slash === -1) return { rigId: rest };
  const rigId = rest.slice(0, slash).trim();
  if (rigId === "") return undefined;
  const subInstance = rest.slice(slash + 1).trim();
  return subInstance === "" ? { rigId } : { rigId, subInstance };
}

/** The rig as the control software reports it; `control` explains why the rest may be missing. */
export const ObservatoryStatus = Schema.Struct({
  instanceId: Schema.optionalKey(Schema.String),
  instanceName: Schema.optionalKey(Schema.String),
  instances: Schema.optionalKey(Schema.Array(ObservatoryInstanceSummary)),
  control: Schema.Union([
    Schema.Struct({ state: Schema.Literal("notConfigured") }),
    Schema.Struct({ state: Schema.Literal("offline"), detail: Schema.String }),
    Schema.Struct({ state: Schema.Literal("online"), driver: Schema.String }),
  ]),
  devices: Schema.Array(
    Schema.Struct({ kind: ObservatoryDeviceKind, connected: Schema.Boolean, name: Schema.String }),
  ),
  mount: Schema.optionalKey(
    Schema.Struct({
      altitudeDeg: Schema.Number,
      azimuthDeg: Schema.Number,
      parked: Schema.Boolean,
      tracking: Schema.Boolean,
      slewing: Schema.Boolean,
    }),
  ),
  camera: Schema.optionalKey(
    Schema.Struct({
      temperatureC: Schema.optionalKey(Schema.Number),
      targetTemperatureC: Schema.optionalKey(Schema.Number),
      coolerOn: Schema.optionalKey(Schema.Boolean),
      canSetTemperature: Schema.optionalKey(Schema.Boolean),
      exposing: Schema.Boolean,
    }),
  ),
  filters: Schema.optionalKey(Schema.Array(Schema.String)),
  currentFilter: Schema.optionalKey(Schema.String),
  flatPanel: Schema.optionalKey(
    Schema.Struct({
      coverState: Schema.Literals(["open", "closed", "unknown"]),
      lightOn: Schema.Boolean,
      brightness: Schema.Number,
      minBrightness: Schema.Number,
      maxBrightness: Schema.Number,
      supportsOpenClose: Schema.Boolean,
      supportsOnOff: Schema.Boolean,
    }),
  ),
  focuser: Schema.optionalKey(
    Schema.Struct({
      position: Schema.Int,
      moving: Schema.Boolean,
    }),
  ),
  safe: Schema.optionalKey(Schema.Boolean),
  sequence: Schema.optionalKey(
    Schema.Struct({
      running: Schema.Boolean,
      runningPath: Schema.Array(Schema.String),
      loadedName: Schema.optionalKey(Schema.String),
    }),
  ),
  /** This session's last frames, oldest first. */
  recentImages: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        index: Schema.Int,
        imageType: Schema.String,
        takenAt: Schema.String,
        targetName: Schema.String,
        filter: Schema.String,
        exposureSec: Schema.Number,
        hfr: Schema.optionalKey(Schema.Number),
        stars: Schema.optionalKey(Schema.Number),
        previewState: Schema.optionalKey(ObservatoryImagePreviewState),
      }),
    ),
  ),
  imageQueue: Schema.optionalKey(
    Schema.Struct({
      processingIndex: Schema.optionalKey(Schema.Int),
      queuedIndices: Schema.Array(Schema.Int),
      readyCount: Schema.Int,
      failedCount: Schema.Int,
    }),
  ),
  pierCamera: ObservatoryPierCameraState,
  /** The imaging camera and scope, for framing. */
  optics: Schema.optionalKey(
    Schema.Struct({
      widthPx: Schema.Number,
      heightPx: Schema.Number,
      pixelSizeUm: Schema.Number,
      focalLengthMm: Schema.Number,
    }),
  ),
  /** The thread whose agent last moved the rig. */
  controllerThreadId: Schema.optionalKey(ThreadId),
});
export type ObservatoryStatus = typeof ObservatoryStatus.Type;

export const ObservatoryCameraDevice = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  driver: Schema.optionalKey(Schema.Literals(["usb", "zwo"])),
});
export const ObservatoryCameraServerAction = Schema.Literals([
  "status",
  "start",
  "stop",
  "download",
  "devices",
]);
export type ObservatoryCameraServerAction = typeof ObservatoryCameraServerAction.Type;
/** Recent guide corrections in arcseconds, oldest first. */
export const ObservatoryGuiding = Schema.Struct({
  state: Schema.optionalKey(Schema.String),
  pixelScale: Schema.Number,
  steps: Schema.Array(
    Schema.Struct({ raArcsec: Schema.Number, decArcsec: Schema.Number, dither: Schema.Boolean }),
  ),
  rmsArcsec: Schema.Struct({ ra: Schema.Number, dec: Schema.Number, total: Schema.Number }),
});
export type ObservatoryGuiding = typeof ObservatoryGuiding.Type;

export const ObservatoryCameraServerStatus = Schema.Struct({
  running: Schema.Boolean,
  detail: Schema.optionalKey(Schema.String),
  installed: Schema.optionalKey(Schema.Boolean),
  devices: Schema.optionalKey(Schema.Array(ObservatoryCameraDevice)),
});
export type ObservatoryCameraServerStatus = typeof ObservatoryCameraServerStatus.Type;

/** What a person can do to the sequencer from a client; agents use the MCP tools instead. */
export const ObservatorySequenceCommand = Schema.Union([
  Schema.Struct({ action: Schema.Literal("load"), name: Schema.String }),
  Schema.Struct({ action: Schema.Literals(["start", "stop"]) }),
  /** Opens the control software itself, even with auto-start off. */
  Schema.Struct({ action: Schema.Literal("launch"), profileId: Schema.optionalKey(Schema.String) }),
  /** Frees the rig from whichever thread was driving it. */
  Schema.Struct({ action: Schema.Literal("release") }),
]);
export type ObservatorySequenceCommand = typeof ObservatorySequenceCommand.Type;

/** Direct manual device controls triggered from a client outside an autonomous sequence. */
export const ObservatoryEquipmentCommand = Schema.Union([
  Schema.Struct({
    target: Schema.Literal("device"),
    kind: ObservatoryDeviceKind,
    action: Schema.Literals(["connect", "disconnect"]),
  }),
  Schema.Struct({
    target: Schema.Literal("mount"),
    action: Schema.Literals(["home", "park", "unpark", "stop", "trackingOn", "trackingOff"]),
  }),
  Schema.Struct({
    target: Schema.Literal("camera"),
    action: Schema.Literal("capture"),
    durationSec: Schema.Number.check(Schema.isGreaterThan(0)),
    gain: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
    solve: Schema.optionalKey(Schema.Boolean),
    save: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ target: Schema.Literal("camera"), action: Schema.Literal("abort") }),
  Schema.Struct({
    target: Schema.Literal("camera"),
    action: Schema.Literal("cool"),
    temperatureC: Schema.Number.check(Schema.isBetween({ minimum: -50, maximum: 30 })),
  }),
  Schema.Struct({ target: Schema.Literal("camera"), action: Schema.Literal("warm") }),
  Schema.Struct({
    target: Schema.Literal("filterWheel"),
    action: Schema.Literal("select"),
    filter: Schema.String.check(Schema.isMinLength(1)),
  }),
  Schema.Struct({
    target: Schema.Literal("flatPanel"),
    action: Schema.Literals(["openCover", "closeCover", "lightOn", "lightOff"]),
  }),
  Schema.Struct({
    target: Schema.Literal("flatPanel"),
    action: Schema.Literal("setBrightness"),
    brightness: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    target: Schema.Literal("focuser"),
    action: Schema.Literals(["autofocus", "cancelAutofocus", "stop"]),
  }),
  Schema.Struct({
    target: Schema.Literal("focuser"),
    action: Schema.Literal("move"),
    position: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
  Schema.Struct({
    target: Schema.Literal("guider"),
    action: Schema.Literal("start"),
    calibrate: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ target: Schema.Literal("guider"), action: Schema.Literal("stop") }),
  Schema.Struct({
    target: Schema.Literal("dome"),
    action: Schema.Literals(["open", "close", "park", "home", "stop"]),
  }),
]);
export type ObservatoryEquipmentCommand = typeof ObservatoryEquipmentCommand.Type;

export interface ObservatoryCameraFrame {
  readonly timestamp: number;
  readonly keyframe: boolean;
  readonly data: Uint8Array;
}

const FRAME_HEADER_BYTES = 5;

export const encodeObservatoryCameraFrame = (frame: ObservatoryCameraFrame): Uint8Array => {
  const encoded = new Uint8Array(FRAME_HEADER_BYTES + frame.data.byteLength);
  const view = new DataView(encoded.buffer);
  encoded[0] = frame.keyframe ? 1 : 0;
  view.setUint32(1, frame.timestamp);
  encoded.set(frame.data, FRAME_HEADER_BYTES);
  return encoded;
};

export const decodeObservatoryCameraFrame = (
  encoded: Uint8Array,
): ObservatoryCameraFrame | undefined => {
  if (encoded.byteLength <= FRAME_HEADER_BYTES) return undefined;
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const flags = encoded[0]!;
  if ((flags & ~1) !== 0) return undefined;
  return {
    timestamp: view.getUint32(1),
    keyframe: (flags & 1) !== 0,
    data: encoded.subarray(FRAME_HEADER_BYTES),
  };
};
