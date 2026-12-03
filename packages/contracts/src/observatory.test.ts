import { describe, expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  decodeObservatoryCameraFrame,
  encodeObservatoryCameraFrame,
  encodeRemoteRigTarget,
  ObservatoryEquipmentCommand,
  ObservatoryStatus,
  parseRemoteRigTarget,
} from "./observatory.ts";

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

describe("observatory equipment command contract", () => {
  const decodeCommand = Schema.decodeUnknownSync(ObservatoryEquipmentCommand);

  it("accepts valid manual device commands and rejects invalid parameters", () => {
    expect(decodeCommand({ target: "mount", action: "home" })).toEqual({
      target: "mount",
      action: "home",
    });
    expect(
      decodeCommand({ target: "camera", action: "capture", durationSec: 5, gain: 100, save: true }),
    ).toEqual({ target: "camera", action: "capture", durationSec: 5, gain: 100, save: true });
    expect(decodeCommand({ target: "filterWheel", action: "select", filter: "Ha" })).toEqual({
      target: "filterWheel",
      action: "select",
      filter: "Ha",
    });
    expect(decodeCommand({ target: "flatPanel", action: "openCover" })).toEqual({
      target: "flatPanel",
      action: "openCover",
    });

    expect(() => decodeCommand({ target: "camera", action: "capture", durationSec: 0 })).toThrow();
    expect(() => decodeCommand({ target: "camera", action: "cool", temperatureC: -75 })).toThrow();
    expect(() => decodeCommand({ target: "filterWheel", action: "select", filter: "" })).toThrow();
    expect(() => decodeCommand({ target: "focuser", action: "move", position: -1 })).toThrow();
  });
});

describe("observatory status sequence contract", () => {
  const decodeStatus = Schema.decodeUnknownSync(ObservatoryStatus);

  it("decodes sequence state with and without loadedName", () => {
    const withLoaded = decodeStatus({
      control: { state: "online", driver: "NINA" },
      devices: [],
      pierCamera: { state: "notConfigured" },
      sequence: { running: false, runningPath: [], loadedName: "Horsehead Ha 10m" },
    });
    expect(withLoaded.sequence).toEqual({
      running: false,
      runningPath: [],
      loadedName: "Horsehead Ha 10m",
    });

    const withoutLoaded = decodeStatus({
      control: { state: "online", driver: "NINA" },
      devices: [],
      pierCamera: { state: "notConfigured" },
      sequence: { running: false, runningPath: [] },
    });
    expect(withoutLoaded.sequence).toEqual({ running: false, runningPath: [] });
  });

  it("decodes optional multi-instance metadata", () => {
    const withInstances = decodeStatus({
      instanceId: "widefield",
      instanceName: "Widefield",
      instances: [
        { id: "widefield", name: "Widefield", port: 1888, kind: "nina" },
        { id: "narrowband", name: "Narrowband", port: 1889, kind: "nina" },
      ],
      control: { state: "online", driver: "NINA" },
      devices: [],
      pierCamera: { state: "notConfigured" },
    });
    expect(withInstances.instanceId).toBe("widefield");
    expect(withInstances.instanceName).toBe("Widefield");
    expect(withInstances.instances).toHaveLength(2);
  });

  it("encodes and parses remote rig targets", () => {
    expect(encodeRemoteRigTarget("pier-pc")).toBe("remote:pier-pc");
    expect(encodeRemoteRigTarget("pier-pc", "widefield")).toBe("remote:pier-pc/widefield");
    expect(parseRemoteRigTarget("remote:pier-pc")).toEqual({ rigId: "pier-pc" });
    expect(parseRemoteRigTarget("remote:pier-pc/widefield")).toEqual({
      rigId: "pier-pc",
      subInstance: "widefield",
    });
    expect(parseRemoteRigTarget("remote:")).toBeUndefined();
    expect(parseRemoteRigTarget("default")).toBeUndefined();
    expect(parseRemoteRigTarget(undefined)).toBeUndefined();
  });
});
