import { describe, expect, it } from "@effect/vitest";

import { profileName } from "./NinaProvider.ts";

describe("profileName", () => {
  it("takes the profile's own name, not an equipment name nested above it", () => {
    const xml = `<?xml version="1.0" encoding="utf-8"?>
<Profile xmlns="http://schemas.datacontract.org/2004/07/NINA.Profile">
  <CameraSettings><Name>ZWO ASI2600MM</Name><Gain/></CameraSettings>
  <Id>8c1f</Id>
  <Name>Backyard RC8</Name>
</Profile>`;
    expect(profileName(xml)).toBe("Backyard RC8");
  });

  it("gives up on a file without one", () => {
    expect(profileName("<Profile><Id>1</Id></Profile>")).toBeUndefined();
  });
});
