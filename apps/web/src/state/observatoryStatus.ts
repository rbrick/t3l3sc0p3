import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { getObservatoryStatus } from "@t3tools/client-runtime/observatory/status";
import {
  encodeRemoteRigTarget,
  resolveNinaInstances,
  type EnvironmentId,
  type ObservatorySettings,
  type ObservatoryStatus,
} from "@t3tools/contracts";
import { msg } from "gt-react";
import { useEffect, useSyncExternalStore } from "react";

import type { MessageResolver } from "../i18n/messages";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "./session";

/** Each status read touches a dozen NINA routes per rig; half a minute keeps that light. */
const OBSERVATORY_STATUS_POLL_MS = 30_000;

export type ObservatoryStatusLoad =
  | { readonly type: "loading" }
  | { readonly type: "loaded"; readonly status: ObservatoryStatus }
  | { readonly type: "error" };

const LOADING_LOAD: ObservatoryStatusLoad = { type: "loading" };
const ERROR_LOAD: ObservatoryStatusLoad = { type: "error" };

export interface ResolvedObservatoryRig {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly instanceId?: string | undefined;
  readonly label: string;
  readonly shortLabel: string;
  readonly kind: "nina" | "remote";
}

export function observatoryRigKey(
  environmentId: EnvironmentId,
  instanceId?: string | undefined,
): string {
  const trimmed = instanceId?.trim();
  return trimmed !== undefined && trimmed !== "" && trimmed !== "default"
    ? `${environmentId}::${trimmed}`
    : environmentId;
}

export function resolveEnvironmentRigs(
  environmentId: EnvironmentId,
  environmentLabel: string,
  observatory: ObservatorySettings,
): ReadonlyArray<ResolvedObservatoryRig> {
  const ninaInstances = resolveNinaInstances(observatory);
  const remoteRigs = observatory.remoteRigs;
  const totalCount = ninaInstances.length + remoteRigs.length;
  const ninaEntries: ResolvedObservatoryRig[] = ninaInstances.map((instance) => {
    const isLegacyDefault = observatory.nina.instances.length === 0;
    const instanceId = isLegacyDefault ? undefined : instance.id;
    const showInstanceName = totalCount > 1 || !isLegacyDefault;
    return {
      key: observatoryRigKey(environmentId, instanceId),
      environmentId,
      ...(instanceId === undefined ? {} : { instanceId }),
      label: showInstanceName ? `${environmentLabel} · ${instance.name}` : environmentLabel,
      shortLabel: showInstanceName ? instance.name : environmentLabel,
      kind: "nina" as const,
    };
  });
  const remoteEntries: ResolvedObservatoryRig[] = remoteRigs.map((rig) => {
    const instanceId = encodeRemoteRigTarget(rig.id);
    return {
      key: observatoryRigKey(environmentId, instanceId),
      environmentId,
      instanceId,
      label: `${environmentLabel} · ${rig.name}`,
      shortLabel: rig.name,
      kind: "remote" as const,
    };
  });
  return [...ninaEntries, ...remoteEntries];
}

type StatusFetcher = (
  prepared: PreparedConnection,
  signal: AbortSignal,
  instanceId?: string,
) => Promise<ObservatoryStatus>;

interface Entry {
  load: ObservatoryStatusLoad;
  consecutiveFailures: number;
  readonly listeners: Set<() => void>;
  readonly retainers: Map<
    symbol,
    { readonly connection: PreparedConnection; readonly instanceId?: string | undefined }
  >;
  timer: ReturnType<typeof setInterval> | null;
  abort: AbortController | null;
  lastConnection: PreparedConnection | null;
  lastInstanceId: string | undefined;
}

const createEntry = (): Entry => ({
  load: LOADING_LOAD,
  consecutiveFailures: 0,
  listeners: new Set(),
  retainers: new Map(),
  timer: null,
  abort: null,
  lastConnection: null,
  lastInstanceId: undefined,
});

const latestRetainer = (entry: Entry) => {
  let latest: {
    readonly connection: PreparedConnection;
    readonly instanceId?: string | undefined;
  } | null = null;
  for (const retainer of entry.retainers.values()) latest = retainer;
  return latest;
};

