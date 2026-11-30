import { ObservatoryDriverError } from "@t3tools/observatory-core/driver";
import * as NinaDriver from "@t3tools/observatory-nina/NinaDriver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsSystem32Path } from "@t3tools/shared/windowsSystem";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProcessRunner from "../processRunner.ts";
import { WindowsVerbatimSpawn } from "../process/windowsVerbatimSpawn.ts";
import type { ObservatoryProvider } from "./provider.ts";

const EXECUTABLE = "NINA.exe";

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const processes = yield* ProcessRunner.ProcessRunner;
  const environment = yield* HostProcess.Environment;
  const spawn = yield* WindowsVerbatimSpawn;

  const isRunning = processes
    .run({
      command: windowsSystem32Path(environment, "tasklist.exe"),
      args: ["/FO", "CSV", "/NH", "/FI", `IMAGENAME eq ${EXECUTABLE}`],
      timeout: "10 seconds",
      maxOutputBytes: 64 * 1024,
    })
    .pipe(
      Effect.map((result) => result.stdout.toLowerCase().includes(`"${EXECUTABLE.toLowerCase()}"`)),
      Effect.orElseSucceed(() => false),
    );

  // The installer names its folder "N.I.N.A. - Nighttime Imaging 'N' Astronomy"; match the prefix.
  const detect = Effect.gen(function* () {
    const roots = [
      ...new Set(
        [environment["ProgramW6432"], environment["ProgramFiles"], environment["ProgramFiles(x86)"]]
          .concat(environment["LOCALAPPDATA"] && path.join(environment["LOCALAPPDATA"], "Programs"))
          .filter((root): root is string => typeof root === "string" && root !== ""),
      ),
    ];
    const found: Array<string> = [];
    for (const root of roots) {
      const entries = yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []));
      for (const entry of entries.filter((name) => name.toUpperCase().startsWith("N.I.N.A"))) {
        const candidate = path.join(root, entry, EXECUTABLE);
        if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
          found.push(candidate);
        }
      }
    }
    return found;
  }).pipe(Effect.withSpan("NinaProvider.detect"));

  const launch: ObservatoryProvider["launch"] = Effect.fn("NinaProvider.launch")(function* (
    { nina },
    requested,
  ) {
    if (yield* isRunning) return "alreadyRunning" as const;
    if (nina.executablePath === "" || (!nina.autoStart && !requested)) {
      return yield* new ObservatoryDriverError({
        operation: "start NINA",
        reason: "unreachable",
        detail:
          nina.executablePath === ""
            ? "NINA is not running. Start it, or set its location in Settings so T3 can start it."
            : "NINA is not running. Start it, or turn on auto-start in Settings.",
      });
    }
    if (!(yield* fs.exists(nina.executablePath).pipe(Effect.orElseSucceed(() => false)))) {
      return yield* new ObservatoryDriverError({
        operation: "start NINA",
        reason: "notConfigured",
        detail: `NINA was not found at ${nina.executablePath}.`,
      });
    }
    yield* spawn(nina.executablePath, []).pipe(
      Effect.mapError(
        (cause) =>
          new ObservatoryDriverError({
            operation: "start NINA",
            reason: "unreachable",
            detail: `NINA could not be started: ${cause.message}`,
          }),
      ),
    );
    return "started" as const;
  });

  return {
    kind: "nina",
    connect: ({ nina }) => NinaDriver.make(`http://127.0.0.1:${nina.port}`),
    launch,
    apiHint: ({ nina }) =>
      `NINA is running, but its Advanced API is not answering on port ${nina.port}. Check that the Advanced API plugin is installed, enabled, and set to this port.`,
    detect,
  } satisfies ObservatoryProvider;
});
