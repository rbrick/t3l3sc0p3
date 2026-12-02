// @effect-diagnostics nodeBuiltinImport:off -- Rig server spawns NINA/astrocam-rtsp and reads NINA profiles locally.
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as NodeSocket from "@effect/platform-node/NodeSocket";
import {
  ObservatoryCameraDevice,
  ObservatoryEquipmentCommand,
  resolveNinaInstances,
  type ObservatoryCameraServerAction,
  type ObservatoryCameraServerStatus,
  type ObservatoryGuiding,
  type ObservatoryImageResult,
  type ObservatoryInstanceSummary,
  type ObservatoryNinaInstance,
  type ObservatorySequence,
  type ObservatorySequenceCommand,
  type ObservatorySettings,
  type ObservatoryStatus,
} from "@t3tools/contracts";
import type { AccessUnit } from "@t3tools/observatory-camera/h264";
import * as RtspSession from "@t3tools/observatory-camera/RtspSession";
import { PierCameraError } from "@t3tools/observatory-camera/RtspSession";
import {
  type MountAction,
  type ObservatoryDriver,
  ObservatoryDriverError,
  type SequenceActivity,
} from "@t3tools/observatory-core/driver";
import { resolveTarget, type Target } from "@t3tools/observatory-core/target";
import * as NinaDriver from "@t3tools/observatory-nina/NinaDriver";
import {
  makeObservatoryImageQueueInScope,
  type ObservatoryImageQueue,
} from "@t3tools/observatory-nina/ObservatoryImageQueue";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as RcMap from "effect/RcMap";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { FetchHttpClient } from "effect/http";

import {
  loadRigConfig,
  type RigServerConfig,
  saveRigConfig,
  updateRigObservatorySettings,
} from "./config.ts";

const execFileAsync = NodeUtil.promisify(NodeChildProcess.execFile);

const ASTROCAM_VERSION = "0.2.5";
const ASTROCAM_DOWNLOAD_URL = `https://github.com/rbrick/astrocam-rtsp/releases/download/v${ASTROCAM_VERSION}/astrocam-rtsp-windows-x64.exe`;
const STARTUP_TIMEOUT = "3 minutes";
const RUNNING_TIMEOUT = "45 seconds";
const STARTUP_POLL = "2 seconds";
const CONNECT_TIMEOUT = "5 seconds";
const PROBE_TIMEOUT = "10 seconds";
const CODEC_TIMEOUT = "15 seconds";
const IDLE_TIME_TO_LIVE = "10 seconds";
const SUBSCRIBER_BUFFER = 256;
const MAX_CACHED_UNITS = 600;

const isObservatoryDriverError = Schema.is(ObservatoryDriverError);
const decodeCameraDevices = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Array(ObservatoryCameraDevice)),
);

interface LoadedSequenceRecord {
  readonly name: string;
  readonly targetName: string;
}

interface InstanceRuntime {
  readonly loadedSequence: Ref.Ref<LoadedSequenceRecord | undefined>;
  readonly starting: Semaphore.Semaphore;
  readonly images: ObservatoryImageQueue;
}

interface IndexedUnit {
  readonly index: number;
  readonly unit: AccessUnit;
}

interface CameraFeed {
  readonly codec: () => string | undefined;
  readonly codecKnown: Effect.Effect<string>;
  readonly pubsub: PubSub.PubSub<IndexedUnit>;
  readonly group: () => ReadonlyArray<IndexedUnit>;
}

/** The profile's own `<Name>`: directly under the root element, not nested equipment names. */
export const parseNinaProfileName = (xml: string): string | undefined => {
  let depth = 0;
  for (const tag of xml.matchAll(/<(\/?)([\w:.]+)[^>]*?(\/?)>/g)) {
    const [whole, closing, name, selfClosing] = tag;
    if (whole.startsWith("<?") || whole.startsWith("<!")) continue;
    if (closing === "/") {
      depth--;
      continue;
    }
    if (depth === 1 && name === "Name" && selfClosing !== "/") {
      const start = (tag.index ?? 0) + whole.length;
      const end = xml.indexOf("</", start);
      return end === -1 ? undefined : xml.slice(start, end).trim() || undefined;
    }
    if (selfClosing !== "/") depth++;
  }
  return undefined;
};

export function resolveLoadedSequenceName(
  sequence: SequenceActivity | undefined,
  lastLoaded: LoadedSequenceRecord | undefined,
): string | undefined {
  const targets = sequence?.loadedTargets ?? [];
  if (targets.length === 0) return undefined;
  if (lastLoaded !== undefined && targets.includes(lastLoaded.targetName)) {
    return lastLoaded.name;
  }
  return targets.join(", ");
}

