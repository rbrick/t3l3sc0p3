import { describe, expect, it } from "vite-plus/test";

import { imageTargetPrompt, previewAspect, targetPreviewUrl } from "./observatoryTargets.logic";

const bat = {
  id: "Sh2-129",
  name: "Flying Bat Nebula",
  kind: "emission" as const,
  raDeg: 317.9371,
  decDeg: 59.9611,
  sizeArcmin: 140,
  altitudeDeg: 62,
  hoursUp: 4.2,
};

describe("target previews", () => {
  it("shows the rig's field when known, at the sensor's shape", () => {
    const url = new URL(targetPreviewUrl(bat, { widthDeg: 2.99, heightDeg: 2 }));
    expect(url.searchParams.get("fov")).toBe("2.9900");
    expect(url.searchParams.get("width")).toBe("320");
    expect(url.searchParams.get("height")).toBe("214");
    expect(url.searchParams.get("ra")).toBe("317.93710");
    expect(previewAspect({ widthDeg: 2.99, heightDeg: 2 })).toBeCloseTo(1.495);
  });

  it("frames a few times the target's size without a field of view", () => {
    const url = new URL(targetPreviewUrl({ ...bat, sizeArcmin: 6 }, undefined));
    expect(url.searchParams.get("fov")).toBe("0.3000");
    expect(url.searchParams.get("height")).toBe("213");
  });

  it("asks the agent to plan the target by name and position", () => {
    expect(imageTargetPrompt(bat)).toBe(
      "Plan tonight's imaging of Flying Bat Nebula (Sh2-129) at RA 317.9371°, Dec 59.9611°.",
    );
  });
});
