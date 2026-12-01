import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as NinaDriver from "./NinaDriver.ts";

const ok = (Response: unknown) => ({ Response, Error: "", StatusCode: 200, Success: true });

const fakeNina = (routes: Record<string, { status?: number; body: unknown }>) => {
  const requests: Array<URL> = [];
  const bodies: Array<string> = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      requests.push(url);
      if (request.body._tag === "Uint8Array")
        bodies.push(new TextDecoder().decode(request.body.body));
      const route = routes[url.pathname.replace("/v2/api", "")];
      return HttpClientResponse.fromWeb(
        request,
        route === undefined
          ? new Response("not found", { status: 404 })
          : new Response(JSON.stringify(route.body), { status: route.status ?? 200 }),
      );
    }),
  );
  return { client, requests, bodies };
};

const driverWith = (routes: Parameters<typeof fakeNina>[0]) => {
  const nina = fakeNina(routes);
  return {
    requests: nina.requests,
    bodies: nina.bodies,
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

  it.effect("reads a mount whose driver cannot report some values", () =>
    Effect.gen(function* () {
      const { driver } = driverWith({
        "/equipment/mount/info": {
          body: ok({
            ...device,
            RightAscension: 5.5,
            Declination: null,
            Altitude: "NaN",
            Azimuth: null,
            AtPark: true,
          }),
        },
        "/equipment/camera/info": { body: ok(device) },
        "/equipment/filterwheel/info": { body: ok(device) },
        "/equipment/safetymonitor/info": { body: ok({ Connected: false }) },
      });
      const status = yield* (yield* driver).status;
      expect(status.mount).toMatchObject({ raDeg: 82.5, altitudeDeg: 0, parked: true });
      expect(status.site).toBeUndefined();
    }),
  );

  it.effect("reads the guide graph with the guider's state, and nothing without a guider", () =>
    Effect.gen(function* () {
      const guided = driverWith({
        "/equipment/guider/info": { body: ok({ Connected: true, State: "Guiding" }) },
        "/equipment/guider/graph": {
          body: ok({ PixelScale: 1.5, GuideSteps: [{ RADistanceRaw: 1, DECDistanceRaw: 0 }] }),
        },
      });
      expect(yield* (yield* guided.driver).guiding).toMatchObject({
        state: "Guiding",
        steps: [{ raArcsec: 1.5, decArcsec: 0 }],
      });
      const unguided = driverWith({ "/equipment/guider/info": { body: ok({ Connected: false }) } });
      expect(yield* (yield* unguided.driver).guiding).toBeUndefined();
      expect(unguided.requests.map((url) => url.pathname)).toEqual([
        "/v2/api/equipment/guider/info",
      ]);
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

  const sequence = {
    name: "M42 RGB",
    target: { name: "M42", raDeg: 83.8221, decDeg: -5.3911 },
    exposures: [{ filter: "R", exposureSec: 120, count: 10 }],
    autofocus: true,
    center: true,
    park: true,
  };
  const wheel = {
    "/equipment/filterwheel/info": {
      body: ok({ Connected: true, AvailableFilters: [{ Name: "L" }, { Name: "R" }] }),
    },
  };

  it.effect("loads a generated sequence with the filter wheel's own positions", () =>
    Effect.gen(function* () {
      const { driver, requests, bodies } = driverWith({
        ...wheel,
        "/sequence/load": { body: ok("Sequence loaded") },
      });
      yield* (yield* driver).loadSequence(sequence);
      expect(requests.map((url) => url.pathname)).toEqual([
        "/v2/api/equipment/filterwheel/info",
        "/v2/api/sequence/load",
      ]);
      expect(bodies[0]).toContain('"_name": "R"');
      expect(bodies[0]).toContain('"_position": 1');
    }),
  );

  it.effect("refuses a sequence naming a filter NINA does not have", () =>
    Effect.gen(function* () {
      const { driver, requests } = driverWith(wheel);
      const error = yield* (yield* driver)
        .loadSequence({ ...sequence, exposures: [{ filter: "Ha", exposureSec: 300, count: 4 }] })
        .pipe(Effect.flip);
      expect(error.reason).toBe("refused");
      expect(error.message).toContain("no Ha");
      expect(error.message).toContain("L, R");
      expect(requests).toHaveLength(1);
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
