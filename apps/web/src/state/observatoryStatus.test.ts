import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  DEFAULT_OBSERVATORY_SETTINGS,
  EnvironmentId,
  type ObservatoryStatus,
} from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { m } from "../i18n/messages";
import {
  createObservatoryStatusStore,
  observatoryRigKey,
  resolveEnvironmentRigs,
  rigShortStatus,
  rigStatusTone,
} from "./observatoryStatus";

const environmentId = EnvironmentId.make("environment:rig-1");

const fakeConnection = (label = "Rig 1") =>
  ({ environmentId, label }) as unknown as PreparedConnection;

const onlineStatus = (overrides: Partial<ObservatoryStatus> = {}): ObservatoryStatus => ({
  control: { state: "online", driver: "NINA" },
  devices: [],
  pierCamera: { state: "notConfigured" },
  ...overrides,
});

describe("createObservatoryStatusStore", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("dedupes status polling across multiple retainers and keeps polling until last release", async () => {
    vi.useFakeTimers();
    const calls: Array<string> = [];
    const store = createObservatoryStatusStore(async (prepared) => {
      calls.push(prepared.label);
      return onlineStatus();
    }, 30_000);

    const listener = vi.fn();
    const unsubscribe = store.subscribe(environmentId, listener);

    const release1 = store.retain(environmentId, fakeConnection("conn-1"));
    const release2 = store.retain(environmentId, fakeConnection("conn-2"));
    expect(calls).toEqual(["conn-1"]);

    await vi.waitFor(() => expect(store.getLoad(environmentId).type).toBe("loaded"));
    expect(store.peekStatus(environmentId)?.control.state).toBe("online");
    expect(listener).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toEqual(["conn-1", "conn-2"]);

    release1();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(calls).toEqual(["conn-1", "conn-2", "conn-2"]);

    release2();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toEqual(["conn-1", "conn-2", "conn-2"]);
    expect(store.peekStatus(environmentId)?.control.state).toBe("online");

    unsubscribe();
  });

  it("refreshes immediately and records errors when status fails", async () => {
    let shouldFail = true;
    const store = createObservatoryStatusStore(async () => {
      if (shouldFail) throw new Error("offline");
      return onlineStatus({ sequence: { running: true, runningPath: ["Targets", "M42"] } });
    });
    const listener = vi.fn();
    store.subscribe(environmentId, listener);

    const release = store.retain(environmentId, fakeConnection());
    await vi.waitFor(() => expect(store.getLoad(environmentId)).toEqual({ type: "error" }));
    expect(store.peekStatus(environmentId)).toBeNull();

    shouldFail = false;
    store.refresh(environmentId);
    await vi.waitFor(() =>
      expect(store.peekStatus(environmentId)?.sequence).toEqual({
        running: true,
        runningPath: ["Targets", "M42"],
      }),
    );
    expect(listener.mock.calls.length).toBeGreaterThanOrEqual(2);
    release();
  });

  it("keeps last loaded status across a single transient failure and errors after two consecutive failures", async () => {
    let shouldFail = false;
    let attempts = 0;
    const store = createObservatoryStatusStore(async () => {
      attempts++;
      if (shouldFail) throw new Error("timeout");
      return onlineStatus({ currentFilter: "Ha" });
    });

    const release = store.retain(environmentId, fakeConnection());
    await vi.waitFor(() => expect(store.peekStatus(environmentId)?.currentFilter).toBe("Ha"));

    // First failure after loaded: preserves the visible status instead of blanking out the panel.
    shouldFail = true;
    store.refresh(environmentId);
    await vi.waitFor(() => expect(attempts).toBe(2));
    await Promise.resolve();
    expect(store.getLoad(environmentId).type).toBe("loaded");
    expect(store.peekStatus(environmentId)?.currentFilter).toBe("Ha");

    // Second consecutive failure: transitions to error.
    store.refresh(environmentId);
    await vi.waitFor(() => expect(store.getLoad(environmentId)).toEqual({ type: "error" }));
    expect(store.peekStatus(environmentId)).toBeNull();

    // Recovery resets the counter so a later single failure preserves status again.
    shouldFail = false;
    store.refresh(environmentId);
    await vi.waitFor(() => expect(store.peekStatus(environmentId)?.currentFilter).toBe("Ha"));

    shouldFail = true;
    store.refresh(environmentId);
    await vi.waitFor(() => expect(attempts).toBe(5));
    await Promise.resolve();
    expect(store.getLoad(environmentId).type).toBe("loaded");
    expect(store.peekStatus(environmentId)?.currentFilter).toBe("Ha");

    release();
  });
});

