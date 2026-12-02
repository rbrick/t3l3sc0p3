import {
  DEFAULT_OBSERVATORY_SETTINGS,
  type EnvironmentId,
  type ObservatorySettings,
  type ServerConfig,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { mobileObservatoryRigKey, resolveMobileObservatoryRigs } from "./observatoryRigs";

const decodeServerConfig = Schema.decodeUnknownSync(Schema.Any);

function makeConfig(
  environmentId: string,
  label: string,
  observatory: ObservatorySettings,
): [EnvironmentId, ServerConfig] {
  return [
    environmentId as EnvironmentId,
    decodeServerConfig({
      environment: { environmentId, label },
      settings: { observatory },
    }) as ServerConfig,
  ];
}

describe("mobile observatoryStatus helpers", () => {
  it("formats rig keys consistently for default and named instances", () => {
    const env = "env-1" as EnvironmentId;
    expect(mobileObservatoryRigKey(env)).toBe("env-1");
    expect(mobileObservatoryRigKey(env, "")).toBe("env-1");
    expect(mobileObservatoryRigKey(env, "default")).toBe("env-1");
    expect(mobileObservatoryRigKey(env, "wide")).toBe("env-1::wide");
    expect(mobileObservatoryRigKey(env, "remote:pier-b")).toBe("env-1::remote:pier-b");
  });

  it("returns no rigs when NINA and remote rigs are unconfigured", () => {
    const configs = new Map([makeConfig("env-1", "Observatory PC", DEFAULT_OBSERVATORY_SETTINGS)]);
    expect(resolveMobileObservatoryRigs(configs)).toEqual([]);
  });

  it("includes single legacy NINA instances and skips instance label when alone", () => {
    const configs = new Map([
      makeConfig("env-1", "Observatory PC", {
        ...DEFAULT_OBSERVATORY_SETTINGS,
        provider: "nina",
      }),
    ]);
    expect(resolveMobileObservatoryRigs(configs)).toEqual([
      {
        key: "env-1",
        environmentId: "env-1",
        label: "Observatory PC",
        shortLabel: "Observatory PC",
        kind: "nina",
      },
    ]);
  });

  it("includes remote rigs even when the host has no local NINA provider", () => {
    const configs = new Map([
      makeConfig("env-1", "Controller", {
        ...DEFAULT_OBSERVATORY_SETTINGS,
        provider: "none",
        remoteRigs: [
          {
            id: "wide-rig",
            name: "Widefield Rig",
            url: "http://100.64.0.10:3790",
            token: "secret",
          },
        ],
      }),
    ]);
    expect(resolveMobileObservatoryRigs(configs)).toEqual([
      {
        key: "env-1::remote:wide-rig",
        environmentId: "env-1",
        instanceId: "remote:wide-rig",
        label: "Controller · Widefield Rig",
        shortLabel: "Widefield Rig",
        kind: "remote",
      },
    ]);
  });

  it("resolves multi-instance local NINA and remote rigs together across hosts", () => {
    const configs = new Map([
      makeConfig("env-1", "Pier 1", {
        ...DEFAULT_OBSERVATORY_SETTINGS,
        provider: "nina",
        nina: {
          ...DEFAULT_OBSERVATORY_SETTINGS.nina,
          instances: [
            { id: "main", name: "Main Scope", port: 1888, profileId: "", autoStart: true },
            { id: "guide", name: "Solar", port: 1889, profileId: "", autoStart: false },
          ],
        },
        remoteRigs: [
          {
            id: "rooftop",
            name: "Rooftop",
            url: "http://100.64.0.12:3790",
            token: "tok",
          },
        ],
      }),
    ]);

    expect(resolveMobileObservatoryRigs(configs)).toEqual([
      {
        key: "env-1::main",
        environmentId: "env-1",
        instanceId: "main",
        label: "Pier 1 · Main Scope",
        shortLabel: "Main Scope",
        kind: "nina",
      },
      {
        key: "env-1::guide",
        environmentId: "env-1",
        instanceId: "guide",
        label: "Pier 1 · Solar",
        shortLabel: "Solar",
        kind: "nina",
      },
      {
        key: "env-1::remote:rooftop",
        environmentId: "env-1",
        instanceId: "remote:rooftop",
        label: "Pier 1 · Rooftop",
        shortLabel: "Rooftop",
        kind: "remote",
      },
    ]);
  });
});
