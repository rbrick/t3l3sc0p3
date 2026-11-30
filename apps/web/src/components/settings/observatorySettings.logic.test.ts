import { describe, expect, it } from "@effect/vitest";

import { isPierCameraUrl, parseApiPort } from "./observatorySettings.logic.ts";

describe("observatory settings", () => {
  it("accepts only whole-number ports in range", () => {
    expect(parseApiPort(" 1888 ")).toBe(1888);
    expect(parseApiPort("0")).toBeNull();
    expect(parseApiPort("65536")).toBeNull();
    expect(parseApiPort("18.8")).toBeNull();
    expect(parseApiPort("")).toBeNull();
  });

  it("accepts an empty or rtsp:// pier camera address", () => {
    expect(isPierCameraUrl("")).toBe(true);
    expect(isPierCameraUrl(" rtsp://127.0.0.1:8554/piercam ")).toBe(true);
    expect(isPierCameraUrl("rtsps://camera/piercam")).toBe(false);
    expect(isPierCameraUrl("http://camera")).toBe(false);
  });
});
