// @effect-diagnostics globalDate:off -- astronomy-engine planner accepts native Date instances.
import { ObservatoryCameraServerAction, ObservatorySequence } from "@t3tools/contracts";
import { allocateExposures, planNight } from "@t3tools/observatory-core/planner";
import { Target } from "@t3tools/observatory-core/target";
import * as Schema from "effect/Schema";

import type { RigService } from "./rigService.ts";

const decodeSequence = Schema.decodeUnknownSync(ObservatorySequence);
const decodeTarget = Schema.decodeUnknownSync(Target);
const decodeCameraAction = Schema.decodeUnknownSync(ObservatoryCameraServerAction);
const decodePlanFilters = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({
      name: Schema.String.check(Schema.isMinLength(1)),
      exposureSec: Schema.Number.check(Schema.isGreaterThan(0)),
      weight: Schema.optionalKey(Schema.Number.check(Schema.isGreaterThan(0))),
    }),
  ).check(Schema.isMinLength(1)),
);

const instanceProperty = {
  type: "string",
  description:
    "NINA instance id from t3_observatory_status. Required when multiple instances are configured.",
} as const;

export const RIG_MCP_TOOLS = [
  {
    name: "t3_observatory_status",
    description:
      "Read this rig's status (or list configured NINA instances): connected devices, mount, camera, filter names, safety monitor, site, pier camera, and saved sequences.",
    inputSchema: {
      type: "object",
      properties: {
        instance: instanceProperty,
      },
    },
  },
  {
    name: "t3_observatory_plan",
    description:
      "Plan a night on one target from the rig's site: resolve target name, find astronomical darkness and imaging window above minAltitudeDeg, report Moon, and allocate exposures.",
    inputSchema: {
      type: "object",
      required: ["target", "filters"],
      properties: {
        instance: instanceProperty,
        target: { type: "string", description: 'Target designation or name, e.g. "M42".' },
        filters: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            required: ["name", "exposureSec"],
            properties: {
              name: { type: "string" },
              exposureSec: { type: "number" },
              weight: { type: "number" },
            },
          },
        },
        minAltitudeDeg: { type: "number" },
        from: { type: "string" },
        setupMinutes: { type: "number" },
        overheadSec: { type: "number" },
      },
    },
  },
  {
    name: "t3_observatory_frame",
    description: "Return a `t3-frame` Markdown block to interactively frame a target in chat.",
    inputSchema: {
      type: "object",
      required: ["target", "raDeg", "decDeg"],
      properties: {
        target: { type: "string" },
        raDeg: { type: "number" },
        decDeg: { type: "number" },
        positionAngleDeg: { type: "number" },
      },
    },
  },
  {
    name: "t3_observatory_sequence_read",
    description: "Read the currently loaded NINA sequence tree.",
    inputSchema: {
      type: "object",
      properties: {
        instance: instanceProperty,
      },
    },
  },
  {
    name: "t3_observatory_sequence_load",
    description:
      "Build or select a sequence (`saved` or `sequence`) and load it into NINA without starting it.",
    inputSchema: {
      type: "object",
      properties: {
        saved: { type: "string" },
        sequence: { type: "object" },
        save: { type: "boolean" },
        instance: instanceProperty,
      },
    },
  },
  {
    name: "t3_observatory_sequence_run",
    description:
      "Start or stop the loaded sequence. Start is refused if the safety monitor is unsafe.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["start", "stop"] },
        instance: instanceProperty,
      },
    },
  },
  {
    name: "t3_observatory_mount",
    description: "Move the mount: park, unpark, stop slew, or slew to target.",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["park", "unpark", "stop", "slew"] },
        target: {
          type: "object",
          properties: {
            name: { type: "string" },
            raDeg: { type: "number" },
            decDeg: { type: "number" },
          },
        },
        center: { type: "boolean" },
        instance: instanceProperty,
      },
    },
  },
  {
    name: "t3_observatory_camera_server",
    description: "Manage this rig's pier camera server (status, download, devices, start, stop).",
    inputSchema: {
      type: "object",
      required: ["action"],
      properties: {
        action: { type: "string", enum: ["status", "start", "stop", "download", "devices"] },
      },
    },
  },
] as const;

async function resolveMcpInstance(
  rig: RigService,
  rawInstance: unknown,
  allowImplicitFirst = false,
): Promise<string | undefined> {
  const instances = await rig.listInstances();
  const trimmed = typeof rawInstance === "string" ? rawInstance.trim() : "";
  if (trimmed !== "") return trimmed;
  if (instances.length > 1 && !allowImplicitFirst) {
    throw new Error(
      `Multiple NINA instances are configured (${instances.map((i) => `${i.id} (${i.name})`).join(", ")}). Pass \`instance\` to choose which one.`,
    );
  }
  return instances[0]?.id;
}

