import type {
  ObservatoryCameraServerAction,
  ObservatoryEquipmentCommand,
  ObservatorySequenceCommand,
  ObservatoryTargetKind,
  ObservatoryTargetSort,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";

// Status fans out to NINA and the pier camera, each with its own shorter timeout.
const STATUS_TIMEOUT_MS = 20_000;

export interface ObservatoryInstanceOptions {
  readonly instance?: string | undefined;
}

const instanceQuery = (options?: ObservatoryInstanceOptions) =>
  options?.instance !== undefined && options.instance !== "" ? { instance: options.instance } : {};

export const controlObservatoryCameraServer = Effect.fn("clientRuntime.observatory.cameraServer")(
  function* (
    prepared: PreparedConnection,
    action: ObservatoryCameraServerAction,
    options?: ObservatoryInstanceOptions,
  ) {
    const query = instanceQuery(options);
    return yield* executeAuthenticatedEnvironmentHttpRequest({
      ...(yield* request(prepared)),
      timeoutMs:
        action === "download" || action === "devices" || action === "start"
          ? 120_000
          : STATUS_TIMEOUT_MS,
      method: "POST",
      url: (urls) => urls.cameraServer({ query }),
      request: ({ client, headers }) =>
        client.cameraServer({ headers, query, payload: { action } }),
    });
  },
);

const request = (prepared: PreparedConnection) =>
  Effect.all({
    signer: Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
    remoteAuthorization: Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
  }).pipe(
    Effect.map((auth) => ({
      prepared,
      ...auth,
      group: "observatory" as const,
      timeoutMs: STATUS_TIMEOUT_MS,
    })),
  );

/** Reads this host's rig; reading it starts the control software when auto-start is on. */
export const getObservatoryStatus = Effect.fn("clientRuntime.observatory.getStatus")(function* (
  prepared: PreparedConnection,
  options?: ObservatoryInstanceOptions,
) {
  const query = instanceQuery(options);
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.status({ query }),
    request: ({ client, headers }) => client.status({ headers, query }),
  });
});

/** Install locations of the control software on the host, for setup. */
export const detectObservatoryProvider = Effect.fn("clientRuntime.observatory.detect")(function* (
  prepared: PreparedConnection,
  provider: "nina",
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.detect({ query: { provider } }),
    request: ({ client, headers }) => client.detect({ headers, query: { provider } }),
  });
});

/** Loads a saved sequence, or starts or stops the loaded one; refusals come back as `detail`. */
export const sendObservatorySequenceCommand = Effect.fn("clientRuntime.observatory.sequence")(
  function* (
    prepared: PreparedConnection,
    command: ObservatorySequenceCommand,
    options?: ObservatoryInstanceOptions,
  ) {
    const query = instanceQuery(options);
    return yield* executeAuthenticatedEnvironmentHttpRequest({
      ...(yield* request(prepared)),
      method: "POST",
      url: (urls) => urls.sequence({ query }),
      request: ({ client, headers }) => client.sequence({ headers, query, payload: command }),
    });
  },
);

/** Runs a direct manual equipment command (mount home, snapshot, filter change, flat cover). */
export const sendObservatoryEquipmentCommand = Effect.fn("clientRuntime.observatory.equipment")(
  function* (
    prepared: PreparedConnection,
    command: ObservatoryEquipmentCommand,
    options?: ObservatoryInstanceOptions,
  ) {
    const query = instanceQuery(options);
    return yield* executeAuthenticatedEnvironmentHttpRequest({
      ...(yield* request(prepared)),
      method: "POST",
      url: (urls) => urls.equipment({ query }),
      request: ({ client, headers }) => client.equipment({ headers, query, payload: command }),
    });
  },
);

/** A target's catalog position, looked up by name on the rig. */
export const resolveObservatoryTarget = Effect.fn("clientRuntime.observatory.target")(function* (
  prepared: PreparedConnection,
  name: string,
  options?: ObservatoryInstanceOptions,
) {
  const query = { name, ...instanceQuery(options) };
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.target({ query }),
    request: ({ client, headers }) => client.target({ headers, query }),
  });
});

/** Requests a downscaled JPEG preview from the rig's frame queue; returns ready, queued/processing, or failed. */
export const getObservatoryImage = Effect.fn("clientRuntime.observatory.image")(function* (
  prepared: PreparedConnection,
  index: number,
  options?: ObservatoryInstanceOptions & { readonly retry?: boolean },
) {
  const query = {
    index,
    ...(options?.retry ? { retry: "1" as const } : {}),
    ...instanceQuery(options),
  };
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.image({ query }),
    request: ({ client, headers }) => client.image({ headers, query }),
  });
});

/** The control software's saved profiles on the host, to start it with one. */
export const getObservatoryProfiles = Effect.fn("clientRuntime.observatory.profiles")(function* (
  prepared: PreparedConnection,
  options?: ObservatoryInstanceOptions,
) {
  const query = instanceQuery(options);
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.profiles({ query }),
    request: ({ client, headers }) => client.profiles({ headers, query }),
  });
});

/** Recent guide corrections on the host's guider, if one is guiding. */
export const getObservatoryGuiding = Effect.fn("clientRuntime.observatory.guiding")(function* (
  prepared: PreparedConnection,
  options?: ObservatoryInstanceOptions,
) {
  const query = instanceQuery(options);
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.guiding({ query }),
    request: ({ client, headers }) => client.guiding({ headers, query }),
  });
});

export interface ObservatoryTargetsQuery {
  readonly kinds?: ReadonlyArray<ObservatoryTargetKind>;
  readonly query?: string;
  readonly sort?: ObservatoryTargetSort;
  readonly minAltitudeDeg?: number;
  readonly limit?: number;
}

/** Catalog targets up in the rig's sky now, or at dusk before dark, ranked for tonight. */
export const getObservatoryTargets = Effect.fn("clientRuntime.observatory.targets")(function* (
  prepared: PreparedConnection,
  input: ObservatoryTargetsQuery,
  options?: ObservatoryInstanceOptions,
) {
  const query = {
    ...instanceQuery(options),
    ...(input.kinds === undefined || input.kinds.length === 0
      ? {}
      : { kinds: input.kinds.join(",") }),
    ...(input.query === undefined || input.query.trim() === ""
      ? {}
      : { query: input.query.trim() }),
    ...(input.sort === undefined ? {} : { sort: input.sort }),
    ...(input.minAltitudeDeg === undefined ? {} : { minAltitudeDeg: input.minAltitudeDeg }),
    ...(input.limit === undefined ? {} : { limit: input.limit }),
  };
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.targets({ query }),
    request: ({ client, headers }) => client.targets({ headers, query }),
  });
});
