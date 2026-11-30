import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "../serverSettings.ts";
import * as Observatory from "./Observatory.ts";

const rigs = [
  { id: "widefield", name: "Widefield rig", ninaUrl: "http://widefield:1888" },
  {
    id: "long-focal",
    name: "Long focal length rig",
    ninaUrl: "http://long-focal:1888",
    pierCameraRtspUrl: "rtsp://long-focal:8554/piercam",
  },
];

const layer = Observatory.layer.pipe(
  Layer.provide(ServerSettings.ServerSettingsService.layerTest({ observatoryRigs: rigs })),
);

it.effect("requires an explicit rig when multiple rigs are configured", () =>
  Effect.gen(function* () {
    const observatory = yield* Observatory.Observatory;
    const error = yield* observatory.driver().pipe(Effect.flip);
    expect(error.reason).toBe("notConfigured");
    expect(error.message).toContain("widefield, long-focal");
  }).pipe(Effect.provide(layer)),
);

it.effect("selects a named rig and reports its pier camera capability", () =>
  Effect.gen(function* () {
    const observatory = yield* Observatory.Observatory;
    const selected = yield* observatory.driver("long-focal");
    expect(selected.id).toBe("long-focal");
    expect(selected.name).toBe("Long focal length rig");
    expect(yield* observatory.rigs).toEqual([
      { id: "widefield", name: "Widefield rig", hasPierCamera: false },
      { id: "long-focal", name: "Long focal length rig", hasPierCamera: true },
    ]);
  }).pipe(Effect.provide(layer)),
);

it.effect("keeps the legacy single-NINA setting as the default rig", () =>
  Effect.gen(function* () {
    const observatory = yield* Observatory.Observatory;
    const selected = yield* observatory.driver();
    expect(selected).toMatchObject({ id: "default", name: "Observatory" });
  }).pipe(
    Effect.provide(
      Observatory.layer.pipe(
        Layer.provide(
          ServerSettings.ServerSettingsService.layerTest({
            observatoryNinaUrl: "http://imaging-pc:1888",
          }),
        ),
      ),
    ),
  ),
);

it.effect("refuses duplicate rig ids", () =>
  Effect.gen(function* () {
    const observatory = yield* Observatory.Observatory;
    const error = yield* observatory.driver("duplicate").pipe(Effect.flip);
    expect(error.message).toContain('Rig id "duplicate" is configured more than once');
  }).pipe(
    Effect.provide(
      Observatory.layer.pipe(
        Layer.provide(
          ServerSettings.ServerSettingsService.layerTest({
            observatoryRigs: [
              { id: "duplicate", name: "First", ninaUrl: "http://first:1888" },
              { id: "duplicate", name: "Second", ninaUrl: "http://second:1888" },
            ],
          }),
        ),
      ),
    ),
  ),
);
