import * as Effect from "effect/Effect";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";

// Status fans out to NINA and the pier camera, each with its own shorter timeout.
const STATUS_TIMEOUT_MS = 20_000;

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
      method: "GET" as const,
      timeoutMs: STATUS_TIMEOUT_MS,
    })),
  );

/** Reads this host's rig; reading it starts the control software when auto-start is on. */
export const getObservatoryStatus = Effect.fn("clientRuntime.observatory.getStatus")(function* (
  prepared: PreparedConnection,
) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    ...(yield* request(prepared)),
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
    url: (urls) => urls.detect({ query: { provider } }),
    request: ({ client, headers }) => client.detect({ headers, query: { provider } }),
  });
});
