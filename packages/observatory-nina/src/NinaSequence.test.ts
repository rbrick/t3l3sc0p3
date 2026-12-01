import { describe, expect, it } from "@effect/vitest";

import { toNinaSequenceJson } from "./NinaSequence.ts";

type Node = { readonly [key: string]: unknown };

const sequence = {
  name: "M42 RGB",
  target: { name: "M42", raDeg: 83.8221, decDeg: -5.3911, positionAngleDeg: 90 },
  exposures: [
    { filter: "R", exposureSec: 120, count: 10 },
    { filter: "G", exposureSec: 120, count: 8, gain: 100, binning: 2 },
  ],
  coolToC: -10,
  autofocus: true,
  center: true,
  ditherEvery: 3,
  park: true,
};
const filters = [
  { name: "L", position: 0 },
  { name: "R", position: 1 },
  { name: "G", position: 2 },
];

const shortType = (node: Node) => String(node["$type"]).split(",")[0]!.split(".").pop();
const children = (node: Node) =>
  ((node["Items"] as Node | undefined)?.["$values"] as ReadonlyArray<Node> | undefined) ?? [];

describe("toNinaSequenceJson", () => {
  const root = JSON.parse(toNinaSequenceJson(sequence, filters)) as Node;
  const [start, targets, end] = children(root);
  const target = children(targets!)[0]!;

  it("lays out NINA's start, target and end areas", () => {
    expect(shortType(root)).toBe("SequenceRootContainer");
    expect(root["Name"]).toBe("M42 RGB");
    expect([start, targets, end].map((node) => shortType(node!))).toEqual([
      "StartAreaContainer",
      "TargetAreaContainer",
      "EndAreaContainer",
    ]);
    expect(children(start!).map(shortType)).toEqual(["UnparkScope", "CoolCamera"]);
    expect(children(start!)[1]).toMatchObject({ Temperature: -10 });
    expect(children(end!).map(shortType)).toEqual(["WarmCamera", "ParkScope"]);
  });

  it("runs custom startup and teardown steps in order", () => {
    const custom = JSON.parse(
      toNinaSequenceJson(
        {
          ...sequence,
          startup: [
            "waitUntilSafe",
            "connectAll",
            "cool",
            "openCover",
            "disconnectFlatPanel",
            "findHome",
          ],
          teardown: ["connectFlatPanel", "closeCover", "findHome", "disconnectAll"],
        },
        filters,
      ),
    ) as Node;
    const [customStart, , customEnd] = children(custom);
    expect(children(customStart!).map(shortType)).toEqual([
      "WaitUntilSafe",
      "ConnectAllEquipment",
      "CoolCamera",
      "OpenCover",
      "DisconnectEquipment",
      "FindHome",
    ]);
    expect(children(customStart!)[4]).toMatchObject({ SelectedDevice: "Flat Panel" });
    expect(children(customEnd!).map(shortType)).toEqual([
      "ConnectEquipment",
      "CloseCover",
      "FindHome",
      "DisconnectAllEquipment",
    ]);
  });

  it("writes the target in NINA's sexagesimal coordinates", () => {
    expect(shortType(target)).toBe("DeepSkyObjectContainer");
    expect(target["Target"]).toMatchObject({
      TargetName: "M42",
      PositionAngle: 90,
      InputCoordinates: {
        RAHours: 5,
        RAMinutes: 35,
        RASeconds: 17.304,
        NegativeDec: true,
        DecDegrees: 5,
        DecMinutes: 23,
        DecSeconds: 27.96,
      },
    });
  });

  it("centers, focuses, then runs one smart exposure per row", () => {
    expect(children(target).map(shortType)).toEqual([
      "Center",
      "RunAutofocus",
      "SmartExposure",
      "SmartExposure",
    ]);
    const green = children(target)[3]!;
    expect(children(green).map(shortType)).toEqual(["SwitchFilter", "TakeExposure"]);
    expect(children(green)[0]).toMatchObject({ Filter: { _name: "G", _position: 2 } });
    expect(children(green)[1]).toMatchObject({
      ExposureTime: 120,
      Gain: 100,
      Binning: { X: 2, Y: 2 },
      ImageType: "LIGHT",
    });
    expect(green["Conditions"]).toMatchObject({ $values: [{ Iterations: 8 }] });
    expect(green["Triggers"]).toMatchObject({ $values: [{ AfterExposures: 3 }] });
  });

  it("only slews, skips focus and leaves the camera alone when asked", () => {
    const plain = JSON.parse(
      toNinaSequenceJson(
        {
          name: sequence.name,
          target: sequence.target,
          autofocus: false,
          center: false,
          park: false,
          exposures: [{ exposureSec: 30, count: 2 }],
        },
        [],
      ),
    ) as Node;
    const [plainStart, plainTargets, plainEnd] = children(plain);
    const plainTarget = children(plainTargets!)[0]!;
    expect(children(plainStart!).map(shortType)).toEqual(["UnparkScope"]);
    expect(children(plainTarget).map(shortType)).toEqual(["SlewScopeToRaDec", "SmartExposure"]);
    expect(children(children(plainTarget)[1]!).map(shortType)).toEqual(["TakeExposure"]);
    expect(children(plainEnd!)).toEqual([]);
  });

  // Newtonsoft resolves a $ref only to an object it has already read.
  it("defines every $id once and before any $ref to it", () => {
    const seen = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) return value.forEach(walk);
      if (value === null || typeof value !== "object") return;
      const node = value as Node;
      if (typeof node["$ref"] === "string") {
        expect(seen.has(node["$ref"])).toBe(true);
        return;
      }
      if (typeof node["$id"] === "string") {
        expect(seen.has(node["$id"])).toBe(false);
        seen.add(node["$id"]);
      }
      Object.values(node).forEach(walk);
    };
    walk(root);
    expect(seen.size).toBeGreaterThan(20);
  });
});
