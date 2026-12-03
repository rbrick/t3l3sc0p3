// @effect-diagnostics nodeBuiltinImport:off -- CLI entrypoint reads argv and env via Node builtins.
import { loadRigConfig, rotateRigToken, defaultRigServerDir } from "./config.ts";
import { createRigService } from "./rigService.ts";
import { startRigHttpServer } from "./server.ts";

function parseArgs(argv: ReadonlyArray<string>): {
  readonly command: string;
  readonly flags: ReadonlyMap<string, string | boolean>;
} {
  const [command = "serve", ...rest] = argv;
  const flags = new Map<string, string | boolean>();
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i]!;
    if (!token.startsWith("--")) continue;
    const eq = token.indexOf("=");
    if (eq !== -1) {
      flags.set(token.slice(2, eq), token.slice(eq + 1));
      continue;
    }
    const key = token.slice(2);
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags.set(key, next);
      i += 1;
    } else {
      flags.set(key, true);
    }
  }
  return { command, flags };
}

function stringFlag(flags: ReadonlyMap<string, string | boolean>, key: string): string | undefined {
  const val = flags.get(key);
  return typeof val === "string" && val.trim() !== "" ? val.trim() : undefined;
}

async function main(): Promise<void> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  const baseDir = stringFlag(flags, "base-dir") ?? defaultRigServerDir();

  if (flags.get("help") === true || command === "--help" || command === "-h") {
    console.log(
      [
        "Usage:",
        "  t3-rig-server serve [--port 3790] [--host 0.0.0.0] [--base-dir <dir>]",
        "  t3-rig-server token [--rotate] [--base-dir <dir>]",
        "  t3-rig-server status [--url http://127.0.0.1:3790] [--base-dir <dir>]",
      ].join("\n"),
    );
    return;
  }

  if (command === "token") {
    const rotate = flags.get("rotate") === true;
    const config = rotate ? await rotateRigToken(baseDir) : await loadRigConfig(baseDir);
    console.log(config.token);
    return;
  }

  if (command === "status") {
    const config = await loadRigConfig(baseDir);
    const port =
      Number(stringFlag(flags, "port") ?? process.env["T3_RIG_SERVER_PORT"] ?? "3790") || 3790;
    const url = (stringFlag(flags, "url") ?? `http://127.0.0.1:${port}`).replace(/\/+$/, "");
    const response = await fetch(`${url}/api/observatory/status`, {
      headers: { authorization: `Bearer ${config.token}` },
    });
    const text = await response.text();
    if (!response.ok) {
      console.error(`HTTP ${response.status}: ${text}`);
      process.exitCode = 1;
      return;
    }
    console.log(text);
    return;
  }

  if (command !== "serve") {
    console.error(`Unknown command: ${command}`);
    process.exitCode = 1;
    return;
  }

  const rawPort = stringFlag(flags, "port") ?? process.env["T3_RIG_SERVER_PORT"] ?? "3790";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`Invalid port: ${rawPort}`);
    process.exitCode = 1;
    return;
  }
  const host = stringFlag(flags, "host") ?? process.env["T3_RIG_SERVER_HOST"] ?? "0.0.0.0";
  const config = await loadRigConfig(baseDir);
  const rig = await createRigService({ baseDir });
  const started = await startRigHttpServer({ rig, port, host });
  console.log(`T3 Rig Server listening on http://${host}:${started.port} (dir: ${baseDir})`);
  console.log(`Bearer token: ${config.token}`);

  const shutdown = () => {
    void (async () => {
      await started.close();
      await rig.dispose();
      process.exit(0);
    })();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
