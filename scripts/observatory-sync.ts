#!/usr/bin/env node
// Fork-only. Merges upstream into the observatory branch and settles the conflicts every sync
// has (translation catalogs, lockfile, agent context budget); anything else exits 2 for a person.
// Usage: node scripts/observatory-sync.ts <upstream-ref> | --remeasure-budget
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

const git = (...args: string[]) =>
  NodeChildProcess.execFileSync("git", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

const BUDGET = "apps/server/src/provider/agentContextBudget.json";

if (process.argv[2] === "--remeasure-budget") {
  let output = "";
  try {
    output = NodeChildProcess.execFileSync(
      "vp",
      ["test", "run", "src/provider/AgentContextBudget.test.ts"],
      { cwd: "apps/server", encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    output = [failed.stdout ?? "", failed.stderr ?? ""].join("\n");
  }
  // Strip terminal colors (ESC [ ... m) so the diff lines match.
  const escape = String.fromCharCode(27);
  output = output
    .split(escape)
    .map((part) => part.replace(/^\[[0-9;]*m/, ""))
    .join("");
  // On a mismatch the test diffs the committed budget (-) against the measured one (+).
  const budget = JSON.parse(NodeFS.readFileSync(BUDGET, "utf8")) as Record<string, number>;
  for (const [, key, value] of output.matchAll(/^\+\s+"(\w+)": (\d+),?$/gm)) {
    if (key !== undefined && key in budget) budget[key] = Number(value);
  }
  NodeFS.writeFileSync(BUDGET, `${JSON.stringify(budget, null, 2)}\n`);
  process.exit(0);
}

const upstreamRef = process.argv[2] ?? "upstream/main";
const TRANSLATIONS = /^apps\/(web|mobile|desktop)\/src\/i18n\/translations\/[^/]+\.json$/;

try {
  git("merge", "--no-commit", "--no-ff", upstreamRef);
} catch {
  // Conflicts; settle the recurring ones below.
}

const conflicted = git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
const remaining: string[] = [];
for (const file of conflicted) {
  if (TRANSLATIONS.test(file)) {
    // Stage 2 is ours, stage 3 is upstream's.
    const ours = JSON.parse(git("show", `:2:${file}`)) as Record<string, unknown>;
    const theirs = JSON.parse(git("show", `:3:${file}`)) as Record<string, unknown>;
    const merged = { ...theirs };
    for (const [key, value] of Object.entries(ours)) if (!(key in merged)) merged[key] = value;
    NodeFS.writeFileSync(file, `${JSON.stringify(merged, null, 2)}\n`);
    git("add", file);
  } else if (file === "pnpm-lock.yaml" || file === BUDGET) {
    git("checkout", "--theirs", file);
    git("add", file);
  } else {
    remaining.push(file);
  }
}

if (remaining.length > 0) {
  console.error(`Conflicts need a person:\n${remaining.map((file) => `  ${file}`).join("\n")}`);
  process.exit(2);
}
// Even a clean text merge of two lockfiles can leave one pnpm rejects, so start from upstream's
// and let the caller's install add this fork's packages back.
git("checkout", upstreamRef, "--", "pnpm-lock.yaml");
git("commit", "--no-edit");
console.log(`Merged ${upstreamRef}; settled ${conflicted.length} recurring conflicts.`);
