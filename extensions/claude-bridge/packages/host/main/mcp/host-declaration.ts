// What this client host can execute, declared to the Bridge server at session
// create/resume (INC-2026-0097). The server serves exactly these built-in tools
// and words its instructions from `platform` and `place`; it knows nothing
// about the host otherwise.
import { HOOK_OPERATIONS } from '@kamin/bridge-contracts/hook-operations'
import { homedir } from 'node:os'
import { findBashExecutable, findPowerShellExecutable, whichExecutable, type RuntimeLookupOptions } from '../utils/command-runtime'

import { clientTool, type HostDeclaration } from '@kamin/bridge-contracts/client-tools'
export type { HostDeclaration } from '@kamin/bridge-contracts/client-tools'
// What a call may run beyond this declaration: protocol relays, and tools not offered in a session.
export { isCatalogRelay, unavailableClientTool } from '@kamin/bridge-contracts/client-tools'

/** Properties of the embedding host that cannot be probed from this module. */
export interface HostTraits {
  /** Noun phrase naming where the tools run. */
  place: string
  /** `kaminBridge.preview.*` commands have an implementation. */
  preview: boolean
}

export const USER_MACHINE_TRAITS: HostTraits = { place: "the user's machine", preview: false }

async function resolves(find: () => Promise<string | null>): Promise<boolean> {
  try {
    return Boolean(await find())
  } catch {
    return false
  }
}

/** Registered tool names reduced to the ones this host has an executor for. */
export async function probeHostDeclaration(
  registered: string[],
  traits: HostTraits,
  lookup: RuntimeLookupOptions = {},
): Promise<HostDeclaration> {
  const platform = lookup.platform ?? process.platform
  const which = lookup.which ?? ((command: string) => whichExecutable(command, platform))
  const [bash, powerShell, git] = await Promise.all([
    resolves(() => findBashExecutable(lookup)),
    resolves(() => findPowerShellExecutable(lookup)),
    resolves(() => which('git')),
  ])
  const available = { always: true, bash, powershell: powerShell, shell: bash || powerShell, git, preview: traits.preview }
  const tools = registered.filter(name => available[clientTool(name)?.requires ?? 'always'])
  return { tools, platform, place: traits.place, home: homedir(), taskCompletionProtocol: 1, taskCreationProtocol: 1, hookOperations: [...HOOK_OPERATIONS] }
}

/** One instance per embedding host. Concurrent tabs share the probe, while a
 * replacement host cannot inherit a late result from the previous instance. */
export class HostToolCatalog {
  private pending?: Promise<void>
  private declaration?: HostDeclaration

  constructor(private readonly probe: () => Promise<HostDeclaration>) {}

  get current(): HostDeclaration | undefined {
    return this.declaration
  }

  prepare(): Promise<void> | undefined {
    if (this.declaration) return
    return this.pending ??= this.discover()
  }

  private async discover(): Promise<void> {
    try {
      this.declaration = await Promise.resolve().then(this.probe)
    } catch {
      // Legacy sessions can proceed. A later session retries the probe.
    } finally {
      this.pending = undefined
    }
  }
}
