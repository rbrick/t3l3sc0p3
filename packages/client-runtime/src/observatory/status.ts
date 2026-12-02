import type {
  ObservatoryCameraServerAction,
  ObservatoryEquipmentCommand,
  ObservatorySequenceCommand,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";

// Status fans out to NINA and the pier camera, each with its own shorter timeout.
const STATUS_TIMEOUT_MS = 20_000;

export const controlObservatoryCameraServer = Effect.fn("clientRuntime.observatory.cameraServer")(
  function* (prepared: PreparedConnection, action: ObservatoryCameraServerAction) {
    return yield* executeAuthenticatedEnvironmentHttpRequest({
      ...(yield* request(prepared)),
      timeoutMs:
        action === "download" || action === "devices" || action === "start"
          ? 120_000
          : STATUS_TIMEOUT_MS,
      method: "POST",
      url: (urls) => urls.cameraServer(),
      request: ({ client, headers }) => client.cameraServer({ headers, payload: { action } }),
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
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.status(),
    request: ({ client, headers }) => client.status({ headers }),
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
  function* (prepared: PreparedConnection, command: ObservatorySequenceCommand) {
    return yield* executeAuthenticatedEnvironmentHttpRequest({
      ...(yield* request(prepared)),
      method: "POST",
      url: (urls) => urls.sequence(),
      request: ({ client, headers }) => client.sequence({ headers, payload: command }),
    });
  },
);

/** Runs a direct manual equipment command (mount home, snapshot, filter change, flat cover). */
export const sendObservatoryEquipmentCommand = Effect.fn("clientRuntime.observatory.equipment")(
  function* (prepared: PreparedConnection, command: ObservatoryEquipmentCommand) {
    return yield* executeAuthenticatedEnvironmentHttpRequest({
      ...(yield* request(prepared)),
      method: "POST",
      url: (urls) => urls.equipment(),
      request: ({ client, headers }) => client.equipment({ headers, payload: command }),
    });
  },
);

/** A target's catalog position, looked up by name on the rig. */
export const resolveObservatoryTarget = Effect.fn("clientRuntime.observatory.target")(function* (
  prepared: PreparedConnection,
  name: string,
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.target({ query: { name } }),
    request: ({ client, headers }) => client.target({ headers, query: { name } }),
  });
});

/** Requests a downscaled JPEG preview from the rig's frame queue; returns ready, queued/processing, or failed. */
export const getObservatoryImage = Effect.fn("clientRuntime.observatory.image")(function* (
  prepared: PreparedConnection,
  index: number,
  options?: { readonly retry?: boolean },
) {
  const query = options?.retry ? { index, retry: "1" as const } : { index };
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
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.profiles(),
    request: ({ client, headers }) => client.profiles({ headers }),
  });
});

/** Recent guide corrections on the host's guider, if one is guiding. */
export const getObservatoryGuiding = Effect.fn("clientRuntime.observatory.guiding")(function* (
  prepared: PreparedConnection,
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
    method: "GET",
    url: (urls) => urls.guiding(),
    request: ({ client, headers }) => client.guiding({ headers }),
  });
});
