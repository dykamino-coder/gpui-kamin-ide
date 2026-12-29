import type { ChildProcess } from "node:child_process"
import type { RpcEndpoint } from "../rpc.js"
import { killProcessTree } from "./child-port.js"
import { CHILD_STOP, HOST_STOP_MS } from "./protocol.js"

/** Keep IPC alive for extension cleanup. An unresponsive child cannot
 * enforce its own deadline, so the supervisor owns the final backstop. */
export async function stopChild(child: ChildProcess, endpoint: RpcEndpoint, why?: unknown): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<void>(resolve => { timer = setTimeout(resolve, HOST_STOP_MS) })
  try {
    await Promise.race([endpoint.call(CHILD_STOP, why), deadline])
  } catch (error) {
    console.warn("Extension host stopped without acknowledgement", error)
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) {
      killProcessTree(child)
      child.kill()
    }
  }
}
