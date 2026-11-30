import type { ObservatoryRig } from "@t3tools/contracts";
import { type ObservatoryDriver, ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import * as NinaDriver from "@t3tools/observatory-nina/NinaDriver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as ServerSettings from "../serverSettings.ts";

export class Observatory extends Context.Service<
  Observatory,
  {
    /** The configured rig, including private addresses that must stay on the server. */
    readonly rig: (rigId?: string) => Effect.Effect<ObservatoryRig, ObservatoryDriverError>;
    /** The configured control backend, read from settings on each call so edits apply at once. */
    readonly driver: (
      rigId?: string,
    ) => Effect.Effect<
      { readonly id: string; readonly name: string; readonly driver: ObservatoryDriver["Service"] },
      ObservatoryDriverError
    >;
    readonly rigs: Effect.Effect<
      ReadonlyArray<{
        readonly id: string;
        readonly name: string;
        readonly hasPierCamera: boolean;
      }>,
      ObservatoryDriverError
    >;
    /** For target lookups, which leave the tailnet for CDS. */
    readonly http: HttpClient.HttpClient;
  }
>()("t3/observatory/Observatory") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const http = yield* HttpClient.HttpClient;
  const configuredRigs = settings.getSettings.pipe(
    Effect.mapError(
      () =>
        new ObservatoryDriverError({
          operation: "read settings",
          reason: "notConfigured",
          detail: "Server settings are unavailable.",
        }),
    ),
    Effect.map(({ observatoryNinaUrl, observatoryRigs }) =>
      observatoryRigs.length > 0
        ? observatoryRigs
        : observatoryNinaUrl === ""
          ? []
          : [{ id: "default", name: "Observatory", ninaUrl: observatoryNinaUrl }],
    ),
    Effect.flatMap((items) => {
      const duplicate = items.find(
        (rig, index) => items.findIndex((candidate) => candidate.id === rig.id) !== index,
      );
      return duplicate === undefined
        ? Effect.succeed(items)
        : Effect.fail(
            new ObservatoryDriverError({
              operation: "read settings",
              reason: "notConfigured",
              detail: `Rig id "${duplicate.id}" is configured more than once.`,
            }),
          );
    }),
  );
  const rigs = configuredRigs.pipe(
    Effect.map((items) =>
      items.map((rig) => ({
        id: rig.id,
        name: rig.name,
        hasPierCamera: rig.pierCameraRtspUrl !== undefined,
      })),
    ),
  );
  const rig = Effect.fn("Observatory.rig")(function* (rigId?: string) {
    const items: ReadonlyArray<ObservatoryRig> = yield* configuredRigs;
    if (items.length === 0) {
      return yield* new ObservatoryDriverError({
        operation: "connect",
        reason: "notConfigured",
        detail: "No telescope rigs are configured.",
      });
    }
    const selected =
      rigId === undefined
        ? items.length === 1
          ? items[0]
          : undefined
        : items.find((item) => item.id === rigId);
    if (selected === undefined) {
      return yield* new ObservatoryDriverError({
        operation: "select rig",
        reason: "notConfigured",
        detail:
          rigId === undefined
            ? `Choose a rig: ${items.map((item) => item.id).join(", ")}.`
            : `Rig "${rigId}" is not configured. Available rigs: ${items.map((item) => item.id).join(", ")}.`,
      });
    }
    return selected;
  });
  const driver = Effect.fn("Observatory.driver")(function* (rigId?: string) {
    const { id, name, ninaUrl } = yield* rig(rigId);
    const nina = yield* NinaDriver.make(ninaUrl).pipe(
      Effect.provideService(HttpClient.HttpClient, http),
    );
    return { id, name, driver: nina };
  });
  return Observatory.of({ rig, driver, rigs, http });
});

export const layer = Layer.effect(Observatory, make).pipe(Layer.provide(FetchHttpClient.layer));
