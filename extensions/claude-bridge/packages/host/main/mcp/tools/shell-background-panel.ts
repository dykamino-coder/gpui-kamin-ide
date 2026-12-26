// What the Commands view shows of the background shells, and what a person does there.
import type { ShellSnapshot } from '../../../shared/commands'
import { backgroundOutput, backgroundProcesses, shellChanged } from './shell-background'
import { killBackgroundShell } from './shell-background-tools'
import { shellPreview, type BackgroundOutput } from './shell-output-tail'
import { disposeBackgroundProcess } from './shell-stop'

export { onLocalShellChange } from './shell-background'

/** Read-only UI snapshot: does not advance the model's BashOutput cursors. */
export function backgroundShellSnapshot(
  tabId: string,
  owner?: string,
): ShellSnapshot[] {
  return snapshotBackgroundOutput([...backgroundOutput].filter(([, out]) => out.tabId === tabId && out.owner === owner))
}

/** The local UI owns all shells in its tab, including ones from an older server session. */
export function localBackgroundShellSnapshot(tabId: string, includeOutput = true, shellId?: string): ShellSnapshot[] {
  if (shellId !== undefined) {
    const id = Number(shellId.slice(6))
    const out = backgroundOutput.get(id)
    if (!out || out.tabId !== tabId || shellId !== `shell:${id}`) return []
    return snapshotBackgroundOutput([[id, out]], includeOutput)
  }
  return snapshotBackgroundOutput([...backgroundOutput].filter(([, out]) => out.tabId === tabId), includeOutput)
}

function snapshotBackgroundOutput(
  entries: Array<[number, BackgroundOutput]>, includeOutput = true,
): ShellSnapshot[] {
  return entries.slice(-100).map(([id, out]) => ({
    id: `shell:${id}`,
    tool: out.tool,
    command: out.command,
    description: out.description,
    finishedAt: out.finishedAt,
    exitCode: out.exitCode,
    exitSignal: out.exitSignal,
    stopped: out.stopped,
    ...(out.pipesOpen ? { pipesOpen: true } : {}),
    hiddenFromCommands: out.hiddenFromCommands,
    startedAt: out.startedAt,
    running: out.running,
    output: includeOutput ? shellPreview(out.stdout, out.stderr) : '',
  }))
}

export function clearLocalCompletedShells(tabId: string): void {
  for (const out of backgroundOutput.values()) {
    if (out.tabId === tabId && !out.running) out.hiddenFromCommands = true
  }
}

export async function stopLocalBackgroundShell(tabId: string, id: string): Promise<void> {
  if (!/^shell:[0-9]+$/.test(id)) return
  const out = backgroundOutput.get(Number(id.slice(6)))
  if (out?.tabId !== tabId) return
  await killBackgroundShell({ bash_id: Number(id.slice(6)) }, { tabId, shellOwner: out.owner })
}

/** Terminal host cleanup only. Do not change reconnect or ordinary KillShell. */
export function disposeBackgroundShells(tabId: string): void {
  for (const [id, out] of backgroundOutput) {
    if (out.tabId !== tabId || !out.running) continue
    const child = backgroundProcesses.get(id)
    if (!child?.pid) continue
    out.stopped = true
    shellChanged(out)
    disposeBackgroundProcess(child)
  }
}

export async function stopBackgroundShellForOwner(tabId: string, owner: string | undefined, id: string): Promise<void> {
  if (!/^shell:[0-9]+$/.test(id)) return
  const out = backgroundOutput.get(Number(id.slice(6)))
  if (out?.tabId !== tabId || out.owner !== owner) return
  await stopLocalBackgroundShell(tabId, id)
}
