import type { ChildProcess } from "node:child_process"
import type { RpcEndpoint } from "../rpc.js"
import { killProcessTree } from "./child-port.js"
import { CHILD_STOP, HOST_STOP_MS } from "./protocol.js"

/** Keep IPC alive for extension cleanup. An unresponsive child cannot
 * enforce its own deadline, so the supervisor owns the final backstop. */
export async function stopChild(child: ChildProcess, endpoint: RpcEndpoint, why?: unknown): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<boolean>(resolve => { timer = setTimeout(() => { resolve(false) }, HOST_STOP_MS) })
  try {
    return await Promise.race([endpoint.call<unknown>(CHILD_STOP, why), deadline]) === true
  } catch (error) {
    console.warn("Extension host stopped without acknowledgement", error)
    return false
  } finally {
    clearTimeout(timer)
    if (child.exitCode === null && child.signalCode === null) {
      killProcessTree(child)
      child.kill()
    }
  }
}
