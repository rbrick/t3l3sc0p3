import type { ObservatoryProviderKind, ObservatorySettings } from "@t3tools/contracts";
import type { ObservatoryDriver, ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import type * as Effect from "effect/Effect";
import type { HttpClient } from "effect/http";

/**
 * Control software on this host (NINA today). Adding another means one module implementing this and
 * an entry in `providers`; tools, status and sequences only see `ObservatoryDriver`.
 */
export interface ObservatoryProvider {
  readonly kind: Exclude<ObservatoryProviderKind, "none">;
  readonly connect: (
    settings: ObservatorySettings,
  ) => Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError, HttpClient.HttpClient>;
  /** Starts the control software unless it is already running; fails when settings forbid it. */
  readonly launch: (
    settings: ObservatorySettings,
  ) => Effect.Effect<"started" | "alreadyRunning", ObservatoryDriverError>;
  /** Shown when the software runs but its API never answers. */
  readonly apiHint: (settings: ObservatorySettings) => string;
  /** Install locations found on this host, best first. */
  readonly detect: Effect.Effect<ReadonlyArray<string>>;
}
