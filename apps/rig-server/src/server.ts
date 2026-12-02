// @effect-diagnostics nodeBuiltinImport:off -- Standalone HTTP and WebSocket rig server uses Node http.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import {
  encodeObservatoryCameraFrame,
  OBSERVATORY_CAMERA_STREAM_PATH,
  OBSERVATORY_CAMERA_TIMESCALE,
  ObservatoryCameraServerAction,
  ObservatoryCameraStreamReady,
  ObservatoryEquipmentCommand,
  ObservatorySequence,
  ObservatorySequenceCommand,
} from "@t3tools/contracts";
import { type MountAction, ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import { Target, TargetNotFoundError } from "@t3tools/observatory-core/target";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { WebSocketServer, type WebSocket } from "ws";

import { isValidBearerToken } from "./config.ts";
import { handleMcpRequest } from "./mcp.ts";
import type { RigService } from "./rigService.ts";

const MAX_BODY_BYTES = 2 * 1024 * 1024;
const MAX_SOCKET_BUFFER_BYTES = 8 * 1024 * 1024;

const encodeReady = Schema.encodeSync(Schema.fromJsonString(ObservatoryCameraStreamReady));
const decodeSequenceCommand = Schema.decodeUnknownSync(ObservatorySequenceCommand);
const decodeEquipmentCommand = Schema.decodeUnknownSync(ObservatoryEquipmentCommand);
const decodeCameraServerAction = Schema.decodeUnknownSync(
  Schema.Struct({ action: ObservatoryCameraServerAction }),
);
const decodeSequenceLoad = Schema.decodeUnknownSync(
  Schema.Struct({
    sequence: ObservatorySequence,
    save: Schema.optionalKey(Schema.Boolean),
  }),
);
const decodeMountPayload = Schema.decodeUnknownSync(
  Schema.Union([
    Schema.Struct({ action: Schema.Literals(["home", "park", "unpark", "stop"]) }),
    Schema.Struct({
      action: Schema.Literal("slew"),
      target: Target,
      center: Schema.optionalKey(Schema.Boolean),
    }),
  ]),
);
const isDriverError = Schema.is(ObservatoryDriverError);
const isTargetNotFound = Schema.is(TargetNotFoundError);

function sendJson(res: NodeHttp.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

async function readJsonBody(req: NodeHttp.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    total += buf.byteLength;
    if (total > MAX_BODY_BYTES) {
      throw Object.assign(new Error("Request body too large."), { statusCode: 413 });
    }
    chunks.push(buf);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  return JSON.parse(text);
}

export interface StartedRigServer {
  readonly port: number;
  readonly host: string;
  readonly url: string;
  readonly close: () => Promise<void>;
}

export async function startRigHttpServer(input: {
  readonly rig: RigService;
  readonly port?: number;
  readonly host?: string;
}): Promise<StartedRigServer> {
  const port = input.port ?? 3790;
  const host = input.host ?? "0.0.0.0";
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });

  const authorizeHeaderOrQuery = async (
    req: NodeHttp.IncomingMessage,
    url: URL,
  ): Promise<boolean> => {
    const config = await input.rig.getConfig();
    const header = req.headers.authorization;
    const queryToken =
      url.searchParams.get("token") ?? url.searchParams.get("wsTicket") ?? undefined;
    return isValidBearerToken(config.token, header) || isValidBearerToken(config.token, queryToken);
  };

  const server = NodeHttp.createServer(async (req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (method === "GET" && pathname === "/health") {
        const instances = await input.rig.listInstances().catch(() => []);
        sendJson(res, 200, { ok: true, version: "0.1.0", instances });
        return;
      }

      if (!(await authorizeHeaderOrQuery(req, url))) {
        sendJson(res, 401, { error: "unauthorized", detail: "Valid bearer token required." });
        return;
      }

      const instance = url.searchParams.get("instance") || undefined;

      if (method === "GET" && pathname === "/api/observatory/status") {
        sendJson(res, 200, await input.rig.status(instance));
        return;
      }
      if (method === "GET" && pathname === "/api/observatory/driver-status") {
        sendJson(res, 200, await input.rig.driverStatus(instance));
        return;
      }
      if (method === "GET" && pathname === "/api/observatory/guiding") {
        sendJson(res, 200, await input.rig.guiding(instance));
        return;
      }
      if (method === "GET" && pathname === "/api/observatory/profiles") {
        sendJson(res, 200, { profiles: await input.rig.profiles() });
        return;
      }
      if (method === "GET" && pathname === "/api/observatory/detect") {
        sendJson(res, 200, { paths: await input.rig.detect() });
        return;
      }
      if (method === "GET" && pathname === "/api/observatory/target") {
        const name = url.searchParams.get("name")?.trim() ?? "";
        if (!name) {
          sendJson(res, 400, { error: "invalid_request", detail: "Missing target name." });
          return;
        }
        sendJson(res, 200, await input.rig.target(name));
        return;
      }
      if (method === "GET" && pathname === "/api/observatory/image") {
        const rawIndex = url.searchParams.get("index") ?? "";
        if (!/^\d+$/.test(rawIndex)) {
          sendJson(res, 400, { error: "invalid_request", detail: "Invalid image index." });
          return;
        }
        const retry = url.searchParams.get("retry") === "1";
        sendJson(
          res,
          200,
          await input.rig.image(Number(rawIndex), {
            retry,
            ...(instance === undefined ? {} : { instanceId: instance }),
          }),
        );
        return;
      }
      if (method === "GET" && pathname === "/api/observatory/sequence-state") {
        sendJson(res, 200, { sequence: await input.rig.readSequence(instance) });
        return;
      }
      if (method === "POST" && pathname === "/api/observatory/sequence") {
        const body = decodeSequenceCommand(await readJsonBody(req));
        sendJson(res, 200, await input.rig.sequenceCommand(body, instance));
        return;
      }
      if (method === "POST" && pathname === "/api/observatory/sequence-load") {
        const body = decodeSequenceLoad(await readJsonBody(req));
        const loaded = await input.rig.loadSequenceObject(body.sequence, {
          ...(instance === undefined ? {} : { instanceId: instance }),
          save: body.save ?? true,
        });
        sendJson(res, 200, { loaded: loaded.name });
        return;
      }
      if (method === "POST" && pathname === "/api/observatory/mount") {
        const raw = decodeMountPayload(await readJsonBody(req));
        const action: MountAction =
          raw.action === "slew"
            ? { action: "slew", target: raw.target, center: raw.center ?? false }
            : { action: raw.action };
        sendJson(res, 200, { result: await input.rig.mountCommand(action, instance) });
        return;
      }
      if (method === "POST" && pathname === "/api/observatory/equipment") {
        const body = decodeEquipmentCommand(await readJsonBody(req));
        sendJson(res, 200, await input.rig.equipmentCommand(body, instance));
        return;
      }
      if (method === "POST" && pathname === "/api/observatory/camera-server") {
        const body = decodeCameraServerAction(await readJsonBody(req));
        sendJson(res, 200, await input.rig.cameraServer(body.action));
        return;
      }
      if (method === "GET" && pathname === "/api/observatory/config") {
        const config = await input.rig.getConfig();
        sendJson(res, 200, { observatory: config.observatory });
        return;
      }
      if ((method === "PATCH" || method === "PUT") && pathname === "/api/observatory/config") {
        const body = await readJsonBody(req);
        const patch =
          typeof body === "object" && body !== null && "observatory" in body
            ? (body as { observatory: unknown }).observatory
            : body;
        const observatory = await input.rig.patchObservatory(patch);
        sendJson(res, 200, { observatory });
        return;
      }
      if (method === "POST" && pathname === "/mcp") {
        const body = await readJsonBody(req);
        const mcpResponse = await handleMcpRequest(input.rig, body);
        if (mcpResponse.status === 202) {
          res.writeHead(202);
          res.end();
          return;
        }
        sendJson(res, mcpResponse.status, mcpResponse.body);
        return;
      }

      sendJson(res, 404, { error: "not_found", detail: `${method} ${pathname} not found.` });
    } catch (error) {
      if (res.headersSent) return;
      if (isDriverError(error)) {
        const status = error.reason === "notConfigured" || error.reason === "refused" ? 400 : 503;
        sendJson(res, status, { error: error.reason, detail: error.detail });
        return;
      }
      if (isTargetNotFound(error)) {
        sendJson(res, 404, { error: "target_not_found", detail: error.message });
        return;
      }
      const statusCode =
        typeof (error as { statusCode?: unknown } | null)?.statusCode === "number"
          ? (error as { statusCode: number }).statusCode
          : 400;
      sendJson(res, statusCode, {
        error: "invalid_request",
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  });

  server.on("upgrade", (req, socket, head) => {
    void (async () => {
      const url = new URL(req.url ?? "/", `http://${req.headers.host || "localhost"}`);
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      if (pathname !== OBSERVATORY_CAMERA_STREAM_PATH) {
        socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      if (!(await authorizeHeaderOrQuery(req, url))) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws: WebSocket) => {
        const controller = new AbortController();
        ws.on("close", () => controller.abort());
        ws.on("error", () => controller.abort());

        const sendAsync = (data: string | Uint8Array): Promise<void> =>
          new Promise((resolve, reject) => {
            if (ws.readyState !== ws.OPEN) {
              reject(new Error("WebSocket closed"));
              return;
            }
            ws.send(data, (err) => (err ? reject(err) : resolve()));
          });

        const streamEffect = Effect.scoped(
          Effect.gen(function* () {
            const feed = yield* input.rig.watchCamera;
            const ready: ObservatoryCameraStreamReady = {
              type: "ready",
              version: 1,
              ...(feed.codec === undefined ? {} : { codec: feed.codec }),
              timescale: OBSERVATORY_CAMERA_TIMESCALE,
            };
            yield* Effect.tryPromise(() => sendAsync(encodeReady(ready)));
            yield* feed.units.pipe(
              Stream.map(encodeObservatoryCameraFrame),
              Stream.runForEach((frame) =>
                ws.bufferedAmount + frame.byteLength + 14 <= MAX_SOCKET_BUFFER_BYTES
                  ? Effect.tryPromise(() => sendAsync(frame))
                  : Effect.sync(() => ws.close(1009, "camera viewer too slow")).pipe(
                      Effect.andThen(Effect.interrupt),
                    ),
              ),
            );
          }),
        ).pipe(
          Effect.catchTags({
            ObservatoryDriverError: () =>
              Effect.sync(() => ws.close(4404, "observatory not set up")),
            PierCameraError: () => Effect.sync(() => ws.close(4503, "camera unavailable")),
          }),
          Effect.catchCause(() =>
            Effect.sync(() => {
              if (ws.readyState === ws.OPEN) ws.close(1011, "camera stream failed");
            }),
          ),
        );

        const fiber = Effect.runFork(streamEffect);
        controller.signal.addEventListener("abort", () => {
          fiber.interruptUnsafe();
        });
      });
    })();
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const addr = server.address() as NodeNet.AddressInfo;
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  return {
    port: addr.port,
    host,
    url: `http://${displayHost}:${addr.port}`,
    close: async () => {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // Ignore client close errors.
        }
      }
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