async function fileExists(filePath: string): Promise<boolean> {
  try {
    await NodeFSP.access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function detectNinaExecutables(
  env: NodeJS.ProcessEnv = process.env,
): Promise<string[]> {
  const roots = [
    ...new Set(
      [
        env["ProgramW6432"],
        env["ProgramFiles"],
        env["ProgramFiles(x86)"],
        env["LOCALAPPDATA"] ? NodePath.join(env["LOCALAPPDATA"], "Programs") : undefined,
      ].filter((root): root is string => typeof root === "string" && root !== ""),
    ),
  ];
  const found: string[] = [];
  for (const root of roots) {
    let entries: string[];
    try {
      entries = await NodeFSP.readdir(root);
    } catch {
      continue;
    }
    for (const entry of entries.filter((name) => name.toUpperCase().startsWith("N.I.N.A"))) {
      const candidate = NodePath.join(root, entry, "NINA.exe");
      if (await fileExists(candidate)) found.push(candidate);
    }
  }
  return found;
}

export async function listNinaProfiles(
  env: NodeJS.ProcessEnv = process.env,
): Promise<Array<{ id: string; name: string }>> {
  const local = env["LOCALAPPDATA"];
  if (!local) return [];
  const directory = NodePath.join(local, "NINA", "Profiles");
  let files: string[];
  try {
    files = await NodeFSP.readdir(directory);
  } catch {
    return [];
  }
  const found: Array<{ id: string; name: string }> = [];
  for (const file of files.filter((name) => name.toLowerCase().endsWith(".profile"))) {
    try {
      const xml = await NodeFSP.readFile(NodePath.join(directory, file), "utf8");
      const id = file.slice(0, -".profile".length);
      found.push({ id, name: parseNinaProfileName(xml) ?? id });
    } catch {
      // Skip unreadable profile files.
    }
  }
  return found.sort((left, right) => left.name.localeCompare(right.name));
}

function dialRtsp(url: string) {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  if (parsed === undefined || parsed.protocol !== "rtsp:") {
    return Effect.fail(
      new PierCameraError({
        reason: "unsupported",
        detail:
          parsed?.protocol === "rtsps:"
            ? "Encrypted RTSP (rtsps://) is not supported yet."
            : "Pier camera address is not an rtsp:// URL.",
      }),
    );
  }
  return NodeSocket.makeNet({
    host: parsed.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: parsed.port === "" ? 554 : Number(parsed.port),
    openTimeout: CONNECT_TIMEOUT,
  }).pipe(
    Effect.mapError(
      () => new PierCameraError({ reason: "unreachable", detail: "Pier camera is unreachable." }),
    ),
  );
}

export interface RigService {
  readonly baseDir: string;
  readonly getConfig: () => Promise<RigServerConfig>;
  readonly patchObservatory: (patch: unknown) => Promise<ObservatorySettings>;
  readonly listInstances: () => Promise<ObservatoryInstanceSummary[]>;
  readonly driverStatus: (instanceId?: string) => Promise<
    import("@t3tools/observatory-core/driver").ObservatoryStatus & {
      readonly instanceId: string;
      readonly instanceName: string;
      readonly instances: ObservatoryInstanceSummary[];
      readonly pierCamera: ObservatoryStatus["pierCamera"];
      readonly savedSequences: string[];
      readonly loadedSequence?: string;
    }
  >;
  readonly status: (instanceId?: string) => Promise<ObservatoryStatus>;
  readonly guiding: (instanceId?: string) => Promise<{ guiding?: ObservatoryGuiding }>;
  readonly image: (
    index: number,
    options?: { readonly instanceId?: string; readonly retry?: boolean },
  ) => Promise<ObservatoryImageResult>;
  readonly profiles: () => Promise<Array<{ id: string; name: string }>>;
  readonly detect: () => Promise<string[]>;
  readonly target: (name: string) => Promise<Target>;
  readonly readSequence: (instanceId?: string) => Promise<unknown>;
  readonly sequenceCommand: (
    command: ObservatorySequenceCommand,
    instanceId?: string,
  ) => Promise<{ readonly ok: true } | { readonly ok: false; readonly detail: string }>;
  readonly loadSequenceObject: (
    sequence: ObservatorySequence,
    options?: { readonly instanceId?: string | undefined; readonly save?: boolean | undefined },
  ) => Promise<ObservatorySequence>;
  readonly runSequenceDirect: (action: "start" | "stop", instanceId?: string) => Promise<void>;
  readonly mountCommand: (action: MountAction, instanceId?: string) => Promise<string>;
  readonly equipmentCommand: (
    command: Schema.Schema.Type<typeof ObservatoryEquipmentCommand>,
    instanceId?: string,
  ) => Promise<
    | { readonly ok: true; readonly message?: string }
    | { readonly ok: false; readonly detail: string }
  >;
  readonly cameraServer: (
    action: ObservatoryCameraServerAction,
  ) => Promise<ObservatoryCameraServerStatus>;
  readonly watchCamera: Effect.Effect<
    { readonly codec: string | undefined; readonly units: Stream.Stream<AccessUnit> },
    PierCameraError | ObservatoryDriverError,
    Scope.Scope
  >;
  readonly dispose: () => Promise<void>;
}

export async function createRigService(options?: {
  readonly baseDir?: string;
}): Promise<RigService> {
  const baseDir =
    options?.baseDir ??
    NodePath.join(process.env["USERPROFILE"] || process.cwd(), ".t3-rig-server");
  const serviceScope = await Effect.runPromise(Scope.make());
  const runtimes = new Map<string, InstanceRuntime>();
  const runtimeLock = await Effect.runPromise(Semaphore.make(1));

  let managedCamera: { readonly child: NodeChildProcess.ChildProcess; output: string } | undefined;
  let lastCameraError: string | undefined;
  let cameraLockPromise = Promise.resolve();

  const runEffect = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> =>
    Effect.runPromise(effect);

  const loadSettings = async (): Promise<ObservatorySettings> =>
    (await loadRigConfig(baseDir)).observatory;

  const resolveInstance = (
    settings: ObservatorySettings,
    instanceId?: string,
  ): ObservatoryNinaInstance => {
    if (settings.provider === "none") {
      throw new ObservatoryDriverError({
        operation: "connect",
        reason: "notConfigured",
        detail: "No telescope control software is configured on this rig.",
      });
    }
    const instances = resolveNinaInstances(settings);
    const trimmed = instanceId?.trim();
    const resolved =
      trimmed === undefined || trimmed === ""
        ? instances[0]
        : instances.find((candidate) => candidate.id === trimmed);
    if (resolved === undefined) {
      throw new ObservatoryDriverError({
        operation: "connect",
        reason: "refused",
        detail:
          instances.length === 0
            ? "No NINA instances are configured."
            : `Unknown NINA instance "${trimmed}". Available: ${instances.map((i) => `${i.id} (${i.name})`).join(", ")}.`,
      });
    }
    return resolved;
  };

  const makeDriverForPort = (port: number) =>
    NinaDriver.make(`http://127.0.0.1:${port}`).pipe(Effect.provide(FetchHttpClient.layer));

  const connectInstanceEffect = Effect.fn("RigService.connectInstance")(function* (
    instance: ObservatoryNinaInstance,
  ) {
    const driver = yield* makeDriverForPort(instance.port);
    yield* driver.ping;
    return driver;
  });

  const getOrCreateRuntime = (id: string): Promise<InstanceRuntime> =>
    runEffect(
      runtimeLock.withPermits(1)(
        Effect.gen(function* () {
          const existing = runtimes.get(id);
          if (existing !== undefined) return existing;
          const created: InstanceRuntime = {
            loadedSequence: yield* Ref.make<LoadedSequenceRecord | undefined>(undefined),
            starting: yield* Semaphore.make(1),
            images: yield* makeObservatoryImageQueueInScope(serviceScope, (index) =>
              Effect.promise(() => loadSettings()).pipe(
                Effect.flatMap((settings) =>
                  Effect.try({
                    try: () => resolveInstance(settings, id),
                    catch: (error) =>
                      isObservatoryDriverError(error)
                        ? error
                        : new ObservatoryDriverError({
                            operation: "read image",
                            reason: "notConfigured",
                            detail: String(error),
                          }),
                  }),
                ),
                Effect.flatMap((instance) => connectInstanceEffect(instance)),
                Effect.flatMap((driver) => driver.image(index)),
              ),
            ),
          };
          runtimes.set(id, created);
          return created;
        }),
      ),
    );

  const launchNinaProcess = async (
    executablePath: string,
    profileId: string | undefined,
  ): Promise<void> => {
    if (!executablePath) {
      throw new ObservatoryDriverError({
        operation: "start NINA",
        reason: "unreachable",
        detail:
          "NINA is not running. Start it, or set its executable location in rig configuration.",
      });
    }
    if (!(await fileExists(executablePath))) {
      throw new ObservatoryDriverError({
        operation: "start NINA",
        reason: "notConfigured",
        detail: `NINA was not found at ${executablePath}.`,
      });
    }
    const args = profileId ? ["--profileid", profileId] : [];
    await new Promise<void>((resolve, reject) => {
      try {
        const child = NodeChildProcess.spawn(executablePath, args, {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
          shell: false,
        });
        child.once("error", reject);
        child.unref();
        resolve();
      } catch (error) {
        reject(error);
      }
    }).catch((cause: unknown) => {
      throw new ObservatoryDriverError({
        operation: "start NINA",
        reason: "unreachable",
        detail: `NINA could not be started: ${cause instanceof Error ? cause.message : String(cause)}`,
      });
    });
  };

  const ensureConnectedDriver = async (options?: {
    readonly instanceId?: string | undefined;
    readonly requestedStart?: boolean | undefined;
    readonly profileId?: string | undefined;
  }): Promise<{
    readonly settings: ObservatorySettings;
    readonly instance: ObservatoryNinaInstance;
    readonly runtime: InstanceRuntime;
    readonly driver: ObservatoryDriver["Service"];
  }> => {
    const settings = await loadSettings();
    const instance = resolveInstance(settings, options?.instanceId);
    const runtime = await getOrCreateRuntime(instance.id);
    const probe = await runEffect(Effect.result(connectInstanceEffect(instance)));
    if (probe._tag === "Success") {
      return { settings, instance, runtime, driver: probe.success };
    }
    if (probe.failure.reason !== "unreachable") {
      throw probe.failure;
    }

    const driver = await runEffect(
      runtime.starting.withPermits(1)(
        Effect.gen(function* () {
          const recheck = yield* Effect.option(connectInstanceEffect(instance));
          if (Option.isSome(recheck)) return recheck.value;
          const autoStart = instance.autoStart || settings.nina.autoStart;
          if (!options?.requestedStart && !autoStart) {
            return yield* new ObservatoryDriverError({
              operation: "start NINA",
              reason: "unreachable",
              detail: "NINA is not running. Start it, or enable auto-start on the rig.",
            });
          }
          const profile = options?.profileId?.trim() || instance.profileId.trim() || undefined;
          yield* Effect.tryPromise({
            try: () => launchNinaProcess(settings.nina.executablePath, profile),
            catch: (error) =>
              isObservatoryDriverError(error)
                ? error
                : new ObservatoryDriverError({
                    operation: "start NINA",
                    reason: "unreachable",
                    detail: String(error),
                  }),
          });
          return yield* connectInstanceEffect(instance).pipe(
            Effect.retry(Schedule.spaced(STARTUP_POLL)),
            Effect.timeoutOrElse({
              duration: options?.requestedStart || profile ? STARTUP_TIMEOUT : RUNNING_TIMEOUT,
              orElse: () =>
                Effect.fail(
                  new ObservatoryDriverError({
                    operation: "start",
                    reason: "unreachable",
                    detail: `NINA is running, but its Advanced API is not answering on port ${instance.port}.`,
                  }),
                ),
            }),
          );
        }),
      ),
    );
    return { settings, instance, runtime, driver };
  };

  const astrocamDir = NodePath.join(baseDir, "tools", "astrocam-rtsp", ASTROCAM_VERSION);
  const astrocamDefaultExe = NodePath.join(astrocamDir, "astrocam-rtsp.exe");

  const resolveAstrocamSdk = async (configured = ""): Promise<string | undefined> => {
    if (configured !== "") return configured;
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone rig server inspects the local host OS directly.
    if (process.platform !== "win32") return undefined;
    for (const dir of [
      astrocamDir,
      ...(process.env["PATH"] ?? process.env["Path"] ?? "").split(";").slice(0, 64),
    ]) {
      if (!dir) continue;
      const candidate = NodePath.join(dir.replace(/^"|"$/g, ""), "ASICamera2.dll");
      if (await fileExists(candidate)) return candidate;
    }
    const roots = [
      process.env["ProgramW6432"],
      process.env["ProgramFiles"],
      process.env["LOCALAPPDATA"]
        ? NodePath.join(process.env["LOCALAPPDATA"], "Programs")
        : undefined,
    ].filter((root): root is string => Boolean(root));
    const pending: Array<{ dir: string; depth: number }> = [];
    for (const root of roots) {
      try {
        for (const name of await NodeFSP.readdir(root)) {
          if (/^(N\.I\.N\.A|NINA|ZWO|ASIStudio)/i.test(name)) {
            pending.push({ dir: NodePath.join(root, name), depth: 0 });
          }
        }
      } catch {
        continue;
      }
    }
    let inspected = 0;
    while (pending.length > 0 && inspected < 5000) {
      const current = pending.shift()!;
      let names: string[];
      try {
        names = await NodeFSP.readdir(current.dir);
      } catch {
        continue;
      }
      for (const name of names) {
        if (++inspected > 5000) break;
        if (/^(x86|win32|32bit)$/i.test(name)) continue;
        const candidate = NodePath.join(current.dir, name);
        if (name.toLowerCase() === "asicamera2.dll") return candidate;
        if (current.depth < 5) {
          try {
            const stat = await NodeFSP.stat(candidate);
            if (stat.isDirectory()) pending.push({ dir: candidate, depth: current.depth + 1 });
          } catch {
            // Skip inaccessible entries.
          }
        }
      }
    }
    return undefined;
  };

  const downloadAstrocam = async (): Promise<string> => {
    if (await fileExists(astrocamDefaultExe)) return astrocamDefaultExe;
    // oxlint-disable-next-line t3code/no-global-process-runtime -- Standalone rig server inspects the local host OS directly.
    if (process.platform !== "win32" || process.arch !== "x64") {
      throw new ObservatoryDriverError({
        operation: "camera server",
        reason: "unreachable",
        detail: "Automatic camera server installation currently supports Windows x64.",
      });
    }
    await NodeFSP.mkdir(astrocamDir, { recursive: true });
    const tempPath = NodePath.join(astrocamDir, `astrocam-rtsp.${process.pid}.tmp`);
    try {
      const response = await fetch(ASTROCAM_DOWNLOAD_URL);
      if (!response.ok) {
        throw new ObservatoryDriverError({
          operation: "camera server",
          reason: "unreachable",
          detail: `Camera server download failed (HTTP ${response.status}).`,
        });
      }
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength > 32 * 1024 * 1024) {
        throw new ObservatoryDriverError({
          operation: "camera server",
          reason: "unreachable",
          detail: "Camera server download exceeded 32 MB.",
        });
      }
      await NodeFSP.writeFile(tempPath, bytes);
      const { stdout } = await execFileAsync(tempPath, ["--version"], {
        timeout: 10_000,
        windowsHide: true,
      });
      if (!stdout.includes(`astrocam-rtsp ${ASTROCAM_VERSION}`)) {
        throw new ObservatoryDriverError({
          operation: "camera server",
          reason: "unreachable",
          detail: "The downloaded camera server did not pass its version check.",
        });
      }
      await NodeFSP.rename(tempPath, astrocamDefaultExe);
      return astrocamDefaultExe;
    } catch (error) {
      await NodeFSP.rm(tempPath, { force: true }).catch(() => undefined);
      if (isObservatoryDriverError(error)) throw error;
      throw new ObservatoryDriverError({
        operation: "camera server",
        reason: "unreachable",
        detail: `Could not download the camera server: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  };

  const isManagedCameraRunning = (): boolean =>
    managedCamera !== undefined &&
    managedCamera.child.exitCode === null &&
    !managedCamera.child.killed;

  const cameraServerLocked = async (
    action: ObservatoryCameraServerAction,
  ): Promise<ObservatoryCameraServerStatus> => {
    const running = isManagedCameraRunning();
    const installed = await fileExists(astrocamDefaultExe);
    const settings = await loadSettings();
    if (action === "devices") {
      const command = await downloadAstrocam();
      const sdk = await resolveAstrocamSdk(settings.cameraServer.sdkPath);
      const { stdout } = await execFileAsync(
        command,
        ["--list-cameras", ...(sdk === undefined ? [] : ["--sdk", sdk])],
        { timeout: 15_000, windowsHide: true },
      ).catch((error: unknown) => {
        throw new ObservatoryDriverError({
          operation: "camera server",
          reason: "unreachable",
          detail: `Could not list camera devices: ${error instanceof Error ? error.message : String(error)}`,
        });
      });
      const devices = await runEffect(decodeCameraDevices(stdout)).catch(() => []);
      return { running, installed: true, devices };
    }
    if (action === "download") {
      await downloadAstrocam();
      return { running, installed: true };
    }
    if (action === "status") {
      const detail = managedCamera?.output.trim() || lastCameraError;
      return {
        running,
        installed,
        ...(!running && detail ? { detail } : {}),
      };
    }
    if (action === "stop" || !running) {
      if (managedCamera !== undefined) {
        try {
          managedCamera.child.kill();
        } catch {
          // Process may have exited.
        }
        managedCamera = undefined;
      }
    }
    if (action === "stop") return { running: false };
    if (running) return { running: true };

    if (settings.cameraServer.camera === "usb" && !settings.cameraServer.deviceId) {
      return { running: false, detail: "Select a USB video device first." };
    }
    const executable =
      settings.cameraServer.executablePath === "astrocam-rtsp"
        ? settings.cameraServer.camera === "usb" ||
          settings.cameraServer.deviceId.startsWith("zwo:")
          ? await downloadAstrocam()
          : installed
            ? astrocamDefaultExe
            : "astrocam-rtsp"
        : settings.cameraServer.executablePath;
    if (executable === "") {
      return { running: false, detail: "Set the path to astrocam-rtsp first." };
    }
    const address = settings.pierCameraRtspUrl || "rtsp://127.0.0.1:8554/piercam";
    if (!URL.canParse(address)) {
      return { running: false, detail: "The pier camera address is invalid." };
    }
    const url = new URL(address);
    if (
      url.protocol !== "rtsp:" ||
      url.hostname !== "127.0.0.1" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return {
        running: false,
        detail:
          "The local camera server needs an rtsp://127.0.0.1 address without credentials or query parameters.",
      };
    }

    const args = [
      "--bind",
      `127.0.0.1:${url.port || "554"}`,
      "--path",
      url.pathname.slice(1),
      "--camera",
      settings.cameraServer.camera,
    ];
    if (!settings.cameraServer.autoWhiteBalance) args.push("--auto-white-balance", "false");
    if (settings.cameraServer.camera === "zwo") {
      const sdk = await resolveAstrocamSdk(settings.cameraServer.sdkPath);
      if (sdk !== undefined) args.push("--sdk", sdk);
    }
    if (settings.cameraServer.camera !== "test-pattern" && settings.cameraServer.deviceId) {
      args.push("--device", settings.cameraServer.deviceId);
    }

    const child = NodeChildProcess.spawn(executable, args, {
      shell: false,
      detached: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const entry = { child, output: "" };
    managedCamera = entry;
    const appendOutput = (chunk: Buffer) => {
      entry.output = (entry.output + chunk.toString("utf8")).slice(-4096);
    };
    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);

    const exited = new Promise<never>((_, reject) => {
      child.once("exit", () => reject(new Error("The local RTSP server exited.")));
      child.once("error", reject);
    });
    try {
      const deadline = Date.now() + 15_000;
      let ready = false;
      while (Date.now() < deadline) {
        const probed = await Promise.race([
          runEffect(
            dialRtsp(address).pipe(
              Effect.flatMap((socket) => RtspSession.probe(address, socket)),
              Effect.scoped,
              Effect.option,
            ),
          ),
          exited,
        ]);
        if (Option.isSome(probed)) {
          ready = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      if (!ready) {
        throw new Error("The local RTSP server did not become ready.");
      }
      return { running: true };
    } catch (error) {
      try {
        child.kill();
      } catch {
        // Ignore kill error.
      }
      managedCamera = undefined;
      const detail =
        entry.output.trim() ||
        (error instanceof Error ? error.message : "Could not start astrocam-rtsp.");
      lastCameraError = detail;
      return { running: false, detail };
    }
  };

  const cameraServer = (
    action: ObservatoryCameraServerAction,
  ): Promise<ObservatoryCameraServerStatus> => {
    const next = cameraLockPromise.then(async () => {
      try {
        const result = await cameraServerLocked(action);
        if (action !== "status") lastCameraError = result.detail;
        return result;
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        lastCameraError = detail;
        return { running: false, detail };
      }
    });
    cameraLockPromise = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const feeds = await runEffect(
    RcMap.make({
      idleTimeToLive: IDLE_TIME_TO_LIVE,
      lookup: Effect.fnUntraced(function* (
        url: string,
      ): Effect.fn.Return<CameraFeed, PierCameraError, Scope.Scope> {
        const session = yield* RtspSession.play(url, yield* dialRtsp(url));
        const pubsub = yield* PubSub.sliding<IndexedUnit>(SUBSCRIBER_BUFFER);
        yield* Effect.addFinalizer(() => PubSub.shutdown(pubsub));
        const codecKnown = yield* Deferred.make<string>();
        let index = 0;
        let group: Array<IndexedUnit> = [];
        yield* session.next.pipe(
          Effect.flatMap((units) =>
            Effect.forEach(
              units,
              (unit) => {
                const indexed = { index: ++index, unit };
                if (unit.keyframe) group = [indexed];
                else if (group.length > 0 && group.length < MAX_CACHED_UNITS) group.push(indexed);
                else group = [];
                const codec = session.description().codec;
                return PubSub.publish(pubsub, indexed).pipe(
                  Effect.andThen(
                    codec === undefined ? Effect.void : Deferred.succeed(codecKnown, codec),
                  ),
                );
              },
              { discard: true },
            ),
          ),
          Effect.forever,
          Effect.ensuring(Effect.andThen(RcMap.invalidate(feeds, url), PubSub.shutdown(pubsub))),
          Effect.ignore,
          Effect.forkScoped,
        );
        return {
          codec: () => session.description().codec,
          codecKnown: Deferred.await(codecKnown),
          pubsub,
          group: () => group,
        };
      }),
    }).pipe(Effect.provideService(Scope.Scope, serviceScope)),
  );

  const effectiveCameraUrl = (settings: ObservatorySettings): string =>
    settings.pierCameraRtspUrl || (isManagedCameraRunning() ? "rtsp://127.0.0.1:8554/piercam" : "");

  const hasManagedCameraConfig = (settings: ObservatorySettings): boolean =>
    settings.pierCameraRtspUrl === "" &&
    (settings.cameraServer.deviceId !== "" || settings.cameraServer.camera === "test-pattern");

  const pierCameraStatus = async (
    settings: ObservatorySettings,
  ): Promise<ObservatoryStatus["pierCamera"]> => {
    const url = effectiveCameraUrl(settings);
    if (url === "") {
      if (!hasManagedCameraConfig(settings)) return { state: "notConfigured" };
      return {
        state: "offline",
        detail: lastCameraError ?? "The pier camera server is not running.",
      };
    }
    return runEffect(
      dialRtsp(url).pipe(
        Effect.flatMap((socket) => RtspSession.probe(url, socket)),
        Effect.scoped,
        Effect.timeoutOrElse({
          duration: PROBE_TIMEOUT,
          orElse: () =>
            Effect.fail(
              new PierCameraError({ reason: "timeout", detail: "Pier camera did not answer." }),
            ),
        }),
        Effect.map(({ codec }): ObservatoryStatus["pierCamera"] => ({
          state: "online",
          ...(codec === undefined ? {} : { codec }),
        })),
        Effect.catchTags({
          PierCameraError: (error) =>
            Effect.succeed<ObservatoryStatus["pierCamera"]>({
              state: "offline",
              detail: error.detail,
            }),
        }),
      ),
    );
  };

  const watchCamera: RigService["watchCamera"] = Effect.gen(function* () {
    const settings = yield* Effect.tryPromise({
      try: () => loadSettings(),
      catch: () =>
        new PierCameraError({ reason: "unreachable", detail: "Could not read rig settings." }),
    });
    if (!isManagedCameraRunning() && hasManagedCameraConfig(settings)) {
      yield* Effect.promise(() => cameraServer("start"));
    }
    const url = effectiveCameraUrl(settings);
    if (url === "") {
      return yield* new PierCameraError({
        reason: "unsupported",
        detail: "This rig has no pier camera configured.",
      });
    }
    const feed = yield* RcMap.get(feeds, url);
    const subscription = yield* PubSub.subscribe(feed.pubsub);
    const codec =
      feed.codec() ??
      (yield* feed.codecKnown.pipe(
        Effect.timeoutOption(CODEC_TIMEOUT),
        Effect.map(Option.getOrUndefined),
      ));
    const replay = feed.group();
    const last = replay.at(-1)?.index ?? 0;
    return {
      codec,
      units: Stream.concat(
        Stream.fromIterable(replay),
        Stream.fromSubscription(subscription).pipe(Stream.filter((item) => item.index > last)),
      ).pipe(Stream.map((item) => item.unit)),
    };
  });

  return {
    baseDir,
    getConfig: () => loadRigConfig(baseDir),
    patchObservatory: async (patch) =>
      (await updateRigObservatorySettings(baseDir, patch)).observatory,
    listInstances: async () => {
      const settings = await loadSettings();
      return resolveNinaInstances(settings).map((instance) => ({
        id: instance.id,
        name: instance.name,
        port: instance.port,
        kind: "nina" as const,
      }));
    },
    driverStatus: async (instanceId) => {
      const { settings, instance, runtime, driver } = await ensureConnectedDriver({ instanceId });
      const instances = resolveNinaInstances(settings).map((item) => ({
        id: item.id,
        name: item.name,
        port: item.port,
        kind: "nina" as const,
      }));
      const [status, lastLoaded, camera] = await Promise.all([
        runEffect(driver.status),
        runEffect(Ref.get(runtime.loadedSequence)),
        pierCameraStatus(settings),
      ]);
      const loadedSequence = resolveLoadedSequenceName(status.sequence, lastLoaded);
      const savedSequences = settings.sequences
        .filter((seq) => seq.instanceId === undefined || seq.instanceId === instance.id)
        .map((seq) => seq.name);
      return {
        ...status,
        instanceId: instance.id,
        instanceName: instance.name,
        instances,
        pierCamera: camera,
        savedSequences,
        ...(loadedSequence === undefined ? {} : { loadedSequence }),
      };
    },
    status: async (instanceId) => {
      const settings = await loadSettings();
      const camera = await pierCameraStatus(settings);
      if (settings.provider === "none") {
        return { control: { state: "notConfigured" }, devices: [], pierCamera: camera };
      }
      const instances = resolveNinaInstances(settings).map((instance) => ({
        id: instance.id,
        name: instance.name,
        port: instance.port,
        kind: "nina" as const,
      }));
      let resolved: ObservatoryNinaInstance;
      try {
        resolved = resolveInstance(settings, instanceId);
      } catch (error) {
        return {
          ...(instances.length > 0 ? { instances } : {}),
          control: {
            state: "offline",
            detail: isObservatoryDriverError(error) ? error.detail : String(error),
          },
          devices: [],
          pierCamera: camera,
        };
      }
      const runtime = await getOrCreateRuntime(resolved.id);
      const instanceMeta = {
        instanceId: resolved.id,
        instanceName: resolved.name,
        ...(instances.length > 0 ? { instances } : {}),
      };
      return runEffect(
        connectInstanceEffect(resolved).pipe(
          Effect.flatMap((driver) => driver.status),
          Effect.flatMap((status) =>
            Effect.all({
              queueResult: runtime.images.annotate(status.recentImages),
              lastLoaded: Ref.get(runtime.loadedSequence),
            }).pipe(
              Effect.map(
                ({ queueResult: { recentImages, imageQueue }, lastLoaded }): ObservatoryStatus => {
                  const loadedName = resolveLoadedSequenceName(status.sequence, lastLoaded);
                  return {
                    ...instanceMeta,
                    control: { state: "online", driver: status.driver },
                    devices: status.devices,
                    mount: {
                      altitudeDeg: status.mount.altitudeDeg,
                      azimuthDeg: status.mount.azimuthDeg,
                      parked: status.mount.parked,
                      tracking: status.mount.tracking,
                      slewing: status.mount.slewing,
                    },
                    camera: {
                      exposing: status.camera.exposing,
                      ...(status.camera.temperatureC === undefined
                        ? {}
                        : { temperatureC: status.camera.temperatureC }),
                      ...(status.camera.targetTemperatureC === undefined
                        ? {}
                        : { targetTemperatureC: status.camera.targetTemperatureC }),
                      ...(status.camera.coolerOn === undefined
                        ? {}
                        : { coolerOn: status.camera.coolerOn }),
                      ...(status.camera.canSetTemperature === undefined
                        ? {}
                        : { canSetTemperature: status.camera.canSetTemperature }),
                    },
                    ...(status.filters.length === 0 ? {} : { filters: status.filters }),
                    ...(status.currentFilter === undefined
                      ? {}
                      : { currentFilter: status.currentFilter }),
                    ...(status.flatPanel === undefined ? {} : { flatPanel: status.flatPanel }),
                    ...(status.focuser === undefined ? {} : { focuser: status.focuser }),
                    ...(status.safe === undefined ? {} : { safe: status.safe }),
                    ...(status.sequence === undefined
                      ? {}
                      : {
                          sequence: {
                            running: status.sequence.running,
                            runningPath: status.sequence.runningPath,
                            ...(loadedName === undefined ? {} : { loadedName }),
                          },
                        }),
                    ...(status.optics === undefined ? {} : { optics: status.optics }),
                    recentImages: recentImages.map((image) => ({
                      index: image.index,
                      imageType: image.imageType,
                      takenAt: image.takenAt,
                      targetName: image.targetName,
                      filter: image.filter,
                      exposureSec: image.exposureSec,
                      previewState: image.previewState,
                      ...(image.hfr === undefined ? {} : { hfr: image.hfr }),
                      ...(image.stars === undefined ? {} : { stars: image.stars }),
                    })),
                    ...(status.recentImages.length === 0 ? {} : { imageQueue }),
                    pierCamera: camera,
                  };
                },
              ),
            ),
          ),
          Effect.catchTags({
            ObservatoryDriverError: (error) =>
              Effect.succeed<ObservatoryStatus>({
                ...instanceMeta,
                control: {
                  state: "offline",
                  detail:
                    error.reason === "unreachable" && error.operation === "ping"
                      ? `NINA is not running on port ${resolved.port}, or its Advanced API plugin is off.`
                      : error.detail,
                },
                devices: [],
                pierCamera: camera,
              }),
          }),
        ),
      );
    },
    guiding: async (instanceId) => {
      try {
        const settings = await loadSettings();
        const instance = resolveInstance(settings, instanceId);
        const guiding = await runEffect(
          connectInstanceEffect(instance).pipe(
            Effect.flatMap((driver) => driver.guiding),
            Effect.orElseSucceed(() => undefined),
          ),
        );
        if (guiding === undefined) return {};
        const { state, ...rest } = guiding;
        return { guiding: { ...rest, ...(state === undefined ? {} : { state }) } };
      } catch {
        return {};
      }
    },
    image: async (index, opts) => {
      const settings = await loadSettings();
      const instance = resolveInstance(settings, opts?.instanceId);
      const runtime = await getOrCreateRuntime(instance.id);
      return runEffect(runtime.images.request(index, { retry: opts?.retry === true }));
    },
    profiles: () => listNinaProfiles(),
    detect: () => detectNinaExecutables(),
    target: (name) => runEffect(resolveTarget(name).pipe(Effect.provide(FetchHttpClient.layer))),
    readSequence: async (instanceId) => {
      const { driver } = await ensureConnectedDriver({ instanceId });
      return runEffect(driver.readSequence);
    },
    loadSequenceObject: async (sequence, opts) => {
      const { driver, runtime } = await ensureConnectedDriver({ instanceId: opts?.instanceId });
      await runEffect(driver.loadSequence(sequence));
      await runEffect(
        Ref.set(runtime.loadedSequence, {
          name: sequence.name,
          targetName: sequence.target.name,
        }),
      );
      if (opts?.save !== false) {
        const currentConfig = await loadRigConfig(baseDir);
        const nextObservatory: ObservatorySettings = {
          ...currentConfig.observatory,
          sequences: [
            ...currentConfig.observatory.sequences.filter((saved) => saved.name !== sequence.name),
            sequence,
          ],
        };
        await saveRigConfig(baseDir, { ...currentConfig, observatory: nextObservatory });
      }
      return sequence;
    },
    runSequenceDirect: async (action, instanceId) => {
      const { driver } = await ensureConnectedDriver({ instanceId });
      if (action === "start") {
        const status = await runEffect(driver.status);
        if (status.safe === false) {
          throw new ObservatoryDriverError({
            operation: "start sequence",
            reason: "refused",
            detail: "The safety monitor reports unsafe conditions.",
          });
        }
      }
      await runEffect(driver.runSequence(action));
    },
    sequenceCommand: async (command, instanceId) => {
      if (command.action === "release") return { ok: true };
      try {
        if (command.action === "launch") {
          await ensureConnectedDriver({
            instanceId,
            requestedStart: true,
            ...(command.profileId === undefined ? {} : { profileId: command.profileId }),
          });
          return { ok: true };
        }
        if (command.action === "load") {
          const settings = await loadSettings();
          const saved = settings.sequences.find((item) => item.name === command.name);
          if (saved === undefined) {
            return { ok: false, detail: `No saved sequence is named "${command.name}".` };
          }
          const { driver, runtime } = await ensureConnectedDriver({ instanceId });
          await runEffect(driver.loadSequence(saved));
          await runEffect(
            Ref.set(runtime.loadedSequence, {
              name: saved.name,
              targetName: saved.target.name,
            }),
          );
          return { ok: true };
        }
        const { driver } = await ensureConnectedDriver({ instanceId });
        if (command.action === "start") {
          const current = await runEffect(driver.status);
          if (current.safe === false) {
            return { ok: false, detail: "The safety monitor reports unsafe conditions." };
          }
        }
        await runEffect(driver.runSequence(command.action));
        return { ok: true };
      } catch (error) {
        return {
          ok: false,
          detail: isObservatoryDriverError(error)
            ? error.detail
            : error instanceof Error
              ? error.message
              : String(error),
        };
      }
    },
    mountCommand: async (action, instanceId) => {
      const { driver } = await ensureConnectedDriver({ instanceId });
      return runEffect(driver.mount(action));
    },
    equipmentCommand: async (command, instanceId) => {
      try {
        const settings = await loadSettings();
        const instance = resolveInstance(settings, instanceId);
        const message = await runEffect(
          connectInstanceEffect(instance).pipe(
            Effect.flatMap((driver) => driver.equipment(command)),
          ),
        );
        const trimmed = message.trim();
        return trimmed === "" ? { ok: true } : { ok: true, message: trimmed };
      } catch (error) {
        return {
          ok: false,
          detail: isObservatoryDriverError(error)
            ? error.detail
            : error instanceof Error
              ? error.message
              : String(error),
        };
      }
    },
    cameraServer,
    watchCamera,
    dispose: async () => {
      if (managedCamera !== undefined) {
        try {
          managedCamera.child.kill();
        } catch {
          // Ignore kill error on shutdown.
        }
        managedCamera = undefined;
      }
      await runEffect(Scope.close(serviceScope, Exit.void));
    },
  };
}
