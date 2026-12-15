import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Windows' System32/bash.exe starts WSL, which loses the step environment
// and cannot use the Windows paths in a linked Git worktree.
function workflowBash() {
  if (process.platform !== "win32") return "bash";
  const execPath = execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim();
  const bash = resolve(execPath, "../../../bin/bash.exe");
  return existsSync(bash) ? bash : "bash";
}

export const bash = workflowBash();
