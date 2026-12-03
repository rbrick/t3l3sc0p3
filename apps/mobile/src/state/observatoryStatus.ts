import { useAtomValue } from "@effect/atom-react";
import { useIsFocused } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { getObservatoryStatus } from "@t3tools/client-runtime/observatory/status";
import type { EnvironmentId, ObservatoryStatus } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { HttpClient } from "effect/http";
import { Atom, AtomRegistry } from "effect/reactivity";
import { useCallback, useEffect, useRef, useState } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useAppForeground } from "../lib/appState";
import { appAtomRegistry } from "./atom-registry";
import {
  mobileObservatoryRigKey,
  resolveMobileObservatoryRigs,
  type MobileObservatoryRig,
} from "./observatoryRigs";
import { environmentServerConfigsAtom } from "./server";
import { usePreparedConnection } from "./session";

const MOBILE_STATUS_POLL_MS = 3_000;

const mobileObservatoryRigsAtom = Atom.make((get) =>
  resolveMobileObservatoryRigs(get(environmentServerConfigsAtom)),
).pipe(Atom.withLabel("mobile-observatory-rigs"));

export function useMobileObservatoryRigs(): ReadonlyArray<MobileObservatoryRig> {
  return useAtomValue(mobileObservatoryRigsAtom);
}

/** Runs an observatory HTTP Effect using the active connection runtime (handling Relay/DPoP auth). */
export function runMobileObservatoryEffect<A, E>(
  effect: Effect.Effect<A, E, HttpClient.HttpClient>,
  options?: Effect.RunOptions,
): Promise<A> {
  return Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) => Effect.provide(effect, context)),
    ),
    options,
  );
}

export interface MobileObservatoryStatusState {
  readonly status: ObservatoryStatus | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
  readonly refresh: () => void;
}

interface Snapshot {
  readonly rigKey: string | null;
  readonly status: ObservatoryStatus | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly error: string | null;
}

export function useMobileObservatoryStatus(
  environmentId: EnvironmentId | null,
  instanceId?: string | undefined,
  enabled = true,
): MobileObservatoryStatusState {
  const isFocused = useIsFocused();
  const isForeground = useAppForeground();
  const prepared = usePreparedConnection(environmentId);
  const rigKey = environmentId === null ? null : mobileObservatoryRigKey(environmentId, instanceId);

  const [snapshot, setSnapshot] = useState<Snapshot>({
    rigKey,
    status: null,
    loading: enabled && rigKey !== null,
    refreshing: false,
    error: null,
  });

  const active =
    enabled && isFocused && isForeground && rigKey !== null && prepared._tag === "Some";
  const pollRef = useRef<(() => void) | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls external NINA/observatory HTTP status while this screen is focused and foregrounded.
  useEffect(() => {
    if (!active) {
      pollRef.current = null;
      return;
    }

    const abort = new AbortController();
    let inFlight = false;

    const fetchOnce = (manual: boolean) => {
      if (abort.signal.aborted || inFlight) return;
      inFlight = true;
      setSnapshot((prev) => ({
        rigKey,
        status: prev.rigKey === rigKey ? prev.status : null,
        loading: prev.rigKey !== rigKey || prev.status === null,
        refreshing: manual,
        error: prev.rigKey === rigKey ? prev.error : null,
      }));

      void runMobileObservatoryEffect(
        getObservatoryStatus(prepared.value, { instance: instanceId }),
        { signal: abort.signal },
      )
        .then((nextStatus) => {
          if (abort.signal.aborted) return;
          setSnapshot({
            rigKey,
            status: nextStatus,
            loading: false,
            refreshing: false,
            error: null,
          });
        })
        .catch((cause) => {
          if (abort.signal.aborted) return;
          const detail = errorDisplayMessage(cause) ?? String(cause);
          setSnapshot((prev) => ({
            rigKey,
            status: prev.rigKey === rigKey ? prev.status : null,
            loading: false,
            refreshing: false,
            error: detail,
          }));
        })
        .finally(() => {
          inFlight = false;
        });
    };

    pollRef.current = () => fetchOnce(true);
    fetchOnce(false);
    const timer = setInterval(() => fetchOnce(false), MOBILE_STATUS_POLL_MS);

    return () => {
      pollRef.current = null;
      abort.abort();
      clearInterval(timer);
    };
  }, [active, instanceId, prepared, rigKey]);

  const refresh = useCallback(() => {
    pollRef.current?.();
  }, []);

  if (snapshot.rigKey !== rigKey) {
    return {
      status: null,
      loading: active,
      refreshing: false,
      error: null,
      refresh,
    };
  }

  return {
    status: snapshot.status,
    loading: snapshot.loading,
    refreshing: snapshot.refreshing,
    error: snapshot.error,
    refresh,
  };
}
