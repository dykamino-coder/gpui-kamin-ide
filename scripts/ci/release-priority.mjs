import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyReleaseChange, RELEASE_CHANGE_PATHS } from "../release/provenance.mjs";

const windowMs = 2 * 60 * 60 * 1000;
const sha = /^[0-9a-f]{40}$/;

// A title requests a window. Only the four-file coordinated bump can hold it.
// The full release classifier and release acceptance still run independently.
export function releaseDiff(files) {
  if (files?.length !== RELEASE_CHANGE_PATHS.length) return false;
  const patches = new Map(files.filter(f => f.status === "modified").map(f => [f.filename, f.patch]));
  if (!RELEASE_CHANGE_PATHS.every(path => patches.has(path))) return false;
  const cargo = patches.get("Cargo.toml") ?? "";
  const server = patches.get("extensions/claude-bridge/server/package.json") ?? "";
  const appPair = cargo.match(/^ \[workspace\.package\]\r?\n-version\s*=\s*"([^"]+)"\r?\n\+version\s*=\s*"([^"]+)"/m);
  const serverPair = server.match(/^-\s*"version":\s*"([^"]+)",\r?\n\+\s*"version":\s*"([^"]+)",/m);
  if (!appPair || !serverPair) return false;
  try {
    return classifyReleaseChange(
      { app: appPair[1], server: serverPair[1] },
      { app: appPair[2], server: serverPair[2] },
    ).release;
  } catch {
    return false;
  }
}

async function read(path) {
  if (process.env.GITHUB_ACTIONS === "true" || process.env.GH_TOKEN) {
    return JSON.parse(execFileSync("gh", ["api", `repos/${path}`], {
      encoding: "utf8", timeout: 20_000, maxBuffer: 16 * 1024 * 1024,
    }));
  }
  const response = await fetch(`https://api.github.com/repos/${path}`, {
    redirect: "error", signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Cannot check release priority (GitHub HTTP ${response.status})`);
  return response.json();
}

export async function checkReleasePriority(repository, number, get = read, now = Date.now()) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !Number.isSafeInteger(number) || number < 1)
    throw new Error("Expected OWNER/REPO and a positive pull request number");

  // Oldest ready candidate wins. Edits and rebases cannot renew a stalled window.
  const candidates = [];
  for (let page = 1; ; page++) {
    const pulls = await get(`${repository}/pulls?state=open&base=main&sort=created&direction=desc&per_page=100&page=${page}`);
    if (!Array.isArray(pulls)) throw new Error("Unexpected pull request list");
    for (const pr of pulls) {
      const until = Date.parse(pr.created_at) + windowMs;
      if (!(until > now) || pr.draft || pr.state !== "open" || pr.base.ref !== "main") continue;
      if (pr.head.repo?.id !== pr.base.repo.id || !/^chore\(release\): /.test(pr.title)) continue;
      candidates.push({ pr, until });
    }
    if (pulls.length < 100 || Date.parse(pulls.at(-1).created_at) + windowMs <= now) break;
  }
  for (const { pr, until } of candidates.sort((a, b) => a.pr.number - b.pr.number)) {
    if (!sha.test(pr.base.sha) || !sha.test(pr.head.sha)) throw new Error("Invalid comparison revision");
    const diff = await get(`${repository}/compare/${pr.base.sha}...${pr.head.sha}`);
    if (diff.merge_base_commit?.sha !== pr.base.sha || !releaseDiff(diff.files)) continue;
    if (pr.number === number) return;
    throw new Error(
      `Release PR #${pr.number} has priority until ${new Date(until).toISOString()}. ` +
      "Wait for merge, closure, draft or expiry. Refresh main and rerun the metadata check before merging.",
    );
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await checkReleasePriority(process.argv[2], Number(process.argv[3]));
    console.log("No competing release holds priority.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
