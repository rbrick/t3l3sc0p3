import {
  encodeRemoteRigTarget,
  parseRemoteRigTarget,
  resolveNinaInstances,
  type ObservatoryInstanceSummary,
  type ObservatoryNinaInstance,
  type ObservatoryProviderKind,
  type ObservatorySequence,
  type ObservatorySettings,
  type ObservatoryTargetKind,
  type ObservatoryTargets,
  type ObservatoryTargetSort,
  type ThreadId,
} from "@t3tools/contracts";
import { targetsUp } from "@t3tools/observatory-core/catalog";
import { fieldOfView } from "@t3tools/observatory-core/framing";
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
import {
  makeRemoteRigDriver,
  proxyRemoteSequenceCommand,
  proxyRemoteSequenceLoad,
  resolveRemoteRigFromSettings,
} from "./RemoteRigProxy.ts";
import {
  makeObservatoryImageQueueInScope,
  type ObservatoryImageQueue,
} from "@t3tools/observatory-nina/ObservatoryImageQueue";
import type { ObservatoryProvider, ObservatoryProviderTarget } from "./provider.ts";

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

interface InstanceRuntime {
  readonly starting: Semaphore.Semaphore;
  readonly controller: Ref.Ref<ThreadId | undefined>;
  readonly loadedSequence: Ref.Ref<LoadedSequenceRecord | undefined>;
  readonly images: ObservatoryImageQueue;
}

/** This host is the rig (with optional multiple named NINA instances). */
export class Observatory extends Context.Service<
  Observatory,
  {
    readonly settings: Effect.Effect<ObservatorySettings, ObservatoryDriverError>;
    /** The thread whose agent last moved the default rig. In memory, so a server restart frees the rig. */
    readonly controller: Ref.Ref<ThreadId | undefined>;
    /** Last sequence loaded through T3 on the default instance. */
    readonly loadedSequence: Ref.Ref<LoadedSequenceRecord | undefined>;
    readonly controllerFor: (
      instanceId?: string,
    ) => Effect.Effect<Ref.Ref<ThreadId | undefined>, ObservatoryDriverError>;
    readonly loadedSequenceFor: (
      instanceId?: string,
    ) => Effect.Effect<Ref.Ref<LoadedSequenceRecord | undefined>, ObservatoryDriverError>;
    /** Configured rig instances on this host (and remote rigs in later milestones). */
    readonly listInstances: Effect.Effect<
      ReadonlyArray<ObservatoryInstanceSummary>,
      ObservatoryDriverError
    >;
    readonly resolveInstance: (
      instanceId?: string,
    ) => Effect.Effect<ObservatoryNinaInstance, ObservatoryDriverError>;
    /** The control software's driver, started first when auto-start allows it. */
    readonly driver: Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError>;
    readonly driverFor: (
      instanceId?: string,
    ) => Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError>;
    /** The driver only if the software already answers; for status reads that must not launch it. */
    readonly connected: Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError>;
    readonly connectedFor: (
      instanceId?: string,
    ) => Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError>;
    /** Starts the software because a person asked, even with auto-start off. */
    readonly start: (
      profileId?: string,
      instanceId?: string,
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
      instanceId?: string,
    ) => Effect.Effect<ObservatorySequence, ObservatoryDriverError>;
    /** Catalog objects up in the rig's sky now (or at dusk), from its site and field of view. */
    readonly targets: (
      query: TargetQuery,
      instanceId?: string,
    ) => Effect.Effect<ObservatoryTargets, ObservatoryDriverError>;
    /** Where a provider's software is installed on this host, best first. */
    readonly detect: (
      kind: Exclude<ObservatoryProviderKind, "none">,
    ) => Effect.Effect<ReadonlyArray<string>>;
    /** For target lookups, which leave the tailnet for CDS. */
    readonly http: HttpClient.HttpClient;
    /** Single-worker LRU cache & queue for downscaled frame previews on the default instance. */
    readonly images: ObservatoryImageQueue;
    readonly imagesFor: (
      instanceId?: string,
    ) => Effect.Effect<ObservatoryImageQueue, ObservatoryDriverError>;
  }
>()("t3/observatory/Observatory") {}

