import type { ObservatoryProviderKind, ObservatorySettings } from "@t3tools/contracts";
import { type ObservatoryDriver, ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as NinaProvider from "./NinaProvider.ts";
import type { ObservatoryProvider } from "./provider.ts";

/** NINA loads plugins and equipment profiles before its API answers; allow a slow PC. */
const STARTUP_TIMEOUT = "3 minutes";
/** Already running yet silent usually means the API plugin is off, unless it is still booting. */
const RUNNING_TIMEOUT = "45 seconds";
const STARTUP_POLL = "2 seconds";

/** This host is the rig. */
export class Observatory extends Context.Service<
  Observatory,
  {
    readonly settings: Effect.Effect<ObservatorySettings, ObservatoryDriverError>;
    /** The control software's driver, started first when auto-start allows it. */
    readonly driver: Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError>;
    /** Where a provider's software is installed on this host, best first. */
    readonly detect: (
      kind: Exclude<ObservatoryProviderKind, "none">,
    ) => Effect.Effect<ReadonlyArray<string>>;
    /** For target lookups, which leave the tailnet for CDS. */
    readonly http: HttpClient.HttpClient;
  }
>()("t3/observatory/Observatory") {}

export const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const http = yield* HttpClient.HttpClient;
  const providers: Record<Exclude<ObservatoryProviderKind, "none">, ObservatoryProvider> = {
    nina: yield* NinaProvider.make,
  };
  // Two callers finding the software down must not both launch it.
  const starting = yield* Semaphore.make(1);

  const settings = serverSettings.getSettings.pipe(
    Effect.map((all) => all.observatory),
    Effect.mapError(
      () =>
        new ObservatoryDriverError({
          operation: "read settings",
          reason: "notConfigured",
          detail: "Server settings are unavailable.",
        }),
    ),
  );

  const connected = Effect.fnUntraced(function* (
    provider: ObservatoryProvider,
    current: ObservatorySettings,
  ) {
    const driver = yield* provider
      .connect(current)
      .pipe(Effect.provideService(HttpClient.HttpClient, http));
    yield* driver.ping;
    return driver;
  });

  const waitForApi = (
    provider: ObservatoryProvider,
    current: ObservatorySettings,
    launched: "started" | "alreadyRunning",
  ) =>
    connected(provider, current).pipe(
      Effect.retry(Schedule.spaced(STARTUP_POLL)),
      Effect.timeoutOrElse({
        duration: launched === "started" ? STARTUP_TIMEOUT : RUNNING_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new ObservatoryDriverError({
              operation: "start",
              reason: "unreachable",
              detail: provider.apiHint(current),
            }),
          ),
      }),
    );

  const startAndConnect = Effect.fn("Observatory.startAndConnect")(function* (
    provider: ObservatoryProvider,
    current: ObservatorySettings,
  ): Effect.fn.Return<ObservatoryDriver["Service"], ObservatoryDriverError> {
    // Another caller may have started it while this one waited for the permit.
    const ready = yield* Effect.option(connected(provider, current));
    if (Option.isSome(ready)) return ready.value;
    return yield* waitForApi(provider, current, yield* provider.launch(current));
  });

  const driver = Effect.gen(function* () {
    const current = yield* settings;
    if (current.provider === "none") {
      return yield* new ObservatoryDriverError({
        operation: "connect",
        reason: "notConfigured",
        detail: "No telescope control software is set up on this host. Choose one in Settings.",
      });
    }
    const provider = providers[current.provider];
    const first = yield* Effect.result(connected(provider, current));
    if (first._tag === "Success") return first.success;
    if (first.failure.reason !== "unreachable") return yield* first.failure;
    return yield* starting.withPermits(1)(startAndConnect(provider, current));
  }).pipe(Effect.withSpan("Observatory.driver"));

  return Observatory.of({
    settings,
    driver,
    detect: Effect.fn("Observatory.detect")((kind) => providers[kind].detect),
    http,
  });
});

export const layer = Layer.effect(Observatory, make).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(ProcessRunner.layer),
);
