import { describe, expect, it } from "@effect/vitest";

import { decodeObservatoryCameraFrame, encodeObservatoryCameraFrame } from "./observatory.ts";

describe("observatory camera wire format", () => {
  it("round-trips a keyframe without copying its decoded payload", () => {
    const encoded = encodeObservatoryCameraFrame({
      timestamp: 0xfedcba98,
      keyframe: true,
      data: Uint8Array.of(0, 0, 0, 1, 0x65, 0x88),
    });
    expect(decodeObservatoryCameraFrame(encoded)).toEqual({
      timestamp: 0xfedcba98,
      keyframe: true,
      data: Uint8Array.of(0, 0, 0, 1, 0x65, 0x88),
    });
  });

  it("rejects truncated and unknown frame headers", () => {
    expect(decodeObservatoryCameraFrame(Uint8Array.of(1, 0, 0, 0, 1))).toBeUndefined();
    expect(decodeObservatoryCameraFrame(Uint8Array.of(2, 0, 0, 0, 1, 0x65))).toBeUndefined();
  });
});
