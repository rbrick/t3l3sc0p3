import * as Effect from "effect/Effect";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";

// Status fans out to NINA and the pier camera, each with its own shorter timeout.
const STATUS_TIMEOUT_MS = 20_000;

export const getObservatoryRigStatus = Effect.fn("clientRuntime.observatory.getRigStatus")(
  function* (prepared: PreparedConnection, rig: string) {
    const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
    const remoteAuthorization = yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    );
    return yield* executeAuthenticatedEnvironmentHttpRequest({
      prepared,
      signer,
      remoteAuthorization,
      group: "observatory",
      method: "GET",
      timeoutMs: STATUS_TIMEOUT_MS,
      url: (urls) => urls.status({ params: { rig } }),
      request: ({ client, headers }) => client.status({ headers, params: { rig } }),
    });
  },
);
