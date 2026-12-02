import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { getObservatoryStatus } from "@t3tools/client-runtime/observatory/status";
import type { EnvironmentId, ObservatoryStatus } from "@t3tools/contracts";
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

type StatusFetcher = (
  prepared: PreparedConnection,
  signal: AbortSignal,
) => Promise<ObservatoryStatus>;

interface Entry {
  load: ObservatoryStatusLoad;
  consecutiveFailures: number;
  readonly listeners: Set<() => void>;
  readonly retainers: Map<symbol, PreparedConnection>;
  timer: ReturnType<typeof setInterval> | null;
  abort: AbortController | null;
  lastConnection: PreparedConnection | null;
}

const createEntry = (): Entry => ({
  load: LOADING_LOAD,
  consecutiveFailures: 0,
  listeners: new Set(),
  retainers: new Map(),
  timer: null,
  abort: null,
  lastConnection: null,
});

const latestRetainerConnection = (entry: Entry): PreparedConnection | null => {
  let latest: PreparedConnection | null = null;
  for (const connection of entry.retainers.values()) latest = connection;
  return latest;
};

/** Shares one polled status entry per rig across sidebar, header, dashboard, and panel views. */
export function createObservatoryStatusStore(
  fetchStatus: StatusFetcher,
  pollMs = OBSERVATORY_STATUS_POLL_MS,
) {
  const entries = new Map<EnvironmentId, Entry>();

  const ensureEntry = (environmentId: EnvironmentId) => {
    let entry = entries.get(environmentId);
    if (entry === undefined) {
      entry = createEntry();
      entries.set(environmentId, entry);
    }
    return entry;
  };

  const notify = (entry: Entry) => {
    for (const listener of entry.listeners) listener();
  };

  const runFetch = (entry: Entry, connection: PreparedConnection) => {
    entry.abort?.abort();
    const controller = new AbortController();
    entry.abort = controller;
    entry.lastConnection = connection;
    void fetchStatus(connection, controller.signal)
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

  const subscribe = (environmentId: EnvironmentId, listener: () => void): (() => void) => {
    const entry = ensureEntry(environmentId);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  };

  const getLoad = (environmentId: EnvironmentId): ObservatoryStatusLoad =>
    entries.get(environmentId)?.load ?? LOADING_LOAD;

  const peekStatus = (environmentId: EnvironmentId): ObservatoryStatus | null => {
    const load = entries.get(environmentId)?.load;
    return load?.type === "loaded" ? load.status : null;
  };

  const retain = (environmentId: EnvironmentId, prepared: PreparedConnection): (() => void) => {
    const entry = ensureEntry(environmentId);
    const token = Symbol("observatory-status-retainer");
    const wasIdle = entry.retainers.size === 0;
    entry.retainers.set(token, prepared);
    entry.lastConnection = prepared;
    if (wasIdle) {
      runFetch(entry, prepared);
      entry.timer = setInterval(() => {
        const latest = latestRetainerConnection(entry);
        if (latest !== null) runFetch(entry, latest);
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

  const refresh = (environmentId: EnvironmentId, prepared?: PreparedConnection): void => {
    const entry = prepared ? ensureEntry(environmentId) : entries.get(environmentId);
    if (entry === undefined) return;
    const connection = prepared ?? latestRetainerConnection(entry) ?? entry.lastConnection;
    if (connection === null) return;
    runFetch(entry, connection);
  };

  return { subscribe, getLoad, peekStatus, retain, refresh };
}

const defaultStore = createObservatoryStatusStore((prepared, signal) =>
  runEnvironmentSpeech(getObservatoryStatus(prepared), { signal }),
);

export const peekObservatoryStatus = defaultStore.peekStatus;
export const refreshObservatoryStatus = defaultStore.refresh;

export function useObservatoryStatus(
  environmentId: EnvironmentId | null,
  enabled = true,
): ObservatoryStatusLoad {
  const activeId = enabled ? environmentId : null;
  const prepared = usePreparedConnection(activeId);
  const connection = prepared._tag === "Some" ? prepared.value : null;

  const load = useSyncExternalStore(
    (listener) =>
      activeId === null ? () => undefined : defaultStore.subscribe(activeId, listener),
    () => (activeId === null ? LOADING_LOAD : defaultStore.getLoad(activeId)),
    () => LOADING_LOAD,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps one shared per-rig status poll active while a rig surface is mounted.
  useEffect(() => {
    if (activeId === null || connection === null) return;
    return defaultStore.retain(activeId, connection);
  }, [activeId, connection]);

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
