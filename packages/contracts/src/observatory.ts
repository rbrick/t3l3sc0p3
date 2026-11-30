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
