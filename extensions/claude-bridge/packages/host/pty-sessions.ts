// Shared PTY ownership for the native host and the browser workspace host.
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { endProcessTree } from "./process-tree.js"
import { discoverShells, type ShellProfile } from "./shells.js"

const DEFAULT_COLS = 80
const DEFAULT_ROWS = 24
const TASKKILL_TIMEOUT_MS = 3000
const POSIX_KILL_GRACE_MS = 250

export interface PtyCreateOpts {
  cwd?: string | null
  shellId?: string | null
  cols?: number
  rows?: number
}

export interface PtyEvents {
  onData: (ptyId: string, data: string) => void
  onExit: (ptyId: string, code: number, signal?: number) => void
}

/** The part of a node-pty process this owner uses. */
export interface PtyProcess {
  readonly pid: number
  onData(listener: (data: string) => void): unknown
  onExit(listener: (info: { exitCode: number; signal?: number }) => void): unknown
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

/** The part of the node-pty module this owner uses. Each host loads its own
 *  installed copy (`() => import("@homebridge/node-pty-prebuilt-multiarch")`),
 *  so this package names no native dependency. */
export interface PtyModule {
  spawn(file: string, args: string[], options: Record<string, unknown>): PtyProcess
}

export function pickProfile(profiles: ShellProfile[], id?: string | null): ShellProfile | null {
  if (id) {
    const found = profiles.find(p => p.id === id)
    if (found) return found
  }
  const order = process.platform === "win32"
    ? ["pwsh", "powershell", "git-bash", "cmd"] : ["bash", "zsh", "fish", "sh"]
  return order.map(wanted => profiles.find(p => p.id === wanted)).find(Boolean) ?? profiles[0] ?? null
}

export class PtySessions {
  private readonly handles = new Map<string, PtyProcess>()
  private readonly pendingKills = new Map<string, ReturnType<typeof setTimeout>>()
  private nextId = 1
  private generation = 0

  constructor(
    private readonly events: PtyEvents,
    private readonly loadPty: () => Promise<PtyModule>,
    private readonly environment: () => NodeJS.ProcessEnv = () => process.env,
    private readonly useConptyDll: () => boolean = () => false,
  ) {}

  async createSession(opts: PtyCreateOpts): Promise<string> {
    const generation = this.generation
    const [profiles, pty] = await Promise.all([
      discoverShells(), this.loadPty(),
    ])
    if (generation !== this.generation) throw new Error("Terminal spawn cancelled")
    const profile = pickProfile(profiles, opts.shellId)
    const command = profile?.command ?? (process.platform === "win32" ? "cmd.exe" : process.env.SHELL ?? "/bin/bash")
    const ptyId = `pty-${(this.nextId++).toString()}`
    const ptyOpts: Record<string, unknown> = {
      name: "xterm-color", cols: opts.cols ?? DEFAULT_COLS, rows: opts.rows ?? DEFAULT_ROWS,
      cwd: opts.cwd && existsSync(opts.cwd) ? opts.cwd : homedir(), env: this.environment(),
    }
    if (process.platform === "win32") ptyOpts.useConptyDll = this.useConptyDll()
    const proc = pty.spawn(command, profile?.args ?? [], ptyOpts)
    this.handles.set(ptyId, proc)
    proc.onData(data => { this.events.onData(ptyId, data) })
    proc.onExit(info => {
      clearTimeout(this.pendingKills.get(ptyId))
      this.pendingKills.delete(ptyId)
      // node-pty's Windows output worker also needs disposal on natural exit.
      // A requested kill has already taken ownership of that cleanup below.
      if (process.platform === "win32" && this.handles.has(ptyId)) {
        try { proc.kill() } catch { /* already closed */ }
      }
      this.handles.delete(ptyId)
      this.events.onExit(ptyId, info.exitCode, info.signal)
    })
    return ptyId
  }

  writeToSession(id: string, data: string): void { this.handles.get(id)?.write(data) }

  resizeSession(id: string, cols: number, rows: number): void {
    if (cols >= 1 && rows >= 1) this.handles.get(id)?.resize(cols, rows)
  }

  disposeSession(id: string): void {
    const proc = this.handles.get(id)
    if (!proc) return
    this.handles.delete(id)
    // Terminate the owned process tree before releasing its ConPTY parent.
    // Otherwise the tree killer may enumerate after the shell PID has
    // disappeared. When it cannot end the tree, the root is ended by node-pty
    // itself, which ends every process attached to the console (a raw
    // TerminateProcess of the shell would orphan them); its kill() also
    // releases the ConPTY after a successful tree end.
    if (process.platform === "win32") {
      let released = false
      const release = (): boolean => {
        if (released) return true
        released = true
        try { proc.kill() } catch { /* already exited */ }
        return true
      }
      // Released in every outcome: node-pty's output worker needs it even
      // when the shell had already exited.
      void endProcessTree({ pid: proc.pid, kill: release }, { deadlineMs: TASKKILL_TIMEOUT_MS }).finally(release)
    } else {
      // Interactive/startup shells can ignore TERM and HUP. Retain ownership
      // until exit or bounded escalation; onExit cancels the pending signal.
      this.pendingKills.set(id, setTimeout(() => {
        this.pendingKills.delete(id)
        try { process.kill(-proc.pid, "SIGKILL") } catch { /* group already exited */ }
        try { proc.kill("SIGKILL") } catch { /* already exited */ }
      }, POSIX_KILL_GRACE_MS))
      try { process.kill(-proc.pid, "SIGTERM") } catch { /* group already exited */ }
      try { proc.kill() } catch { /* already exited */ }
    }
  }

  disposeAllSessions(): void {
    this.generation++
    for (const id of [...this.handles.keys()]) this.disposeSession(id)
  }
}