/** Shares one polled status entry per rig across sidebar, header, dashboard, and panel views. */
export function createObservatoryStatusStore(
  fetchStatus: StatusFetcher,
  pollMs = OBSERVATORY_STATUS_POLL_MS,
) {
  const entries = new Map<string, Entry>();

  const ensureEntry = (key: string) => {
    let entry = entries.get(key);
    if (entry === undefined) {
      entry = createEntry();
      entries.set(key, entry);
    }
    return entry;
  };

  const notify = (entry: Entry) => {
    for (const listener of entry.listeners) listener();
  };

  const runFetch = (entry: Entry, connection: PreparedConnection, instanceId?: string) => {
    entry.abort?.abort();
    const controller = new AbortController();
    entry.abort = controller;
    entry.lastConnection = connection;
    entry.lastInstanceId = instanceId;
    void fetchStatus(connection, controller.signal, instanceId)
      .then((status) => {
        if (entry.abort !== controller || controller.signal.aborted) return;
        entry.abort = null;
        entry.consecutiveFailures = 0;
        entry.load = { type: "loaded", status };
        notify(entry);
      })
      .catch(() => {
        if (entry.abort !== controller || controller.signal.aborted) return;
        entry.abort = null;
        entry.consecutiveFailures += 1;
        if (entry.load.type === "loaded" && entry.consecutiveFailures < 2) {
          return;
        }
        if (entry.load !== ERROR_LOAD) {
          entry.load = ERROR_LOAD;
          notify(entry);
        }
      });
  };

  const subscribe = (key: string, listener: () => void): (() => void) => {
    const entry = ensureEntry(key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  };

  const getLoad = (key: string): ObservatoryStatusLoad => entries.get(key)?.load ?? LOADING_LOAD;

  const peekStatus = (key: string): ObservatoryStatus | null => {
    const load = entries.get(key)?.load;
    return load?.type === "loaded" ? load.status : null;
  };

  const retain = (key: string, prepared: PreparedConnection, instanceId?: string): (() => void) => {
    const entry = ensureEntry(key);
    const token = Symbol("observatory-status-retainer");
    const wasIdle = entry.retainers.size === 0;
    entry.retainers.set(token, { connection: prepared, instanceId });
    entry.lastConnection = prepared;
    entry.lastInstanceId = instanceId;
    if (wasIdle) {
      runFetch(entry, prepared, instanceId);
      entry.timer = setInterval(() => {
        const latest = latestRetainer(entry);
        if (latest !== null) runFetch(entry, latest.connection, latest.instanceId);
      }, pollMs);
    }
    return () => {
      entry.retainers.delete(token);
      if (entry.retainers.size === 0) {
        if (entry.timer !== null) {
          clearInterval(entry.timer);
          entry.timer = null;
        }
        if (entry.abort !== null) {
          entry.abort.abort();
          entry.abort = null;
        }
      }
    };
  };

  const refresh = (key: string, prepared?: PreparedConnection, instanceId?: string): void => {
    const entry = prepared ? ensureEntry(key) : entries.get(key);
    if (entry === undefined) return;
    const retainer = latestRetainer(entry);
    const connection = prepared ?? retainer?.connection ?? entry.lastConnection;
    if (connection === null) return;
    runFetch(entry, connection, instanceId ?? retainer?.instanceId ?? entry.lastInstanceId);
  };

  return { subscribe, getLoad, peekStatus, retain, refresh };
}

const defaultStore = createObservatoryStatusStore((prepared, signal, instanceId) =>
  runEnvironmentSpeech(getObservatoryStatus(prepared, { instance: instanceId }), { signal }),
);

export function peekObservatoryStatus(
  environmentId: EnvironmentId,
  instanceId?: string,
): ObservatoryStatus | null {
  return defaultStore.peekStatus(observatoryRigKey(environmentId, instanceId));
}

export function refreshObservatoryStatus(
  environmentId: EnvironmentId,
  instanceIdOrPrepared?: string | PreparedConnection,
  preparedMaybe?: PreparedConnection,
): void {
  const instanceId = typeof instanceIdOrPrepared === "string" ? instanceIdOrPrepared : undefined;
  const prepared = typeof instanceIdOrPrepared === "string" ? preparedMaybe : instanceIdOrPrepared;
  defaultStore.refresh(observatoryRigKey(environmentId, instanceId), prepared, instanceId);
}

export function useObservatoryStatus(
  environmentId: EnvironmentId | null,
  enabled = true,
  instanceId?: string,
): ObservatoryStatusLoad {
  const activeId = enabled ? environmentId : null;
  const activeKey = activeId === null ? null : observatoryRigKey(activeId, instanceId);
  const prepared = usePreparedConnection(activeId);
  const connection = prepared._tag === "Some" ? prepared.value : null;

  const load = useSyncExternalStore(
    (listener) =>
      activeKey === null ? () => undefined : defaultStore.subscribe(activeKey, listener),
    () => (activeKey === null ? LOADING_LOAD : defaultStore.getLoad(activeKey)),
    () => LOADING_LOAD,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps one shared per-rig status poll active while a rig surface is mounted.
  useEffect(() => {
    if (activeKey === null || connection === null) return;
    return defaultStore.retain(activeKey, connection, instanceId);
  }, [activeKey, connection, instanceId]);

  return load;
}

export type RigStatusTone = "ok" | "warn" | "danger" | "off";

export function rigStatusTone(status: ObservatoryStatus | null): RigStatusTone {
  if (status === null || status.control.state !== "online") return "off";
  if (status.safe === false) return "danger";
  return status.sequence?.running === true ? "ok" : "warn";
}

export function rigShortStatus(status: ObservatoryStatus | null, resolve: MessageResolver): string {
  if (status === null || status.control.state !== "online") return resolve(msg("Offline"));
  if (status.safe === false) return resolve(msg("Unsafe"));
  if (status.sequence?.running === true) {
    const path = status.sequence.runningPath;
    const step = path.slice(1).join(" › ") || path[0] || "";
    return step === "" ? resolve(msg("Running")) : resolve(msg("Running {step}", { step }));
  }
  return resolve(msg("Idle"));
}