async function callRigTool(
  rig: RigService,
  name: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  switch (name) {
    case "t3_observatory_camera_server": {
      const action = decodeCameraAction(args["action"]);
      return rig.cameraServer(action);
    }
    case "t3_observatory_status": {
      const targetInstance = await resolveMcpInstance(rig, args["instance"], true);
      const status = await rig.driverStatus(targetInstance);
      return {
        instanceId: status.instanceId,
        instanceName: status.instanceName,
        ...(status.instances.length > 0 ? { instances: status.instances } : {}),
        driver: status.driver,
        devices: status.devices,
        pierCamera: {
          state: status.pierCamera.state,
          ...(status.pierCamera.detail === undefined ? {} : { detail: status.pierCamera.detail }),
        },
        ...(status.site === undefined ? {} : { site: status.site }),
        mount: status.mount,
        camera: {
          connected: status.camera.connected,
          name: status.camera.name,
          exposing: status.camera.exposing,
          ...(status.camera.temperatureC === undefined
            ? {}
            : { temperatureC: status.camera.temperatureC }),
        },
        filters: status.filters,
        ...(status.safe === undefined ? {} : { safe: status.safe }),
        savedSequences: status.savedSequences,
        ...(status.loadedSequence === undefined ? {} : { loadedSequence: status.loadedSequence }),
        ...(status.sequence?.running === true ? { runningPath: status.sequence.runningPath } : {}),
        recentImages: status.recentImages.map((image) => ({
          takenAt: image.takenAt,
          targetName: image.targetName,
          filter: image.filter,
          exposureSec: image.exposureSec,
          ...(image.hfr === undefined ? {} : { hfr: image.hfr }),
          ...(image.stars === undefined ? {} : { stars: image.stars }),
        })),
      };
    }
    case "t3_observatory_plan": {
      const targetName = typeof args["target"] === "string" ? args["target"].trim() : "";
      if (!targetName) throw new Error("`target` is required.");
      const filters = decodePlanFilters(args["filters"]);
      const fromRaw = typeof args["from"] === "string" ? args["from"] : undefined;
      const from = fromRaw === undefined ? new Date() : new Date(fromRaw);
      if (Number.isNaN(from.getTime())) {
        throw new Error(`\`from\` is not an ISO time: ${fromRaw}`);
      }
      const targetInstance = await resolveMcpInstance(rig, args["instance"]);
      const status = await rig.driverStatus(targetInstance);
      if (status.site === undefined) {
        throw new Error("Connect the mount so its site coordinates are known, then plan again.");
      }
      const target = await rig.target(targetName);
      const minAltitudeDeg =
        typeof args["minAltitudeDeg"] === "number" ? args["minAltitudeDeg"] : 30;
      const setupMinutes = typeof args["setupMinutes"] === "number" ? args["setupMinutes"] : 15;
      const overheadSec = typeof args["overheadSec"] === "number" ? args["overheadSec"] : 8;
      const night = planNight({ site: status.site, target, from, minAltitudeDeg });
      const exposures = allocateExposures({
        windowMinutes: night.window?.minutes ?? 0,
        filters,
        setupMinutes,
        overheadSec,
      });
      return {
        target,
        site: status.site,
        ...(night.dark === undefined
          ? {}
          : { dark: { start: night.dark.start.toISOString(), end: night.dark.end.toISOString() } }),
        ...(night.window === undefined
          ? {}
          : {
              window: {
                start: night.window.start.toISOString(),
                end: night.window.end.toISOString(),
                minutes: Math.round(night.window.minutes),
                peakAltitudeDeg: Math.round(night.window.peakAltitudeDeg * 10) / 10,
              },
            }),
        moon: {
          illumination: Math.round(night.moon.illumination * 100) / 100,
          separationDeg: Math.round(night.moon.separationDeg),
        },
        exposures,
      };
    }
    case "t3_observatory_frame": {
      const target = typeof args["target"] === "string" ? args["target"] : "";
      const raDeg = args["raDeg"];
      const decDeg = args["decDeg"];
      const positionAngleDeg =
        typeof args["positionAngleDeg"] === "number" ? args["positionAngleDeg"] : 0;
      if (!target || typeof raDeg !== "number" || typeof decDeg !== "number") {
        throw new Error("`target`, `raDeg`, and `decDeg` are required.");
      }
      return {
        block: [
          "```t3-frame",
          JSON.stringify({ target, raDeg, decDeg, positionAngleDeg }),
          "```",
        ].join("\n"),
      };
    }
    case "t3_observatory_sequence_read": {
      const targetInstance = await resolveMcpInstance(rig, args["instance"]);
      return { sequence: await rig.readSequence(targetInstance) };
    }
    case "t3_observatory_sequence_load": {
      const saved = typeof args["saved"] === "string" ? args["saved"] : undefined;
      const rawSequence = args["sequence"];
      if ((saved === undefined) === (rawSequence === undefined)) {
        throw new Error("Give exactly one of `saved` or `sequence`.");
      }
      const targetInstance = await resolveMcpInstance(rig, args["instance"]);
      if (saved !== undefined) {
        const result = await rig.sequenceCommand({ action: "load", name: saved }, targetInstance);
        if (!result.ok) throw new Error(result.detail);
        return { loaded: saved };
      }
      const sequence = decodeSequence(rawSequence);
      const save = args["save"] !== false;
      const scopedInstanceId =
        typeof args["instance"] === "string" && args["instance"].trim() !== ""
          ? args["instance"].trim()
          : targetInstance !== undefined && targetInstance !== "default"
            ? targetInstance
            : undefined;
      const toLoad =
        scopedInstanceId !== undefined && sequence.instanceId === undefined
          ? { ...sequence, instanceId: scopedInstanceId }
          : sequence;
      const loaded = await rig.loadSequenceObject(toLoad, { instanceId: targetInstance, save });
      return { loaded: loaded.name };
    }
    case "t3_observatory_sequence_run": {
      const action = args["action"];
      if (action !== "start" && action !== "stop") {
        throw new Error("`action` must be 'start' or 'stop'.");
      }
      const targetInstance = await resolveMcpInstance(rig, args["instance"]);
      await rig.runSequenceDirect(action, targetInstance);
      return { action };
    }
    case "t3_observatory_mount": {
      const action = args["action"];
      if (action !== "park" && action !== "unpark" && action !== "stop" && action !== "slew") {
        throw new Error("`action` must be one of park, unpark, stop, slew.");
      }
      const targetInstance = await resolveMcpInstance(rig, args["instance"]);
      if (action !== "slew") {
        return { result: await rig.mountCommand({ action }, targetInstance) };
      }
      const target = decodeTarget(args["target"]);
      const center = args["center"] === true;
      return { result: await rig.mountCommand({ action: "slew", target, center }, targetInstance) };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

export async function handleMcpRequest(
  rig: RigService,
  payload: unknown,
): Promise<{ readonly status: number; readonly body?: unknown }> {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return {
      status: 400,
      body: {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32600, message: "Invalid JSON-RPC request" },
      },
    };
  }
  const msg = payload as Record<string, unknown>;
  const method = msg["method"];
  const hasId = Object.hasOwn(msg, "id") && msg["id"] !== undefined;
  const id = msg["id"] ?? null;
  if (typeof method !== "string") {
    return {
      status: 400,
      body: { jsonrpc: "2.0", id, error: { code: -32600, message: "Missing method" } },
    };
  }
  if (!hasId || method.startsWith("notifications/")) {
    return { status: 202 };
  }
  switch (method) {
    case "initialize":
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2025-03-26",
            capabilities: { tools: {} },
            serverInfo: { name: "t3-rig-server", version: "0.1.0" },
          },
        },
      };
    case "ping":
      return { status: 200, body: { jsonrpc: "2.0", id, result: {} } };
    case "tools/list":
      return {
        status: 200,
        body: { jsonrpc: "2.0", id, result: { tools: RIG_MCP_TOOLS } },
      };
    case "tools/call": {
      const params =
        typeof msg["params"] === "object" && msg["params"] !== null
          ? (msg["params"] as Record<string, unknown>)
          : {};
      const toolName = typeof params["name"] === "string" ? params["name"] : "";
      const toolArgs =
        typeof params["arguments"] === "object" && params["arguments"] !== null
          ? (params["arguments"] as Record<string, unknown>)
          : {};
      try {
        const result = await callRigTool(rig, toolName, toolArgs);
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: JSON.stringify(result) }],
            },
          },
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return {
          status: 200,
          body: {
            jsonrpc: "2.0",
            id,
            result: {
              isError: true,
              content: [{ type: "text", text: JSON.stringify({ error: message }) }],
            },
          },
        };
      }
    }
    default:
      return {
        status: 200,
        body: {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        },
      };
  }
}
