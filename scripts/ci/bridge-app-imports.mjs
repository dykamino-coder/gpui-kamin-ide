// Gate: no new direct import between the internal files of the Bridge applications.
//
// Usage: node scripts/ci/bridge-app-imports.mjs [--base <rev>] [--update] [--report] [--root <dir>]
//
// The applications are the packages under extensions/claude-bridge (server,
// extension, webview, workspace). Shared modules live in
// extensions/claude-bridge/packages: any application may import them, and they
// import no application file (a FORBIDDEN line, never a baseline entry). The
// workspace imports no file of the extension, tests included (FORBIDDEN too). A
// shared package is imported only by an entry its package.json `exports` lists
// (an UNLISTED line otherwise; a wildcard entry is refused). The
// existing cross-package
// imports are listed in bridge-app-imports.baseline.json; the check fails when
// the tree has a pair the list lacks, when the list has a pair the tree lacks,
// or when a pair's kind differs. `--base` also compares with the list of that
// revision: it may only shrink. `--update` rewrites the list, and refuses when
// that would grow it. `--report` prints the counts by direction and the most
// imported files.
//
// Test pairs come in three kinds (./bridge-app-imports/declared.mjs). Code links
// (a test reuses another application's source) are the baseline's and only
// shrink. Integration links and built-artifact links are allowed, but only as
// entries of bridge-app-imports.declared.json with a reason each: an undeclared
// artifact link, a stale entry, or a declared production pair fails. The
// summary prints the three counts.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BRIDGE, PACKAGES, SHARED, SOURCE, collectPairs, compare, growth, parseBaseline, report, serializeBaseline,
} from "./bridge-app-imports/pairs.mjs";
import { DECLARED, parseDeclared, splitDeclared } from "./bridge-app-imports/declared.mjs";

// `--root <dir>` points the check at another checkout; its own tests use that.
let REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASELINE = "scripts/ci/bridge-app-imports.baseline.json";
const SELF = "node scripts/ci/bridge-app-imports.mjs";

const git = (...args) => execFileSync("git", ["-C", REPO, ...args],
  { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "pipe"] });

// Tracked files and new files that are not ignored: build output, installed
// dependencies and local leftovers never count as application sources.
function sourceFiles() {
  const roots = [...PACKAGES, SHARED].map((name) => `${BRIDGE}/${name}`);
  return git("ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...roots)
    .split("\0")
    .filter((file) => SOURCE.test(file) && existsSync(path.join(REPO, file)))
    .map((file) => file.slice(BRIDGE.length + 1));
}

function earlierBaseline(revision) {
  const commit = git("rev-parse", "--verify", `${revision}^{commit}`).trim();
  if (!git("ls-tree", "--name-only", commit, "--", BASELINE).trim()) return null;
  return parseBaseline(git("show", `${commit}:${BASELINE}`));
}

function main(argv) {
  const args = new Set();
  let base = null;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--base") {
      base = argv[index += 1];
      if (!base) throw new Error("--base needs a revision");
    } else if (argv[index] === "--root") {
      REPO = path.resolve(argv[index += 1] ?? "");
    } else if (["--update", "--report"].includes(argv[index])) {
      args.add(argv[index]);
    } else {
      throw new Error(`Unknown argument: ${argv[index]}`);
    }
  }

  const { pairs: all, forbidden, opaque, unresolved, unlisted } = collectPairs({ root: REPO, files: sourceFiles() });
  const declaredFile = path.join(REPO, DECLARED);
  const declared = existsSync(declaredFile) ? parseDeclared(readFileSync(declaredFile, "utf8")) : [];
  // Code links go through the baseline; declared links are checked against their list.
  const { links: pairs, integration, artifacts, problems: declaredProblems } = splitDeclared(all, declared);
  const shared = [
    ...declaredProblems,
    ...forbidden.map((pair) => `FORBIDDEN ${pair.kind}: ${pair.consumer} -> ${pair.imported}`),
    ...unlisted.map((use) => `UNLISTED entry: ${use.consumer} -> ${use.specifier} (not in the package's exports)`),
  ];
  const file = path.join(REPO, BASELINE);
  const baseline = existsSync(file) ? parseBaseline(readFileSync(file, "utf8")) : [];
  const problems = [];

  if (args.has("--update")) {
    if (shared.length > 0) {
      for (const line of shared) console.log(line);
      console.log("ERROR a shared module may not import an application, the workspace may not import the extension, nor an application an unlisted entry of a shared package, and the declared links must match the tree; the list cannot record it");
      return 1;
    }
    const grown = existsSync(file) ? growth(pairs, baseline) : [];
    if (grown.length > 0) {
      for (const line of grown) console.log(`GROWTH ${line}`);
      console.log("ERROR the baseline may only shrink; remove the new cross-application import instead");
      return 1;
    }
    writeFileSync(file, serializeBaseline(pairs));
    console.log(`WROTE ${BASELINE}: ${pairs.length} pairs (was ${baseline.length})`);
    return 0;
  }

  const { added, changed, stale } = compare(pairs, baseline);
  problems.push(...shared);
  for (const pair of added) problems.push(`NEW ${pair.kind}: ${pair.consumer} -> ${pair.imported}`);
  for (const pair of changed) {
    problems.push(`KIND ${pair.was} -> ${pair.kind}: ${pair.consumer} -> ${pair.imported}`);
  }
  for (const pair of stale) problems.push(`STALE ${pair.kind}: ${pair.consumer} -> ${pair.imported}`);
  if (base) {
    const earlier = earlierBaseline(base);
    // The first commit of the list has nothing to shrink from.
    if (earlier) for (const line of growth(baseline, earlier)) problems.push(`GROWTH since ${base}: ${line}`);
  }

  for (const line of problems) console.log(line);
  for (const { consumer, imported } of unresolved) {
    console.log(`NOTE unresolved specifier counted by its path: ${consumer} -> ${imported}`);
  }
  if (args.has("--report")) console.log(`\n${report(pairs)}\n`);
  const dynamic = opaque.reduce((sum, entry) => sum + entry.count, 0);
  console.log(`SUMMARY code-links=${pairs.length} integration=${integration.length} artifacts=${artifacts.length} `
    + `baseline=${baseline.length} new=${added.length} `
    + `kind=${changed.length} stale=${stale.length} forbidden=${forbidden.length} unresolved=${unresolved.length} `
    + `non-literal-dynamic-imports=${dynamic}`);
  if (problems.length > 0) {
    console.log("ERROR a Bridge application may not import another application's files. Move shared "
      + "code to a common module instead of adding a pair. After removing an import, run "
      + `\`${SELF} --update\` and commit the shorter list.`);
    return 1;
  }
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(`ERROR ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 2;
}
