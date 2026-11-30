import { describe, expect, it } from "@effect/vitest";

import {
  observatoryRigDraftError,
  observatoryRigFromDraft,
  saveObservatoryRig,
} from "./observatorySettings.logic.ts";

const draft = {
  id: "  widefield  ",
  name: " Widefield rig ",
  ninaUrl: " http://imaging-pc:1888 ",
  pierCameraRtspUrl: " rtsp://camera:8554/piercam ",
};

describe("observatory rig settings", () => {
  it("normalizes a valid rig", () => {
    expect(observatoryRigDraftError(draft)).toBeNull();
    expect(observatoryRigFromDraft(draft)).toEqual({
      id: "widefield",
      name: "Widefield rig",
      ninaUrl: "http://imaging-pc:1888",
      pierCameraRtspUrl: "rtsp://camera:8554/piercam",
    });
  });

  it("requires the expected protocols", () => {
    expect(observatoryRigDraftError({ ...draft, ninaUrl: "rtsp://nina" })).toBe("ninaUrl");
    expect(observatoryRigDraftError({ ...draft, pierCameraRtspUrl: "http://camera" })).toBe(
      "pierCameraRtspUrl",
    );
  });

  it("replaces an edited rig without leaving its old id behind", () => {
    expect(
      saveObservatoryRig(
        [
          { id: "old", name: "Old", ninaUrl: "http://old:1888" },
          { id: "other", name: "Other", ninaUrl: "http://other:1888" },
        ],
        "old",
        { id: "new", name: "New", ninaUrl: "http://new:1888" },
      ),
    ).toEqual([
      { id: "other", name: "Other", ninaUrl: "http://other:1888" },
      { id: "new", name: "New", ninaUrl: "http://new:1888" },
    ]);
  });
});
