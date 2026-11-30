import * as Schema from "effect/Schema";

export const OBSERVATORY_CAMERA_STREAM_PATH = "/ws/observatory/camera";
export const OBSERVATORY_CAMERA_TIMESCALE = 90_000;

export const ObservatoryCameraStreamReady = Schema.Struct({
  type: Schema.Literal("ready"),
  version: Schema.Literal(1),
  codec: Schema.optionalKey(Schema.String),
  timescale: Schema.Literal(OBSERVATORY_CAMERA_TIMESCALE),
});
export type ObservatoryCameraStreamReady = typeof ObservatoryCameraStreamReady.Type;

export const ObservatoryRigSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  hasPierCamera: Schema.Boolean,
});
export type ObservatoryRigSummary = typeof ObservatoryRigSummary.Type;

export const ObservatoryRigStatus = Schema.Struct({
  rig: Schema.Struct({ id: Schema.String, name: Schema.String }),
  driver: Schema.String,
  sequencing: Schema.Literals(["templates", "none"]),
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
    exposing: Schema.Boolean,
  }),
  filters: Schema.Array(Schema.String),
  safe: Schema.optionalKey(Schema.Boolean),
  templates: Schema.Array(Schema.String),
  pierCamera: Schema.Struct({
    state: Schema.Literals(["notConfigured", "online", "offline"]),
    codec: Schema.optionalKey(Schema.String),
    detail: Schema.optionalKey(Schema.String),
  }),
});
export type ObservatoryRigStatus = typeof ObservatoryRigStatus.Type;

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
