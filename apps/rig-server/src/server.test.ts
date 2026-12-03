import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";
import WebSocket from "ws";

import { loadRigConfig } from "./config.ts";
import { createRigService } from "./rigService.ts";
import { startRigHttpServer } from "./server.ts";

interface MockNinaRig {
  readonly port: number;
  readonly commands: string[];
  readonly loadedSequences: unknown[];
  readonly close: () => Promise<void>;
  setSafe: (safe: boolean) => void;
}

async function startMockNina(name: string, filters: string[] = ["L", "Ha"]): Promise<MockNinaRig> {
  const commands: string[] = [];
  const loadedSequences: unknown[] = [];
  let safe = true;

  const server = NodeHttp.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const route = url.pathname.replace(/^\/v2\/api/, "");
    const send = (response: unknown) => {
      const payload = JSON.stringify({ Response: response, Success: true });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(payload);
    };

    if (route === "/version") return send("3.1.2.0");
    if (route === "/equipment/mount/info") {
      return send({
        Connected: true,
        Name: `${name} Mount`,
        RightAscension: 5.5,
        Declination: -5.4,
        Altitude: 48,
        Azimuth: 185,
        SiteLatitude: 33.4,
        SiteLongitude: -112.1,
        SiteElevation: 350,
        SideOfPier: "pierEast",
        AtPark: false,
        TrackingEnabled: true,
        Slewing: false,
      });
    }
    if (route === "/equipment/camera/info") {
      return send({
        Connected: true,
        Name: `${name} Cam`,
        XSize: 4000,
        YSize: 3000,
        PixelSize: 3.76,
        Temperature: -10,
        TargetTemp: -10,
        CoolerOn: true,
        CanSetTemperature: true,
        IsExposing: false,
      });
    }
    if (route === "/equipment/filterwheel/info") {
      return send({
        Connected: true,
        Name: "FilterWheel",
        SelectedFilter: { Name: filters[0], Id: 0 },
        AvailableFilters: filters.map((filter, id) => ({ Name: filter, Id: id })),
      });
    }
    if (route === "/equipment/safetymonitor/info") {
      return send({ Connected: true, Name: "Safety", IsSafe: safe });
    }
    if (route === "/profile/show") {
      return send({ TelescopeSettings: { FocalLength: 400 } });
    }
    if (route === "/image-history") return send([]);
    if (route === "/sequence/json") {
      return send({
        GlobalItems: [],
        Items: [],
        TargetItems: [{ Name: "M42", Status: "CREATED" }],
      });
    }
    if (route === "/sequence/state") return send({ state: "CREATED" });
    if (route === "/equipment/mount/park") {
      commands.push(`${name}:park`);
      return send("Parked");
    }
    if (route === "/sequence/start") {
      commands.push(`${name}:start`);
      return send(true);
    }
    if (route === "/sequence/load") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      loadedSequences.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      commands.push(`${name}:load`);
      return send(true);
    }
    if (route.startsWith("/equipment/")) {
      return send({ Connected: false });
    }
    return send(true);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address() as NodeNet.AddressInfo;
  return {
    port: addr.port,
    commands,
    loadedSequences,
    setSafe: (value) => {
      safe = value;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("rig-server HTTP, WS, and MCP endpoints", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop()!;
      await fn();
    }
  });

  it("enforces bearer auth, serves multi-instance NINA APIs, config updates, and MCP tools", async () => {
    const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-rig-server-test-"));
    cleanups.push(() => NodeFSP.rm(tempDir, { recursive: true, force: true }));

    const wide = await startMockNina("Wide", ["L", "R"]);
    const deep = await startMockNina("Deep", ["Ha", "OIII"]);
    cleanups.push(
      () => deep.close(),
      () => wide.close(),
    );

    const rig = await createRigService({ baseDir: tempDir });
    cleanups.push(() => rig.dispose());

    const started = await startRigHttpServer({ rig, port: 0, host: "127.0.0.1" });
    cleanups.push(() => started.close());

    const config = await loadRigConfig(tempDir);
    expect(config.token.length).toBeGreaterThanOrEqual(24);

    // Health requires no token.
    const healthRes = await fetch(`${started.url}/health`);
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ ok: true, version: "0.1.0" });

    // Protected endpoints reject missing or wrong bearer token.
    expect((await fetch(`${started.url}/api/observatory/status`)).status).toBe(401);
    expect(
      (
        await fetch(`${started.url}/api/observatory/status`, {
          headers: { authorization: "Bearer wrong-token" },
        })
      ).status,
    ).toBe(401);

    const authHeaders = {
      authorization: `Bearer ${config.token}`,
      "content-type": "application/json",
    };

    // Configure two NINA instances via PATCH /api/observatory/config.
    const patchRes = await fetch(`${started.url}/api/observatory/config`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({
        observatory: {
          provider: "nina",
          nina: {
            executablePath: "",
            port: wide.port,
            autoStart: false,
            instances: [
              { id: "wide", name: "RedCat 51", port: wide.port, profileId: "", autoStart: false },
              { id: "deep", name: "Esprit 100", port: deep.port, profileId: "", autoStart: false },
            ],
          },
        },
      }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as { observatory: { nina: { instances: unknown[] } } };
    expect(patched.observatory.nina.instances).toHaveLength(2);

    // Query status per instance and trigger equipment on second instance only.
    const wideStatus = (await (
      await fetch(`${started.url}/api/observatory/status?instance=wide`, { headers: authHeaders })
    ).json()) as { instanceId: string; filters: string[]; instances: unknown[] };
    expect(wideStatus.instanceId).toBe("wide");
    expect(wideStatus.filters).toEqual(["L", "R"]);
    expect(wideStatus.instances).toHaveLength(2);

    const deepPark = await fetch(`${started.url}/api/observatory/equipment?instance=deep`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ target: "mount", action: "park" }),
    });
    expect(await deepPark.json()).toEqual({ ok: true, message: "Parked" });
    expect(deep.commands).toEqual(["Deep:park"]);
    expect(wide.commands).toEqual([]);

    // MCP initialize, tools/list, status, and safety monitor refusal on sequence start.
    const initRes = await fetch(`${started.url}/mcp`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(initRes.status).toBe(200);
    expect(await initRes.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { serverInfo: { name: "t3-rig-server" } },
    });

    const listRes = (await (
      await fetch(`${started.url}/mcp`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
      })
    ).json()) as { result: { tools: Array<{ name: string }> } };
    expect(listRes.result.tools.map((tool) => tool.name)).toContain("t3_observatory_sequence_run");

    // Mutating MCP call without `instance` fails with disambiguation prompt when multiple instances exist.
    const ambiguousStart = (await (
      await fetch(`${started.url}/mcp`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "t3_observatory_sequence_run", arguments: { action: "start" } },
        }),
      })
    ).json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(ambiguousStart.result.isError).toBe(true);
    expect(ambiguousStart.result.content[0]?.text).toContain("Multiple NINA instances");

    // Safety monitor refusal prevents sequence start.
    deep.setSafe(false);
    const unsafeStart = (await (
      await fetch(`${started.url}/mcp`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: {
            name: "t3_observatory_sequence_run",
            arguments: { action: "start", instance: "deep" },
          },
        }),
      })
    ).json()) as { result: { isError?: boolean; content: Array<{ text: string }> } };
    expect(unsafeStart.result.isError).toBe(true);
    expect(unsafeStart.result.content[0]?.text).toContain("safety monitor");

    // WebSocket camera stream rejects unauthenticated clients with 401.
    const wsStatus = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${started.port}/ws/observatory/camera`);
      ws.on("unexpected-response", (_req, response) => {
        ws.close();
        resolve(response.statusCode ?? 0);
      });
      ws.on("error", () => {
        // Closed on 401 unexpected-response.
      });
    });
    expect(wsStatus).toBe(401);
  });
});
