import {
  type DeviceKind,
  type DeviceState,
  type MountAction,
  ObservatoryDriver,
  ObservatoryDriverError,
  type ObservatoryStatus,
} from "@t3tools/observatory-core/driver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import { guidingHistory, imageSummary, sequenceActivity } from "./NinaActivity.ts";
import { toNinaSequenceJson } from "./NinaSequence.ts";

/** Enough frames to see focus drift without reading a whole night's list into status. */
const RECENT_IMAGES = 12;

/** Every Advanced API v2 response, success or not, comes in this envelope. */
const Envelope = Schema.Struct({
  Response: Schema.Unknown,
  Error: Schema.optional(Schema.String),
  Success: Schema.Boolean,
});

const Device = { Connected: Schema.Boolean, Name: Schema.optional(Schema.String) };

// Drivers that cannot compute a value leave it null or "NaN" (seen for Altitude); read those as 0.
const Reading = Schema.optional(Schema.Unknown);
const MountInfo = Schema.Struct({
  ...Device,
  // ASCOM's ITelescope units, which NINA passes through: RA in hours, the rest in degrees.
  RightAscension: Reading,
  Declination: Reading,
  Altitude: Reading,
  Azimuth: Reading,
  SiteLatitude: Reading,
  SiteLongitude: Reading,
  SiteElevation: Reading,
  SideOfPier: Schema.optional(Schema.NullOr(Schema.String)),
  AtPark: Reading,
  TrackingEnabled: Reading,
  Slewing: Reading,
});

const reading = (value: unknown): number => {
  const parsed = typeof value === "string" ? Number(value) : value;
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : 0;
};

const CameraInfo = Schema.Struct({
  ...Device,
  XSize: Schema.optional(Schema.Number),
  YSize: Schema.optional(Schema.Number),
  PixelSize: Schema.optional(Schema.Number),
  Temperature: Schema.optional(Schema.Number),
  IsExposing: Schema.optional(Schema.Boolean),
});

const FilterWheelInfo = Schema.Struct({
  ...Device,
  AvailableFilters: Schema.optional(Schema.Array(Schema.Struct({ Name: Schema.String }))),
});

const SafetyMonitorInfo = Schema.Struct({ ...Device, IsSafe: Schema.optional(Schema.Boolean) });
const DeviceInfo = Schema.Struct(Device);
const isObservatoryDriverError = Schema.is(ObservatoryDriverError);

/** Devices read only for their connection state, by Advanced API equipment path. */
const OTHER_DEVICES: ReadonlyArray<readonly [DeviceKind, string]> = [
  ["focuser", "focuser"],
  ["rotator", "rotator"],
  ["guider", "guider"],
  ["dome", "dome"],
  ["flatPanel", "flatdevice"],
  ["switch", "switch"],
  ["weather", "weather"],
];

