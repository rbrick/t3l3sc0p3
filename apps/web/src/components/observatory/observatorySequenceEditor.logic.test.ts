import { ObservatorySequence } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  emptySequenceDraft,
  findLoadedSavedSequenceName,
  formatSequenceDraftError,
  moveSessionStep,
  parseSequenceDraft,
  sequenceToDraft,
  upsertObservatorySequence,
} from "./observatorySequenceEditor.logic";

const decodeSequence = Schema.decodeUnknownSync(ObservatorySequence);

describe("observatorySequenceEditor.logic", () => {
  it("round-trips a minimal sequence cleanly", () => {
    const minimal: ObservatorySequence = {
      name: "Orion",
      target: { name: "M42", raDeg: 83.8221, decDeg: -5.3911 },
      exposures: [{ exposureSec: 60, count: 30 }],
      autofocus: false,
      center: false,
      park: false,
    };

    const parsed = parseSequenceDraft(sequenceToDraft(minimal), ["Orion"], "Orion");
    expect(parsed).toEqual({ ok: true, sequence: minimal });
    if (parsed.ok) {
      expect(decodeSequence(parsed.sequence)).toEqual(minimal);
    }
  });

  it("round-trips a fully populated sequence with optional fields and steps", () => {
    const full: ObservatorySequence = {
      name: "M31 LRGB",
      target: { name: "Andromeda", raDeg: 10.6847, decDeg: 41.2687, positionAngleDeg: 35 },
      exposures: [
        { filter: "L", exposureSec: 300, count: 20, gain: 100, binning: 1 },
        { filter: "Ha", exposureSec: 600, count: 10, gain: 0, binning: 2 },
      ],
      coolToC: -10,
      autofocus: true,
      center: true,
      ditherEvery: 3,
      park: true,
      startup: ["waitUntilSafe", "connectAll", "cool", "openCover", "unpark"],
      teardown: ["park", "closeCover", "warm", "disconnectAll"],
      onUnsafe: ["stopGuiding", "findHome"],
    };

    const parsed = parseSequenceDraft(sequenceToDraft(full), ["Other", "M31 LRGB"], "M31 LRGB");
    expect(parsed).toEqual({ ok: true, sequence: full });
    if (parsed.ok) {
      expect(decodeSequence(parsed.sequence)).toEqual(full);
    }
  });

  it("seeds an empty draft with the preferred filter", () => {
    const draft = emptySequenceDraft("Ha");
    expect(draft.exposures[0]?.filter).toBe("Ha");
    expect(draft.autofocus).toBe(true);
    expect(draft.center).toBe(true);
    expect(draft.park).toBe(true);
  });

  it("validates every field bound and reports structured errors", () => {
    const base = {
      ...emptySequenceDraft("L"),
      name: "Veil",
      targetName: "NGC 6992",
      raDeg: "311.4",
      decDeg: "31.7",
    };

    expect(parseSequenceDraft({ ...base, name: "  " }, [])).toEqual({
      ok: false,
      error: { code: "nameRequired" },
    });
    expect(parseSequenceDraft(base, ["Veil"])).toEqual({
      ok: false,
      error: { code: "nameDuplicate" },
    });
    expect(parseSequenceDraft(base, ["Veil"], "Veil").ok).toBe(true);
    expect(parseSequenceDraft({ ...base, targetName: "" }, [])).toEqual({
      ok: false,
      error: { code: "targetNameRequired" },
    });
    expect(parseSequenceDraft({ ...base, raDeg: "361" }, [])).toEqual({
      ok: false,
      error: { code: "invalidRa" },
    });
    expect(parseSequenceDraft({ ...base, decDeg: "-95" }, [])).toEqual({
      ok: false,
      error: { code: "invalidDec" },
    });
    expect(parseSequenceDraft({ ...base, positionAngleDeg: "-1" }, [])).toEqual({
      ok: false,
      error: { code: "invalidPositionAngle" },
    });
    expect(parseSequenceDraft({ ...base, exposures: [] }, [])).toEqual({
      ok: false,
      error: { code: "exposuresRequired" },
    });
    expect(
      parseSequenceDraft(
        {
          ...base,
          exposures: [{ ...base.exposures[0]!, exposureSec: "0" }],
        },
        [],
      ),
    ).toEqual({
      ok: false,
      error: { code: "invalidExposureSec", row: 1 },
    });
    expect(
      parseSequenceDraft(
        {
          ...base,
          exposures: [{ ...base.exposures[0]!, count: "1.5" }],
        },
        [],
      ),
    ).toEqual({
      ok: false,
      error: { code: "invalidCount", row: 1 },
    });
    expect(
      parseSequenceDraft(
        {
          ...base,
          exposures: [{ ...base.exposures[0]!, gain: "-1" }],
        },
        [],
      ),
    ).toEqual({
      ok: false,
      error: { code: "invalidGain", row: 1 },
    });
    expect(
      parseSequenceDraft(
        {
          ...base,
          exposures: [{ ...base.exposures[0]!, binning: "5" }],
        },
        [],
      ),
    ).toEqual({
      ok: false,
      error: { code: "invalidBinning", row: 1 },
    });
    expect(parseSequenceDraft({ ...base, coolToC: "-60" }, [])).toEqual({
      ok: false,
      error: { code: "invalidCoolToC" },
    });
    expect(parseSequenceDraft({ ...base, ditherEvery: "0" }, [])).toEqual({
      ok: false,
      error: { code: "invalidDitherEvery" },
    });

    expect(formatSequenceDraftError({ code: "invalidCount", row: 2 })).toContain("Exposure 2");
  });

  it("upserts created, edited, and renamed sequences cleanly", () => {
    const one: ObservatorySequence = {
      name: "One",
      target: { name: "M31", raDeg: 10.7, decDeg: 41.3 },
      exposures: [{ exposureSec: 60, count: 10 }],
      autofocus: true,
      center: true,
      park: true,
    };
    const two: ObservatorySequence = {
      name: "Two",
      target: { name: "M42", raDeg: 83.8, decDeg: -5.4 },
      exposures: [{ exposureSec: 30, count: 20 }],
      autofocus: true,
      center: true,
      park: true,
    };

    expect(upsertObservatorySequence([one], two)).toEqual([one, two]);

    const editedOne = { ...one, coolToC: -15 };
    expect(upsertObservatorySequence([one, two], editedOne, "One")).toEqual([editedOne, two]);

    const renamedOne = { ...one, name: "M31 Deep" };
    expect(upsertObservatorySequence([one, two], renamedOne, "One")).toEqual([renamedOne, two]);
  });

  it("moves session steps within bounds only", () => {
    const steps = ["waitUntilSafe", "cool", "unpark"] as const;
    expect(moveSessionStep(steps, 0, -1)).toBe(steps);
    expect(moveSessionStep(steps, 2, 1)).toBe(steps);
    expect(moveSessionStep(steps, 0, 1)).toEqual(["cool", "waitUntilSafe", "unpark"]);
    expect(moveSessionStep(steps, 2, -1)).toEqual(["waitUntilSafe", "unpark", "cool"]);
  });

  it("matches loaded NINA sequences by name or unique target fallback", () => {
    const horsehead: ObservatorySequence = {
      name: "Horsehead Ha 10m",
      target: { name: "Horsehead Nebula", raDeg: 85.25, decDeg: -2.46 },
      exposures: [{ filter: "H", exposureSec: 600, count: 39 }],
      autofocus: true,
      center: true,
      park: true,
    };
    const m42: ObservatorySequence = {
      name: "Orion M42",
      target: { name: "M42", raDeg: 83.82, decDeg: -5.39 },
      exposures: [{ filter: "L", exposureSec: 60, count: 10 }],
      autofocus: true,
      center: true,
      park: true,
    };
    const m42Sho: ObservatorySequence = {
      name: "Orion SHO",
      target: { name: "M42", raDeg: 83.82, decDeg: -5.39 },
      exposures: [{ filter: "Ha", exposureSec: 300, count: 10 }],
      autofocus: true,
      center: true,
      park: true,
    };

    expect(findLoadedSavedSequenceName([horsehead, m42], "Horsehead Ha 10m")).toBe(
      "Horsehead Ha 10m",
    );
    expect(findLoadedSavedSequenceName([horsehead, m42], "Horsehead Nebula")).toBe(
      "Horsehead Ha 10m",
    );
    expect(findLoadedSavedSequenceName([horsehead, m42, m42Sho], "M42")).toBeUndefined();
    expect(findLoadedSavedSequenceName([horsehead, m42], "Andromeda")).toBeUndefined();
    expect(findLoadedSavedSequenceName([horsehead, m42], "")).toBeUndefined();
    expect(findLoadedSavedSequenceName([horsehead, m42], undefined)).toBeUndefined();
  });
});
