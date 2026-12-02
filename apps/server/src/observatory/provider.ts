import type { ObservatoryProviderKind, ObservatorySettings } from "@t3tools/contracts";
import type { ObservatoryDriver, ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import type * as Effect from "effect/Effect";
import type { HttpClient } from "effect/http";

export interface ObservatoryProviderTarget {
  readonly port: number;
  readonly profileId?: string;
  readonly autoStart: boolean;
  readonly allowParallel?: boolean;
}

/**
 * Control software on this host (NINA today). Adding another means one module implementing this and
 * an entry in `providers`; tools, status and sequences only see `ObservatoryDriver`.
 */
export interface ObservatoryProvider {
  readonly kind: Exclude<ObservatoryProviderKind, "none">;
  readonly connect: (
    settings: ObservatorySettings,
    target?: ObservatoryProviderTarget,
  ) => Effect.Effect<ObservatoryDriver["Service"], ObservatoryDriverError, HttpClient.HttpClient>;
  /**
   * Starts the control software unless it is already running. Fails when settings forbid it,
   * unless a person asked (`requested`), which overrides auto-start being off.
   */
  readonly launch: (
    settings: ObservatorySettings,
    requested: boolean,
    profileId?: string,
    target?: ObservatoryProviderTarget,
  ) => Effect.Effect<"started" | "alreadyRunning", ObservatoryDriverError>;
  /** Saved configurations the software can start with, such as NINA profiles. */
  readonly profiles: Effect.Effect<ReadonlyArray<{ readonly id: string; readonly name: string }>>;
  /** Shown when the software runs but its API never answers. */
  readonly apiHint: (settings: ObservatorySettings, target?: ObservatoryProviderTarget) => string;
  /** Install locations found on this host, best first. */
  readonly detect: Effect.Effect<ReadonlyArray<string>>;
}
