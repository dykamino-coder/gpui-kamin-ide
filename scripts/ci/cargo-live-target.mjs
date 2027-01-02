// Classify a Cargo build directory by which build units still use each entry,
// and optionally delete the entries no unit of the current build uses.
//
// Usage:
//   node scripts/ci/cargo-live-target.mjs --dir target/debug \
//     --live lint=lint.jsonl --live test=test.jsonl [--prune]
//
// Each --live file holds `cargo ... --message-format=json` output of a build
// the cache must keep fresh. Every unit Cargo reports (also the fresh ones)
// names its products. Older Cargo puts the unit hash in the filename.
// Cargo 1.100 also uses build/<package>/<hash>/out, with mixed separators
// on Windows. Uplifted binaries can omit the hash altogether. An entry is
// live when its hash belongs to a reported unit; otherwise no current unit can
// read it (an old dependency version, a removed feature set, a renamed test).
// Entries without a unit hash (CEF payload, uplifted binaries) are kept.
// Deleting a live entry would only cost a rebuild, never a wrong result:
// Cargo rebuilds a unit whose fingerprint or product is missing.
import { appendFile, lstat, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";

const HASH = /-([0-9a-f]{16})(?=[./\\]|$)/g;
const UNIT_DIRS = ["deps", "build", ".fingerprint", "examples"];

function parseArgs(argv) {
  const args = { dir: "target/debug", live: [], prune: false };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir") args.dir = argv[++i];
    else if (argv[i] === "--live") {
      const [group, file] = argv[++i].split("=");
      args.live.push({ group, file });
    } else if (argv[i] === "--prune") args.prune = true;
    else if (argv[i] === "--standalone") args.standalone = true;
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (args.live.length === 0) throw new Error("at least one --live group is required");
  return args;
}

function hashesOf(path) {
  return [...path.matchAll(HASH)].map((match) => match[1]);
}

// Unit hash -> set of groups whose build reports that unit.
async function liveUnits(live, standalone) {
  const units = new Map();
  const packages = new Set();
  for (const { group, file } of live) {
    let count = 0;
    for (const line of (await readFile(file, "utf8")).split(/\r?\n/)) {
      if (!line.startsWith("{")) continue;
      const message = JSON.parse(line);
      const paths = [];
      if (message.reason === "compiler-artifact") {
        // Standalone jobs use checkout mtimes, so local Rust sources are
        // newer than cached libraries and test binaries on every runner.
        // Keep build scripts and their outputs (rerun-if-changed inputs).
        if (standalone && message.package_id?.startsWith("path+") &&
            message.target?.kind && !message.target.kind.includes("custom-build")) continue;
        paths.push(...(message.filenames ?? []));
        if (message.executable) paths.push(message.executable);
      } else if (message.reason === "build-script-executed") {
        paths.push(message.out_dir);
      } else continue;
      for (const path of paths) {
        const hashes = hashesOf(path);
        const unit = path.match(/(?:^|[/\\])build[/\\]([^/\\]+)[/\\]([0-9a-f]{16})[/\\]out(?:[/\\]|$)/);
        if (unit) {
          packages.add(unit[1]);
          hashes.push(unit[2]);
        }
        for (const hash of hashes) {
          if (!units.has(hash)) units.set(hash, new Set());
          units.get(hash).add(group);
        }
      }
      count++;
    }
    if (count === 0) throw new Error(`${file} reports no build unit; refusing to classify`);
  }
  return { units, packages };
}

// Workspace binaries reported solely as release/name.exe must not lose
// their build directories. Standalone checks and test harnesses have no
// uplifted app binaries, so also visit packages removed from the graph.
async function* entries(root, dir, packages, standalone) {
  const names = await readdir(root, { withFileTypes: true }).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const entry of names) {
    const { name } = entry;
    if (dir === "build" && entry.isDirectory() && (packages.has(name) ||
        (standalone && !hashesOf(name).length))) {
      for (const child of await readdir(join(root, name), { withFileTypes: true })) {
        const hash = child.isDirectory() && /^[0-9a-f]{16}$/.test(child.name) ? child.name : undefined;
        yield { name: join(name, child.name), hash };
      }
    } else {
      yield { name, hash: hashesOf(name).at(-1) };
    }
  }
}

async function size(path) {
  const entry = await lstat(path);
  if (entry.isSymbolicLink()) return [0, 1];
  if (!entry.isDirectory()) return [entry.size, 1];
  let bytes = 0;
  let files = 0;
  for (const child of await readdir(path)) {
    const [b, f] = await size(join(path, child));
    bytes += b;
    files += f;
  }
  return [bytes, files];
}

function kind(dir, name) {
  if (dir !== "deps" && dir !== "examples") return dir;
  const ext = name.match(/\.(rlib|rmeta|exe|pdb|dll|lib|exp|d)$/);
  return `${dir}/*.${ext ? ext[1] : "other"}`;
}

const args = parseArgs(process.argv.slice(2));
const { units, packages } = await liveUnits(args.live, args.standalone);
if (args.standalone && !packages.size) {
  throw new Error("expected standalone build/<package>/<hash>/out paths; refusing to prune");
}
const groups = args.live.map(({ group }) => group);
const table = new Map();
const add = (row, column, bytes, files) => {
  const key = `${row}\u0000${column}`;
  const [b, f] = table.get(key) ?? [0, 0];
  table.set(key, [b + bytes, f + files]);
};
const dead = [];
for (const dir of UNIT_DIRS) {
  const root = join(args.dir, dir);
  for await (const { name, hash } of entries(root, dir, packages, args.standalone)) {
    const [bytes, files] = await size(join(root, name));
    let column;
    if (!hash) column = "no unit hash";
    else if (!units.has(hash)) {
      column = "dead";
      dead.push(join(root, name));
    } else {
      const owners = units.get(hash);
      column = owners.size === groups.length ? "shared" : `${[...owners].join("+")} only`;
    }
    add(kind(dir, name), column, bytes, files);
  }
}

const columns = [...new Set([...table.keys()].map((key) => key.split("\u0000")[1]))].sort();
const rows = [...new Set([...table.keys()].map((key) => key.split("\u0000")[0]))].sort();
const mb = (bytes) => (bytes / 1048576).toFixed(0);
const lines = [
  `### Cargo build units in ${args.dir} (MiB / files)`,
  "",
  `| entry | ${columns.join(" | ")} |`,
  `|---|${columns.map(() => "---:").join("|")}|`,
];
const totals = new Map();
for (const row of rows) {
  const cells = columns.map((column) => {
    const [b, f] = table.get(`${row}\u0000${column}`) ?? [0, 0];
    const [tb, tf] = totals.get(column) ?? [0, 0];
    totals.set(column, [tb + b, tf + f]);
    return b || f ? `${mb(b)} / ${f}` : "";
  });
  lines.push(`| ${row} | ${cells.join(" | ")} |`);
}
lines.push(`| **total** | ${columns.map((c) => `**${mb(totals.get(c)[0])} / ${totals.get(c)[1]}**`).join(" | ")} |`);
lines.push("", `Live units: ${units.size}; dead entries: ${dead.length}.`);

if (args.prune) {
  for (const path of dead) await rm(path, { recursive: true, force: true });
  lines.push(`Pruned ${dead.length} dead entries.`);
}
lines.push("");
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY, `${lines.join("\n")}\n`);
}
