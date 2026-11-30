// ============================================================================
// Ending what an agent started after the agent itself is gone (POSIX).
//
// The agent is spawned `detached`, so it leads its own process group and its
// children stay in that group when it exits. The group outlives its leader:
// SIGTERM to the group, a grace period for the children to finish, then
// SIGKILL to whatever is left. Run after every leader exit — a normal close,
// an agent that quit on its own, a kill — so none of them leaves an orphan.
//
// Windows has no process groups to signal: `taskkill /T` walks the tree from
// a living parent only, so the client takes the tree down while the agent is
// still alive (see AcpAgent.close). An agent that exits on its own there
// leaves its children behind until a Job Object owns the tree (next step).
// ============================================================================

const POLL_MS = 50

function signalGroup(pgid: number, signal: NodeJS.Signals | 0): boolean {
  try {
    process.kill(-pgid, signal)
    return true
  } catch {
    // ESRCH: no member left (EPERM would mean the id was reused by another user's group).
    return false
  }
}

/** Resolves once the group has no members, at most `graceMs` + one SIGKILL later. */
export async function reapProcessGroup(pgid: number, graceMs: number): Promise<void> {
  if (process.platform === 'win32') return
  if (!signalGroup(pgid, 'SIGTERM')) return
  const deadline = Date.now() + graceMs
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    if (!signalGroup(pgid, 0)) return
  }
  signalGroup(pgid, 'SIGKILL')
}