export interface TargetQuery {
  readonly minAltitudeDeg?: number;
  readonly kinds?: ReadonlyArray<ObservatoryTargetKind>;
  readonly query?: string;
  readonly sort?: ObservatoryTargetSort;
  readonly limit?: number;
}

export const make = Effect.gen(function* () {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const http = yield* HttpClient.HttpClient;
  const serviceScope = yield* Effect.scope;
  const providers: Record<Exclude<ObservatoryProviderKind, "none">, ObservatoryProvider> = {
    nina: yield* NinaProvider.make,
  };
  const runtimeCreationLock = yield* Semaphore.make(1);
  const runtimes = new Map<string, InstanceRuntime>();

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

  const toProviderTarget = (
    instance: ObservatoryNinaInstance,
    totalCount: number,
  ): ObservatoryProviderTarget => ({
    port: instance.port,
    profileId: instance.profileId,
    autoStart: instance.autoStart,
    allowParallel: totalCount > 1,
  });

  const configured = Effect.fn("Observatory.configured")(function* (instanceId?: string) {
    const current = yield* settings;
    if (current.provider === "none") {
      return yield* new ObservatoryDriverError({
        operation: "connect",
        reason: "notConfigured",
        detail: "No telescope control software is set up on this host. Choose one in Settings.",
      });
    }
    const instances = resolveNinaInstances(current);
    const trimmedId = instanceId?.trim();
    const resolved =
      trimmedId === undefined || trimmedId === ""
        ? instances[0]
        : instances.find((candidate) => candidate.id === trimmedId);
    if (resolved === undefined) {
      return yield* new ObservatoryDriverError({
        operation: "connect",
        reason: "refused",
        detail:
          instances.length === 0
            ? "No NINA instances are configured."
            : `Unknown NINA instance "${trimmedId}". Available: ${instances.map((i) => `${i.id} (${i.name})`).join(", ")}.`,
      });
    }
    return {
      current,
      provider: providers[current.provider],
      instance: resolved,
      target: toProviderTarget(resolved, instances.length),
    };
  });

  const connected = Effect.fnUntraced(function* (
    provider: ObservatoryProvider,
    current: ObservatorySettings,
    target: ObservatoryProviderTarget,
  ) {
    const driver = yield* provider
      .connect(current, target)
      .pipe(Effect.provideService(HttpClient.HttpClient, http));
    yield* driver.ping;
    return driver;
  });

  const waitForApi = (
    provider: ObservatoryProvider,
    current: ObservatorySettings,
    target: ObservatoryProviderTarget,
    launched: "started" | "alreadyRunning",
  ) =>
    connected(provider, current, target).pipe(
      Effect.retry(Schedule.spaced(STARTUP_POLL)),
      Effect.timeoutOrElse({
        duration: launched === "started" ? STARTUP_TIMEOUT : RUNNING_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new ObservatoryDriverError({
              operation: "start",
              reason: "unreachable",
              detail: provider.apiHint(current, target),
            }),
          ),
      }),
    );

  const startAndConnect = Effect.fn("Observatory.startAndConnect")(function* (
    provider: ObservatoryProvider,
    current: ObservatorySettings,
    target: ObservatoryProviderTarget,
    requested: boolean,
    profileId?: string,
  ): Effect.fn.Return<ObservatoryDriver["Service"], ObservatoryDriverError> {
    // Another caller may have started it while this one waited for the permit.
    const ready = yield* Effect.option(connected(provider, current, target));
    if (Option.isSome(ready)) return ready.value;
    return yield* waitForApi(
      provider,
      current,
      target,
      yield* provider.launch(current, requested, profileId, target),
    );
  });

  const getOrCreateRuntime = Effect.fn("Observatory.getOrCreateRuntime")(function* (id: string) {
    const existing = runtimes.get(id);
    if (existing !== undefined) return existing;
    return yield* runtimeCreationLock.withPermits(1)(
      Effect.gen(function* () {
        const doubleChecked = runtimes.get(id);
        if (doubleChecked !== undefined) return doubleChecked;
        const created: InstanceRuntime = {
          starting: yield* Semaphore.make(1),
          controller: yield* Ref.make<ThreadId | undefined>(undefined),
          loadedSequence: yield* Ref.make<LoadedSequenceRecord | undefined>(undefined),
          images: yield* makeObservatoryImageQueueInScope(serviceScope, (index) =>
            configured(id).pipe(
              Effect.flatMap(({ current, provider, target }) =>
                connected(provider, current, target),
              ),
              Effect.flatMap((driver) => driver.image(index)),
            ),
          ),
        };
        runtimes.set(id, created);
        return created;
      }),
    );
  });

  const defaultRuntime = yield* getOrCreateRuntime("default");

  const resolveRemoteOrFail = Effect.fn("Observatory.resolveRemoteOrFail")(function* (
    current: ObservatorySettings,
    instanceId?: string,
  ) {
    const resolved = resolveRemoteRigFromSettings(current, instanceId);
    if (resolved !== undefined) return resolved;
    const parsed = parseRemoteRigTarget(instanceId);
    if (parsed !== undefined) {
      return yield* new ObservatoryDriverError({
        operation: "connect",
        reason: "refused",
        detail: `Unknown remote rig "${parsed.rigId}".`,
      });
    }
    return undefined;
  });

  const resolveRuntime = Effect.fn("Observatory.resolveRuntime")(function* (instanceId?: string) {
    const current = yield* settings;
    const remote = yield* resolveRemoteOrFail(current, instanceId);
    if (remote !== undefined) {
      return yield* getOrCreateRuntime(remote.targetId);
    }
    const { instance } = yield* configured(instanceId);
    return yield* getOrCreateRuntime(instance.id);
  });

  const connectedFor = Effect.fn("Observatory.connected")(function* (instanceId?: string) {
    const current = yield* settings;
    const remote = yield* resolveRemoteOrFail(current, instanceId);
    if (remote !== undefined) {
      const driver = makeRemoteRigDriver(http, remote.rig, remote.subInstance);
      yield* driver.ping;
      return driver;
    }
    const { provider, target } = yield* configured(instanceId);
    return yield* connected(provider, current, target);
  });

  const launching = Effect.fn("Observatory.launching")(function* (
    requested: boolean,
    profileId?: string,
    instanceId?: string,
  ) {
    const current = yield* settings;
    const remote = yield* resolveRemoteOrFail(current, instanceId);
    if (remote !== undefined) {
      if (requested) {
        const result = yield* proxyRemoteSequenceCommand(
          http,
          remote.rig,
          { action: "launch", ...(profileId === undefined ? {} : { profileId }) },
          remote.subInstance,
        );
        if (!result.ok) {
          return yield* new ObservatoryDriverError({
            operation: "start",
            reason: "unreachable",
            detail: result.detail,
          });
        }
      }
      return makeRemoteRigDriver(http, remote.rig, remote.subInstance);
    }
    const { provider, instance, target } = yield* configured(instanceId);
    const runtime = yield* getOrCreateRuntime(instance.id);
    const first = yield* Effect.result(connected(provider, current, target));
    if (first._tag === "Success") return first.success;
    if (first.failure.reason !== "unreachable") return yield* first.failure;
    return yield* runtime.starting.withPermits(1)(
      startAndConnect(provider, current, target, requested, profileId),
    );
  });

  const driverFor = (instanceId?: string) => launching(false, undefined, instanceId);
  const driver = driverFor(undefined);
  const start = (profileId?: string, instanceId?: string) => launching(true, profileId, instanceId);
  const profiles = configured().pipe(Effect.flatMap(({ provider }) => provider.profiles));

  const listInstances: Effect.Effect<
    ReadonlyArray<ObservatoryInstanceSummary>,
    ObservatoryDriverError
  > = settings.pipe(
    Effect.map((current) => [
      ...resolveNinaInstances(current).map((instance) => ({
        id: instance.id,
        name: instance.name,
        port: instance.port,
        kind: "nina" as const,
      })),
      ...current.remoteRigs.map((rig) => ({
        id: encodeRemoteRigTarget(rig.id),
        name: rig.name,
        kind: "remote" as const,
      })),
    ]),
  );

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
    instanceId?: string,
  ) {
    const current = yield* settings;
    const sequence =
      "saved" in input ? current.sequences.find((saved) => saved.name === input.saved) : input;
    if (sequence === undefined) {
      return yield* new ObservatoryDriverError({
        operation: "load sequence",
        reason: "refused",
        detail: `No saved sequence is named "${"saved" in input ? input.saved : ""}".`,
      });
    }
    const remote = yield* resolveRemoteOrFail(current, instanceId);
    if (remote !== undefined) {
      const runtime = yield* getOrCreateRuntime(remote.targetId);
      yield* proxyRemoteSequenceLoad(http, remote.rig, sequence, remote.subInstance, false);
      yield* Ref.set(runtime.loadedSequence, {
        name: sequence.name,
        targetName: sequence.target.name,
      });
      return sequence;
    }
    const resolvedInstance = yield* configured(instanceId).pipe(
      Effect.map(({ instance }) => instance),
    );
    const runtime = yield* getOrCreateRuntime(resolvedInstance.id);
    yield* (yield* driverFor(resolvedInstance.id)).loadSequence(sequence);
    yield* Ref.set(runtime.loadedSequence, {
      name: sequence.name,
      targetName: sequence.target.name,
    });
    return sequence;
  });

  const resolveInstance = Effect.fn("Observatory.resolveInstance")(function* (instanceId?: string) {
    const current = yield* settings;
    const remote = yield* resolveRemoteOrFail(current, instanceId);
    if (remote !== undefined) {
      return {
        id: remote.targetId,
        name: remote.rig.name,
        port: 0,
        profileId: "",
        autoStart: false,
      } satisfies ObservatoryNinaInstance;
    }
    return (yield* configured(instanceId)).instance;
  });

  const targets = Effect.fn("Observatory.targets")(function* (
    query: TargetQuery,
    instanceId?: string,
  ) {
    const status = yield* (yield* driverFor(instanceId)).status;
    if (status.site === undefined) {
      return yield* new ObservatoryDriverError({
        operation: "find targets",
        detail:
          "The rig's location is unknown. Set it in NINA's profile (Options > General > Astrometry) or connect the mount.",
        reason: "refused",
      });
    }
    const fov = status.optics === undefined ? undefined : fieldOfView(status.optics);
    const found = targetsUp({
      site: status.site,
      at: new Date(),
      minAltitudeDeg: query.minAltitudeDeg ?? 30,
      ...(fov === undefined ? {} : { fov }),
      ...(query.kinds === undefined ? {} : { kinds: query.kinds }),
      ...(query.query === undefined ? {} : { query: query.query }),
      ...(query.sort === undefined ? {} : { sort: query.sort }),
      limit: Math.min(Math.max(query.limit ?? 24, 1), 100),
    });
    return {
      evaluatedAt: found.evaluatedAt.toISOString(),
      ...(found.dark === undefined
        ? {}
        : { dark: { start: found.dark.start.toISOString(), end: found.dark.end.toISOString() } }),
      moon: found.moon,
      ...(fov === undefined ? {} : { fov: { widthDeg: fov.widthDeg, heightDeg: fov.heightDeg } }),
      targets: found.targets,
      total: found.total,
    } satisfies ObservatoryTargets;
  });

  return Observatory.of({
    settings,
    controller: defaultRuntime.controller,
    loadedSequence: defaultRuntime.loadedSequence,
    controllerFor: (instanceId) =>
      resolveRuntime(instanceId).pipe(Effect.map((runtime) => runtime.controller)),
    loadedSequenceFor: (instanceId) =>
      resolveRuntime(instanceId).pipe(Effect.map((runtime) => runtime.loadedSequence)),
    listInstances,
    resolveInstance,
    driver,
    driverFor,
    connected: connectedFor(undefined),
    connectedFor,
    start,
    profiles,
    saveSequence,
    loadSequence,
    targets,
    detect: Effect.fn("Observatory.detect")((kind) => providers[kind].detect),
    http,
    images: defaultRuntime.images,
    imagesFor: (instanceId) =>
      resolveRuntime(instanceId).pipe(Effect.map((runtime) => runtime.images)),
  });
});

export const layer = Layer.effect(Observatory, make).pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(ProcessRunner.layer),
);
