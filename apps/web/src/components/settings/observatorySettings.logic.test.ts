import { DEFAULT_OBSERVATORY_SETTINGS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { appendNinaInstance, isPierCameraUrl, parseApiPort } from "./observatorySettings.logic";

describe("observatorySettings logic", () => {
  it("parses valid API ports and validates RTSP URLs", () => {
    expect(parseApiPort("1888")).toBe(1888);
    expect(parseApiPort("0")).toBeNull();
    expect(parseApiPort("65536")).toBeNull();
    expect(parseApiPort("abc")).toBeNull();

    expect(isPierCameraUrl("")).toBe(true);
    expect(isPierCameraUrl("rtsp://127.0.0.1:8554/piercam")).toBe(true);
    expect(isPierCameraUrl("http://127.0.0.1:8554/piercam")).toBe(false);
  });

  it("seeds two instances on first split and allocates unique ids and ports thereafter", () => {
    const firstSplit = appendNinaInstance({
      ...DEFAULT_OBSERVATORY_SETTINGS.nina,
      port: 1890,
      autoStart: true,
    });
    expect(firstSplit).toEqual([
      { id: "rig-1", name: "Rig 1", port: 1890, profileId: "", autoStart: true },
      { id: "rig-2", name: "Rig 2", port: 1891, profileId: "", autoStart: false },
    ]);

    const third = appendNinaInstance({
      ...DEFAULT_OBSERVATORY_SETTINGS.nina,
      instances: firstSplit,
    });
    expect(third).toHaveLength(3);
    expect(third[2]).toEqual({
      id: "rig-3",
      name: "Rig 3",
      port: 1892,
      profileId: "",
      autoStart: false,
    });
  });
});
