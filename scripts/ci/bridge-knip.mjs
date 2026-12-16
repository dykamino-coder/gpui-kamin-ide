// Production-only Knip ratchet. Baselines identify issues by file and symbol,
// so deleting one dead export cannot pay for adding another. Line numbers do
// not participate: moving code does not create a new issue.
// Usage: node scripts/ci/bridge-knip.mjs <server|extension|webview> [--update]
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function issueKeys(report) {
  const keys = report.files.map((file) =>
    JSON.stringify([file.replaceAll("\\", "/"), "files"]),
  );
  for (const { file, owners, ...types } of report.issues) {
    for (const [type, symbols] of Object.entries(types)) {
      for (const symbol of symbols) {
        const name = Array.isArray(symbol)
          ? symbol.map((item) => item.name).sort()
          : symbol.name;
        keys.push(JSON.stringify([file.replaceAll("\\", "/"), type, name]));
      }
    }
  }
  return [...new Set(keys)].sort();
}

export function addedIssues(current, baseline) {
  const known = new Set(baseline);
  const unusedFiles = new Set(
    baseline
      .map((issue) => JSON.parse(issue))
      .filter(([, type]) => type === "files")
      .map(([file]) => file),
  );
  return current.filter((issue) => {
    if (known.has(issue)) return false;
    const [file, type] = JSON.parse(issue);
    // Knip reports either an unused file or its unused symbols. Bringing part
    // of a file into use reveals existing debt; it does not create new debt.
    return !((type === "exports" || type === "types") && unusedFiles.has(file));
  });
}

function main(args) {
  const [app, option] = args;
  if (
    !["server", "extension", "webview"].includes(app) ||
    args.length > 2 ||
    (option && option !== "--update")
  ) {
    throw new Error(
      "Usage: bridge-knip.mjs <server|extension|webview> [--update]",
    );
  }
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const cwd = path.join(root, "extensions/claude-bridge", app);
  const result = spawnSync(
    process.execPath,
    [
      path.join(cwd, "node_modules/knip/bin/knip.js"),
      "--config",
      "knip.production.json",
      "--reporter",
      "json",
      "--no-progress",
      "--no-config-hints",
      "--no-exit-code",
    ],
    { cwd, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(result.stderr || `Knip exited ${result.status}`);
  const current = issueKeys(JSON.parse(result.stdout));
  const file = path.join(cwd, "knip.production.baseline.json");
  if (!existsSync(file) && option !== "--update")
    throw new Error(`Missing baseline: ${file}`);
  const baseline = existsSync(file)
    ? JSON.parse(readFileSync(file, "utf8"))
    : current;
  const added = addedIssues(current, baseline);
  for (const issue of added) console.error(`NEW ${app}: ${issue}`);
  if (added.length) return 1;
  if (option === "--update")
    writeFileSync(file, `${JSON.stringify(current, null, 2)}\n`);
  console.log(
    `Knip production ${app}: ${current.length} issues (baseline ${baseline.length}), no growth`,
  );
  return 0;
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
