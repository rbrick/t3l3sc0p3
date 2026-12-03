import { DEFAULT_OBSERVATORY_SETTINGS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  appendNinaInstance,
  isPierCameraUrl,
  isRemoteRigUrl,
  nextRemoteRigId,
  parseApiPort,
  upsertRemoteRig,
} from "./observatorySettings.logic";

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

  it("validates remote rig URLs and allocates unique remote rig ids", () => {
    expect(isRemoteRigUrl("http://100.124.45.120:3790")).toBe(true);
    expect(isRemoteRigUrl("https://pier.tailnet.ts.net")).toBe(true);
    expect(isRemoteRigUrl("rtsp://127.0.0.1:8554/piercam")).toBe(false);
    expect(isRemoteRigUrl("")).toBe(false);

    const rigs = [
      { id: "backyard-pier", name: "Backyard Pier", url: "http://100.1.2.3:3790", token: "a" },
    ];
    expect(nextRemoteRigId(rigs, "Backyard Pier")).toBe("backyard-pier-2");
    expect(nextRemoteRigId(rigs, "Roof Rig")).toBe("roof-rig");
    const updated = upsertRemoteRig(rigs, {
      id: "backyard-pier",
      name: "Backyard Pier Renamed",
      url: "http://100.1.2.3:3790",
      token: "••••••",
    });
    expect(updated).toHaveLength(1);
    expect(updated[0]?.name).toBe("Backyard Pier Renamed");
  });
});