export const make = Effect.fn("NinaDriver.make")(function* (baseUrl: string) {
  const http = yield* HttpClient.HttpClient;
  const root = `${baseUrl.replace(/\/+$/, "")}/v2/api`;

  const send = (operation: string, request: HttpClientRequest.HttpClientRequest) =>
    http.execute(request).pipe(
      Effect.timeout("30 seconds"),
      Effect.mapError(
        (error) =>
          new ObservatoryDriverError({
            operation,
            reason: "unreachable",
            detail: `NINA did not answer at ${baseUrl} (${String(error)})`,
          }),
      ),
      // NINA reports refusals (mount parked, sequence running) as 4xx with an envelope.
      Effect.flatMap((response) =>
        HttpClientResponse.schemaBodyJson(Envelope)(response).pipe(
          Effect.mapError(
            () =>
              new ObservatoryDriverError({
                operation,
                reason: "unreachable",
                detail: `NINA answered HTTP ${response.status} without an Advanced API body. Is the Advanced API plugin installed and on v2?`,
              }),
          ),
        ),
      ),
      Effect.flatMap((envelope) =>
        envelope.Success
          ? Effect.succeed(envelope.Response)
          : Effect.fail(
              new ObservatoryDriverError({
                operation,
                reason: "refused",
                detail: envelope.Error || "NINA refused the request",
              }),
            ),
      ),
    );

  const call = (
    operation: string,
    path: string,
    params: Record<string, string | number | boolean> = {},
  ) =>
    send(
      operation,
      HttpClientRequest.get(`${root}${path}`).pipe(HttpClientRequest.setUrlParams(params)),
    );

  const read = <A, I>(operation: string, path: string, schema: Schema.Codec<A, I>) =>
    call(operation, path).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError((error) =>
        isObservatoryDriverError(error)
          ? error
          : new ObservatoryDriverError({
              operation,
              reason: "unreachable",
              detail: `Unexpected response shape from ${path}: ${String(error)}`,
            }),
      ),
    );

  const recentImages = call("read images", "/image-history", { all: true }).pipe(
    Effect.map((history) =>
      Array.isArray(history)
        ? history.flatMap((entry, index) => imageSummary(index, entry) ?? []).slice(-RECENT_IMAGES)
        : [],
    ),
  );

  /** The active profile's telescope focal length; the camera itself reports its sensor. */
  const focalLength = call("read profile", "/profile/show", { active: true }).pipe(
    Effect.map((profile) => {
      const telescope =
        typeof profile === "object" && profile !== null && "TelescopeSettings" in profile
          ? profile.TelescopeSettings
          : undefined;
      const value =
        typeof telescope === "object" && telescope !== null && "FocalLength" in telescope
          ? telescope.FocalLength
          : undefined;
      return typeof value === "number" && value > 0 ? value : undefined;
    }),
  );

  const status = Effect.all(
    {
      mount: read("status", "/equipment/mount/info", MountInfo),
      camera: read("status", "/equipment/camera/info", CameraInfo),
      filterWheel: read("status", "/equipment/filterwheel/info", FilterWheelInfo),
      safety: read("status", "/equipment/safetymonitor/info", SafetyMonitorInfo),
      others: Effect.forEach(
        OTHER_DEVICES,
        ([kind, path]) =>
          read("status", `/equipment/${path}/info`, DeviceInfo).pipe(
            Effect.map((info): DeviceState => ({
              kind,
              connected: info.Connected,
              name: info.Name ?? "",
            })),
            // An older plugin without this route should not hide the devices it does report.
            Effect.catchTags({
              ObservatoryDriverError: (error) =>
                error.reason === "unreachable" && error.detail.startsWith("NINA did not answer")
                  ? Effect.fail(error)
                  : Effect.succeed<DeviceState>({ kind, connected: false, name: "" }),
            }),
          ),
        { concurrency: "unbounded" },
      ),
      // Neither is worth failing status over: the sequencer may be uninitialized or no frame taken.
      sequence: call("read sequence", "/sequence/json").pipe(
        Effect.map(sequenceActivity),
        Effect.orElseSucceed(() => undefined),
      ),
      recentImages: recentImages.pipe(Effect.orElseSucceed(() => [])),
      focalLengthMm: focalLength.pipe(Effect.orElseSucceed(() => undefined)),
    },
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(
      ({
        mount,
        camera,
        filterWheel,
        safety,
        others,
        sequence,
        recentImages,
        focalLengthMm,
      }): ObservatoryStatus => ({
        driver: "NINA",
        devices: [
          { kind: "mount", connected: mount.Connected, name: mount.Name ?? "" },
          { kind: "camera", connected: camera.Connected, name: camera.Name ?? "" },
          { kind: "filterWheel", connected: filterWheel.Connected, name: filterWheel.Name ?? "" },
          ...others,
          { kind: "safetyMonitor", connected: safety.Connected, name: safety.Name ?? "" },
        ],
        site:
          mount.Connected && mount.SiteLatitude != null && mount.SiteLongitude != null
            ? {
                latitudeDeg: reading(mount.SiteLatitude),
                longitudeDeg: reading(mount.SiteLongitude),
                elevationM: reading(mount.SiteElevation),
              }
            : undefined,
        mount: {
          connected: mount.Connected,
          raDeg: reading(mount.RightAscension) * 15,
          decDeg: reading(mount.Declination),
          altitudeDeg: reading(mount.Altitude),
          azimuthDeg: reading(mount.Azimuth),
          sideOfPier:
            mount.SideOfPier === "pierEast"
              ? "east"
              : mount.SideOfPier === "pierWest"
                ? "west"
                : "unknown",
          parked: mount.AtPark === true,
          tracking: mount.TrackingEnabled === true,
          slewing: mount.Slewing === true,
        },
        camera: {
          connected: camera.Connected,
          name: camera.Name ?? "",
          temperatureC: camera.Temperature,
          exposing: camera.IsExposing ?? false,
        },
        filters: filterWheel.Connected
          ? (filterWheel.AvailableFilters ?? []).map((filter) => filter.Name)
          : [],
        safe: safety.Connected ? safety.IsSafe : undefined,
        sequence,
        recentImages,
        optics:
          camera.Connected &&
          camera.XSize !== undefined &&
          camera.YSize !== undefined &&
          camera.PixelSize !== undefined &&
          camera.PixelSize > 0 &&
          focalLengthMm !== undefined
            ? {
                widthPx: camera.XSize,
                heightPx: camera.YSize,
                pixelSizeUm: camera.PixelSize,
                focalLengthMm,
              }
            : undefined,
      }),
    ),
    Effect.withSpan("NinaDriver.status"),
  );

  const mount = (action: MountAction) => {
    switch (action.action) {
      case "park":
        return call("park", "/equipment/mount/park");
      case "unpark":
        return call("unpark", "/equipment/mount/unpark");
      case "stop":
        return call("stop slew", "/equipment/mount/slew/stop");
      case "slew":
        return call("slew", "/equipment/mount/slew", {
          ra: action.target.raDeg,
          dec: action.target.decDeg,
          center: action.center,
          waitForResult: false,
        });
    }
  };

  return ObservatoryDriver.of({
    name: "NINA",
    ping: read("ping", "/version", Schema.String).pipe(Effect.asVoid),
    status,
    mount: Effect.fn("ObservatoryDriver.mount")((action) => mount(action).pipe(Effect.map(String))),
    readSequence: call("read sequence", "/sequence/state"),
    guiding: read(
      "read guider",
      "/equipment/guider/info",
      Schema.Struct({ ...Device, State: Schema.optional(Schema.NullOr(Schema.String)) }),
    ).pipe(
      Effect.flatMap((info) =>
        info.Connected
          ? call("read guide graph", "/equipment/guider/graph").pipe(
              Effect.map((graph) => {
                const history = guidingHistory(graph);
                return history === undefined
                  ? undefined
                  : { ...history, state: info.State ?? undefined };
              }),
            )
          : Effect.undefined,
      ),
      Effect.withSpan("NinaDriver.guiding"),
    ),
    image: Effect.fn("ObservatoryDriver.image")(function* (index) {
      const response = yield* http
        .execute(
          HttpClientRequest.get(`${root}/image/${index}`).pipe(
            HttpClientRequest.setUrlParams({
              stream: true,
              resize: true,
              scale: 0.25,
              quality: 75,
              autoPrepare: true,
            }),
          ),
        )
        .pipe(
          Effect.timeout("30 seconds"),
          Effect.mapError(
            (error) =>
              new ObservatoryDriverError({
                operation: "read image",
                reason: "unreachable",
                detail: `NINA did not answer at ${baseUrl} (${String(error)})`,
              }),
          ),
        );
      if (response.status !== 200) {
        return yield* new ObservatoryDriverError({
          operation: "read image",
          reason: "refused",
          detail: `NINA has no image ${index} (HTTP ${response.status}).`,
        });
      }
      return new Uint8Array(
        yield* response.arrayBuffer.pipe(
          Effect.mapError(
            () =>
              new ObservatoryDriverError({
                operation: "read image",
                reason: "unreachable",
                detail: "NINA's image download was cut off.",
              }),
          ),
        ),
      );
    }),
    loadSequence: Effect.fn("ObservatoryDriver.loadSequence")(function* (sequence) {
      const wheel = yield* read("read filters", "/equipment/filterwheel/info", FilterWheelInfo);
      const filters = (wheel.AvailableFilters ?? []).map((filter, position) => ({
        name: filter.Name,
        position,
      }));
      const missing = sequence.exposures.flatMap((row) =>
        row.filter !== undefined && !filters.some((filter) => filter.name === row.filter)
          ? [row.filter]
          : [],
      );
      if (missing.length > 0) {
        return yield* new ObservatoryDriverError({
          operation: "load sequence",
          reason: "refused",
          detail: `NINA's filter wheel has no ${missing.join(", ")}. Its filters: ${filters.map((filter) => filter.name).join(", ") || "none"}.`,
        });
      }
      yield* send(
        "load sequence",
        HttpClientRequest.post(`${root}/sequence/load`).pipe(
          HttpClientRequest.bodyText(toNinaSequenceJson(sequence, filters), "application/json"),
        ),
      );
    }),
    runSequence: Effect.fn("ObservatoryDriver.runSequence")((action) =>
      call(`${action} sequence`, `/sequence/${action}`).pipe(Effect.asVoid),
    ),
  });
});
