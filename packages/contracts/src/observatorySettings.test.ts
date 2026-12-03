import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ObservatorySettings, resolveNinaInstances } from "./observatorySettings.ts";

describe("observatory multi-instance settings", () => {
  const decodeObservatorySettings = Schema.decodeUnknownSync(ObservatorySettings);

  it("decodes legacy nina settings without instances and synthesizes default instance", () => {
    const decoded = decodeObservatorySettings({
      provider: "nina",
      nina: { executablePath: "C:\\NINA\\NINA.exe", port: 1999, autoStart: false },
    });
    expect(decoded.nina.instances).toEqual([]);
    expect(resolveNinaInstances(decoded)).toEqual([
      { id: "default", name: "NINA", port: 1999, profileId: "", autoStart: false },
    ]);
  });

  it("uses explicit named NINA instances when configured", () => {
    const decoded = decodeObservatorySettings({
      provider: "nina",
      nina: {
        executablePath: "C:\\NINA\\NINA.exe",
        port: 1888,
        autoStart: true,
        instances: [
          { id: "widefield", name: "RedCat 51", port: 1888, profileId: "p1", autoStart: true },
          { id: "deep", name: "Esprit 100", port: 1889 },
        ],
      },
    });
    expect(resolveNinaInstances(decoded)).toEqual([
      { id: "widefield", name: "RedCat 51", port: 1888, profileId: "p1", autoStart: true },
      { id: "deep", name: "Esprit 100", port: 1889, profileId: "", autoStart: false },
    ]);
    expect(resolveNinaInstances({ ...decoded, provider: "none" })).toEqual([]);
    expect(decoded.remoteRigs).toEqual([]);
  });

  it("decodes remote rigs with secret-annotated token field", () => {
    const decoded = decodeObservatorySettings({
      remoteRigs: [
        {
          id: "pier-1",
          name: "Backyard Pier",
          url: "http://100.124.45.120:3790",
          token: "secret-tok",
        },
      ],
    });
    expect(decoded.remoteRigs).toEqual([
      {
        id: "pier-1",
        name: "Backyard Pier",
        url: "http://100.124.45.120:3790",
        token: "secret-tok",
      },
    ]);
  });
});
