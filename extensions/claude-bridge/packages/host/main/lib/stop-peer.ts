// Stopping a helper that is spoken to over its stdin: an MCP connector or a
// language server.
import type { ChildProcess } from 'node:child_process'
import { endProcessTree } from '../../process-tree'

/** How long a helper may take to end by itself once its input is closed. */
export const PEER_EXIT_GRACE_MS = 1000

/** Closes the helper's input and makes sure it ends.
 *
 *  Windows: the child is often only a launcher (`npx.cmd` runs in cmd.exe).
 *  Ending the launcher leaves the server itself running with nobody to talk
 *  to, so a helper that did not end by itself is ended with its whole tree. */
export function stopPeer(peer: ChildProcess): void {
  const running = (): boolean => peer.exitCode == null && peer.signalCode == null
  try { peer.stdin?.end() } catch { /* its input is closed already */ }
  if (process.platform !== 'win32') {
    try { if (!peer.kill()) return } catch { return }
  }
  if (!running()) return
  const deadline = setTimeout(() => {
    if (!running()) return
    if (process.platform === 'win32') void endProcessTree(peer)
    else peer.kill('SIGKILL')
  }, PEER_EXIT_GRACE_MS)
  deadline.unref()
  peer.once('exit', () => clearTimeout(deadline))
}
