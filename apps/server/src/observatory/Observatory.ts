import type {
  ObservatoryProviderKind,
  ObservatorySequence,
  ObservatorySettings,
  ThreadId,
} from "@t3tools/contracts";
import {
  type ObservatoryDriver,
  ObservatoryDriverError,
  type SequenceActivity,
} from "@t3tools/observatory-core/driver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import { FetchHttpClient, HttpClient } from "effect/http";

import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as NinaProvider from "./NinaProvider.ts";
import { makeObservatoryImageQueue, type ObservatoryImageQueue } from "./ObservatoryImageQueue.ts";
import type { ObservatoryProvider } from "./provider.ts";

/** NINA loads plugins and equipment profiles before its API answers; allow a slow PC. */
const STARTUP_TIMEOUT = "3 minutes";
/** Already running yet silent usually means the API plugin is off, unless it is still booting. */
const RUNNING_TIMEOUT = "45 seconds";
const STARTUP_POLL = "2 seconds";

export interface LoadedSequenceRecord {
  readonly name: string;
  readonly targetName: string;
}

export function resolveLoadedSequenceName(
  sequence: SequenceActivity | undefined,
  lastLoaded: LoadedSequenceRecord | undefined,
): string | undefined {
  const targets = sequence?.loadedTargets ?? [];
  if (targets.length === 0) return undefined;
  if (lastLoaded !== undefined && targets.includes(lastLoaded.targetName)) {
    return lastLoaded.name;
  }
  return targets.join(", ");
}

/** This host is the rig. */
export class Observatory extends Context.Service<
  Observatory,
  {
    readonly settings: Effect.Effect<ObservatorySettings, ObservatoryDriverError>;
    /** The thread whose agent last moved the rig. In memory, so a server restart frees the rig. */
    readonly controller: Ref.Ref<ThreadId | undefined>;
    /** Last sequence loaded through T3, paired with its target name to match against NINA status. */
    readonly loadedSequence: Ref.Ref<LoadedSequenceRecord | undefined>;
    /** The control software's driver, started first when auto-start allows it. */
    readonly driver: Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError>;
    /** The driver only if the software already answers; for status reads that must not launch it. */
    readonly connected: Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError>;
    /** Starts the software because a person asked, even with auto-start off. */
    readonly start: (
      profileId?: string,
    ) => Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError>;
    readonly profiles: Effect.Effect<
      ReadonlyArray<{ readonly id: string; readonly name: string }>,
      ObservatoryDriverError
    >;
    /** Adds the sequence, or replaces the saved one with the same name. */
    readonly saveSequence: (
      sequence: ObservatorySequence,
    ) => Effect.Effect<void, ObservatoryDriverError>;
    /** Loads a sequence into the control software without starting it. */
    readonly loadSequence: (
      sequence: ObservatorySequence | { readonly saved: string },
    ) => Effect.Effect<ObservatorySequence, ObservatoryDriverError>;
    /** Where a provider's software is installed on this host, best first. */
    readonly detect: (
      kind: Exclude<ObservatoryProviderKind, "none">,
    ) => Effect.Effect<ReadonlyArray<string>>;
    /** For target lookups, which leave the tailnet for CDS. */
    readonly http: HttpClient.HttpClient;
    /** Single-worker LRU cache & queue for downscaled frame previews. */
    readonly images: ObservatoryImageQueue;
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
  const controller = yield* Ref.make<ThreadId | undefined>(undefined);
  const loadedSequence = yield* Ref.make<LoadedSequenceRecord | undefined>(undefined);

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
    requested: boolean,
    profileId?: string,
  ): Effect.fn.Return<ObservatoryDriver["Service"], ObservatoryDriverError> {
    // Another caller may have started it while this one waited for the permit.
    const ready = yield* Effect.option(connected(provider, current));
    if (Option.isSome(ready)) return ready.value;
    return yield* waitForApi(
      provider,
      current,
      yield* provider.launch(current, requested, profileId),
    );
  });

  const configured = Effect.gen(function* () {
    const current = yield* settings;
    if (current.provider === "none") {
      return yield* new ObservatoryDriverError({
        operation: "connect",
        reason: "notConfigured",
        detail: "No telescope control software is set up on this host. Choose one in Settings.",
      });
    }
    return { current, provider: providers[current.provider] };
  });

  const connectedDriver = configured.pipe(
    Effect.flatMap(({ current, provider }) => connected(provider, current)),
    Effect.withSpan("Observatory.connected"),
  );

  const launching = Effect.fn("Observatory.launching")(function* (
    requested: boolean,
    profileId?: string,
  ) {
    const { current, provider } = yield* configured;
    const first = yield* Effect.result(connected(provider, current));
    if (first._tag === "Success") return first.success;
    if (first.failure.reason !== "unreachable") return yield* first.failure;
    return yield* starting.withPermits(1)(startAndConnect(provider, current, requested, profileId));
  });

  const driver = launching(false);
  const start = (profileId?: string) => launching(true, profileId);
  const profiles = configured.pipe(Effect.flatMap(({ provider }) => provider.profiles));

  const settingsUnavailable = () =>
    new ObservatoryDriverError({
      operation: "save sequence",
      reason: "notConfigured",
      detail: "Server settings could not be saved.",
    });

  const saveSequence = Effect.fn("Observatory.saveSequence")(function* (
    sequence: ObservatorySequence,
  ) {
    const current = yield* settings;
    yield* serverSettings
      .updateSettings({
        observatory: {
          ...current,
          sequences: [
            ...current.sequences.filter((saved) => saved.name !== sequence.name),
            sequence,
          ],
        },
      })
      .pipe(Effect.mapError(settingsUnavailable));
  });

  const loadSequence = Effect.fn("Observatory.loadSequence")(function* (
    input: ObservatorySequence | { readonly saved: string },
  ) {
    const sequence =
      "saved" in input
        ? (yield* settings).sequences.find((saved) => saved.name === input.saved)
        : input;
    if (sequence === undefined) {
      return yield* new ObservatoryDriverError({
        operation: "load sequence",
        reason: "refused",
        detail: `No saved sequence is named "${"saved" in input ? input.saved : ""}".`,
      });
    }
    yield* (yield* driver).loadSequence(sequence);
    yield* Ref.set(loadedSequence, { name: sequence.name, targetName: sequence.target.name });
    return sequence;
  });

  const images = yield* makeObservatoryImageQueue((index) =>
    connectedDriver.pipe(Effect.flatMap((connected) => connected.image(index))),
  );

  return Observatory.of({
    settings,
    controller,
    loadedSequence,
    driver,
    connected: connectedDriver,
    start,
    profiles,
    saveSequence,
    loadSequence,
    detect: Effect.fn("Observatory.detect")((kind) => providers[kind].detect),
    http,
    images,
  });
});

export const layer = Layer.effect(Observatory, make).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(ProcessRunner.layer),
);
