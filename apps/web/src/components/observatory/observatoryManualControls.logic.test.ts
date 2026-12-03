import { describe, expect, it } from "vite-plus/test";

import {
  isImmediateEquipmentStop,
  parseCoolingTempC,
  parseIntInRange,
  parseOptionalNonNegativeInt,
  parsePositiveNumber,
} from "./observatoryManualControls.logic";

describe("observatoryManualControls.logic", () => {
  it("treats safety stops and aborts as immediate while other commands ask on takeover", () => {
    expect(isImmediateEquipmentStop({ target: "mount", action: "stop" })).toBe(true);
    expect(isImmediateEquipmentStop({ target: "camera", action: "abort" })).toBe(true);
    expect(isImmediateEquipmentStop({ target: "focuser", action: "stop" })).toBe(true);
    expect(isImmediateEquipmentStop({ target: "focuser", action: "cancelAutofocus" })).toBe(true);
    expect(isImmediateEquipmentStop({ target: "guider", action: "stop" })).toBe(true);
    expect(isImmediateEquipmentStop({ target: "dome", action: "stop" })).toBe(true);

    expect(isImmediateEquipmentStop({ target: "mount", action: "home" })).toBe(false);
    expect(isImmediateEquipmentStop({ target: "camera", action: "capture", durationSec: 5 })).toBe(
      false,
    );
    expect(isImmediateEquipmentStop({ target: "filterWheel", action: "select", filter: "L" })).toBe(
      false,
    );
    expect(isImmediateEquipmentStop({ target: "flatPanel", action: "openCover" })).toBe(false);
  });

  it("validates manual exposure, gain, cooling, and integer fields cleanly", () => {
    expect(parsePositiveNumber("5")).toBe(5);
    expect(parsePositiveNumber("0.5")).toBe(0.5);
    expect(parsePositiveNumber("0")).toBeNull();
    expect(parsePositiveNumber("-1")).toBeNull();
    expect(parsePositiveNumber("  ")).toBeNull();

    expect(parseOptionalNonNegativeInt("")).toBeUndefined();
    expect(parseOptionalNonNegativeInt("0")).toBe(0);
    expect(parseOptionalNonNegativeInt("100")).toBe(100);
    expect(parseOptionalNonNegativeInt("-1")).toBeNull();
    expect(parseOptionalNonNegativeInt("1.5")).toBeNull();

    expect(parseCoolingTempC("-10")).toBe(-10);
    expect(parseCoolingTempC("30")).toBe(30);
    expect(parseCoolingTempC("-51")).toBeNull();
    expect(parseCoolingTempC("31")).toBeNull();
    expect(parseCoolingTempC("")).toBeNull();

    expect(parseIntInRange("12000", 0)).toBe(12000);
    expect(parseIntInRange("50", 0, 100)).toBe(50);
    expect(parseIntInRange("101", 0, 100)).toBeNull();
    expect(parseIntInRange("1.5", 0)).toBeNull();
  });
});
