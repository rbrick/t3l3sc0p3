import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as NinaDriver from "./NinaDriver.ts";

const ok = (Response: unknown) => ({ Response, Error: "", StatusCode: 200, Success: true });

const fakeNina = (routes: Record<string, { status?: number; body: unknown }>) => {
  const requests: Array<URL> = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      requests.push(url);
      const route = routes[url.pathname.replace("/v2/api", "")];
      return HttpClientResponse.fromWeb(
        request,
        route === undefined
          ? new Response("not found", { status: 404 })
          : new Response(JSON.stringify(route.body), { status: route.status ?? 200 }),
      );
    }),
  );
  return { client, requests };
};

const driverWith = (routes: Parameters<typeof fakeNina>[0]) => {
  const nina = fakeNina(routes);
  return {
    requests: nina.requests,
    driver: NinaDriver.make("http://imaging-pc:1888/").pipe(
      Effect.provideService(HttpClient.HttpClient, nina.client),
    ),
  };
};

const device = { Connected: true, Name: "device" };

describe("NinaDriver", () => {
  it.effect("reads status, converting the mount's RA from hours", () =>
    Effect.gen(function* () {
      const { driver } = driverWith({
        "/equipment/mount/info": {
          body: ok({
            ...device,
            RightAscension: 5.5,
            Declination: -5.4,
            Altitude: 40,
            Azimuth: 180,
            SiteLatitude: 40,
            SiteLongitude: -75,
            SiteElevation: 50,
            SideOfPier: "pierWest",
            AtPark: false,
            TrackingEnabled: true,
            Slewing: false,
          }),
        },
        "/equipment/camera/info": { body: ok({ ...device, Temperature: -10, IsExposing: true }) },
        "/equipment/filterwheel/info": {
          body: ok({ ...device, AvailableFilters: [{ Name: "R" }, { Name: "G" }, { Name: "B" }] }),
        },
        "/equipment/safetymonitor/info": { body: ok({ Connected: false }) },
        "/equipment/focuser/info": { body: ok({ Connected: true, Name: "EAF" }) },
      });
      const status = yield* (yield* driver).status;
      // Devices whose route this plugin version lacks read as not connected, not as a failure.
      expect(status.devices.find((entry) => entry.kind === "focuser")).toEqual({
        kind: "focuser",
        connected: true,
        name: "EAF",
      });
      expect(status.devices.find((entry) => entry.kind === "dome")?.connected).toBe(false);
      expect(status.devices.map((entry) => entry.kind)).toHaveLength(11);
      expect(status.mount.raDeg).toBe(82.5);
      expect(status.mount.sideOfPier).toBe("west");
      expect(status.site).toEqual({ latitudeDeg: 40, longitudeDeg: -75, elevationM: 50 });
      expect(status.filters).toEqual(["R", "G", "B"]);
      expect(status.safe).toBeUndefined();
    }),
  );

  it.effect("pings the Advanced API's version route", () =>
    Effect.gen(function* () {
      const { driver, requests } = driverWith({ "/version": { body: ok("2.2.15.0") } });
      yield* (yield* driver).ping;
      expect(requests.map((url) => url.pathname)).toEqual(["/v2/api/version"]);
    }),
  );

  it.effect("reports NINA's own refusal message", () =>
    Effect.gen(function* () {
      const { driver } = driverWith({
        "/equipment/mount/slew": {
          status: 409,
          body: { Response: "", Error: "Mount parked", StatusCode: 409, Success: false },
        },
      });
      const error = yield* (yield* driver)
        .mount({ action: "slew", target: { name: "M42", raDeg: 83.8, decDeg: -5.4 }, center: true })
        .pipe(Effect.flip);
      expect(error.reason).toBe("refused");
      expect(error.detail).toBe("Mount parked");
    }),
  );

  it.effect("loads the template, sets the target, then applies edits in order", () =>
    Effect.gen(function* () {
      const { driver, requests } = driverWith({
        "/sequence/load": { body: ok("Sequence updated") },
        "/sequence/set-target": { body: ok("Target updated") },
        "/sequence/edit": { body: ok("Updated setting") },
      });
      yield* (yield* driver).prepareSequence({
        template: "RGB-Template",
        target: { name: "M42", raDeg: 83.8, decDeg: -5.4 },
        edits: [{ path: "Imaging-Items-0-Items-2-ExposureTime", value: "120" }],
      });
      expect(requests.map((url) => `${url.pathname}?${url.searchParams}`)).toEqual([
        "/v2/api/sequence/load?sequenceName=RGB-Template",
        "/v2/api/sequence/set-target?name=M42&ra=83.8&dec=-5.4&rotation=0&index=0",
        "/v2/api/sequence/edit?path=Imaging-Items-0-Items-2-ExposureTime&value=120",
      ]);
    }),
  );

  it.effect("tells the user when the Advanced API plugin is missing", () =>
    Effect.gen(function* () {
      const { driver } = driverWith({});
      const error = yield* (yield* driver).status.pipe(Effect.flip);
      expect(error.reason).toBe("unreachable");
      expect(error.detail).toContain("Advanced API");
    }),
  );
});
