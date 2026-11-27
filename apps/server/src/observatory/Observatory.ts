import {
  type ObservatoryDriver,
  ObservatoryDriverError,
} from "@t3tools/observatory-core/driver";
import * as NinaDriver from "@t3tools/observatory-nina/NinaDriver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as ServerSettings from "../serverSettings.ts";

export class Observatory extends Context.Service<
  Observatory,
  {
    /** The configured control backend, read from settings on each call so edits apply at once. */
    readonly driver: Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError>;
    /** For target lookups, which leave the tailnet for CDS. */
    readonly http: HttpClient.HttpClient;
  }
>()("t3/observatory/Observatory") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const http = yield* HttpClient.HttpClient;
  const driver = settings.getSettings.pipe(
    Effect.mapError(
      () =>
        new ObservatoryDriverError({
          operation: "read settings",
          reason: "notConfigured",
          detail: "Server settings are unavailable.",
        }),
    ),
    Effect.flatMap(({ observatoryNinaUrl }) =>
      observatoryNinaUrl === ""
        ? Effect.fail(
            new ObservatoryDriverError({
              operation: "connect",
              reason: "notConfigured",
              detail:
                "No observatory is configured. Set `observatoryNinaUrl` in server settings to NINA's Advanced API origin, such as http://imaging-pc:1888.",
            }),
          )
        : NinaDriver.make(observatoryNinaUrl),
    ),
    Effect.provideService(HttpClient.HttpClient, http),
  );
  return Observatory.of({ driver, http });
});

export const layer = Layer.effect(Observatory, make).pipe(Layer.provide(FetchHttpClient.layer));