describe("rig status display helpers", () => {
  it("maps rig state to tone and short status", () => {
    expect(rigStatusTone(null)).toBe("off");
    expect(rigShortStatus(null, m)).toBe("Offline");

    const offline: ObservatoryStatus = {
      control: { state: "offline", detail: "Closed" },
      devices: [],
      pierCamera: { state: "notConfigured" },
    };
    expect(rigStatusTone(offline)).toBe("off");
    expect(rigShortStatus(offline, m)).toBe("Offline");

    const idle = onlineStatus();
    expect(rigStatusTone(idle)).toBe("warn");
    expect(rigShortStatus(idle, m)).toBe("Idle");

    const running = onlineStatus({
      sequence: { running: true, runningPath: ["Targets", "M31", "Light Ha"] },
    });
    expect(rigStatusTone(running)).toBe("ok");
    expect(rigShortStatus(running, m)).toBe("Running M31 › Light Ha");

    const unsafe = onlineStatus({
      safe: false,
      sequence: { running: true, runningPath: ["Targets"] },
    });
    expect(rigStatusTone(unsafe)).toBe("danger");
    expect(rigShortStatus(unsafe, m)).toBe("Unsafe");
  });

  it("keys rig status per instance and resolves multiple NINA instances", () => {
    expect(observatoryRigKey(environmentId)).toBe(environmentId);
    expect(observatoryRigKey(environmentId, "default")).toBe(environmentId);
    expect(observatoryRigKey(environmentId, "widefield")).toBe(`${environmentId}::widefield`);

    const single = resolveEnvironmentRigs(environmentId, "Pier PC", {
      ...DEFAULT_OBSERVATORY_SETTINGS,
      provider: "nina",
    });
    expect(single).toEqual([
      {
        key: environmentId,
        environmentId,
        label: "Pier PC",
        shortLabel: "Pier PC",
        kind: "nina",
      },
    ]);

    const multi = resolveEnvironmentRigs(environmentId, "Pier PC", {
      ...DEFAULT_OBSERVATORY_SETTINGS,
      provider: "nina",
      nina: {
        ...DEFAULT_OBSERVATORY_SETTINGS.nina,
        instances: [
          { id: "wide", name: "RedCat 51", port: 1888, profileId: "", autoStart: true },
          { id: "deep", name: "Esprit 100", port: 1889, profileId: "p2", autoStart: false },
        ],
      },
    });
    expect(multi).toEqual([
      {
        key: `${environmentId}::wide`,
        environmentId,
        instanceId: "wide",
        label: "Pier PC · RedCat 51",
        shortLabel: "RedCat 51",
        kind: "nina",
      },
      {
        key: `${environmentId}::deep`,
        environmentId,
        instanceId: "deep",
        label: "Pier PC · Esprit 100",
        shortLabel: "Esprit 100",
        kind: "nina",
      },
    ]);

    const remoteOnly = resolveEnvironmentRigs(environmentId, "Home", {
      ...DEFAULT_OBSERVATORY_SETTINGS,
      provider: "none",
      remoteRigs: [
        {
          id: "pier-1",
          name: "Backyard Pier",
          url: "http://100.124.45.120:3790",
          token: "tok",
        },
      ],
    });
    expect(remoteOnly).toEqual([
      {
        key: `${environmentId}::remote:pier-1`,
        environmentId,
        instanceId: "remote:pier-1",
        label: "Home · Backyard Pier",
        shortLabel: "Backyard Pier",
        kind: "remote",
      },
    ]);
  });
});
