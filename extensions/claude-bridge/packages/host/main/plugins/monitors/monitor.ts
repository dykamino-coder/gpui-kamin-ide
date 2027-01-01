import fs from 'fs'
import path from 'path'
import { spawn, type ChildProcess } from 'child_process'
import { MonitorLog, type MonitorLine } from '@kamin/bridge-contracts/monitor-log'
import { assertCmdLineFits } from '../../utils/script-file'
import { resolveWorkingDirectory } from '../../utils/working-directory'
import type { InstalledPlugin } from '../enabled'
import { pluginDataDir } from '../plugin-id'
import type { MonitorDeclaration } from './declarations'
import { MonitorNotifications } from './notifications'
import { consumeMonitorOutput } from './output'
import { broadcast } from './page'
import { endMonitorProcess } from './process'
import { errorText } from '@kamin/bridge-contracts/error-text'

let lines = 0

/** Where a chat's monitors run, and how their output reaches its model. */
export interface MonitorContext {
  projectCwd?: string
  notifyClaude?: (pluginId: string, monitorName: string, line: string) => void
}

/** The command with the plugin's folders and the environment filled in. */
function resolveCommand(command: string, pluginEnv: Record<string, string>): string {
  // Claude Code rejects options in a monitor's command: it is a shell string
  // without argument boundaries, so option text would be shell injection.
  if (/\$\{user_config\.[^}]+\}/.test(command))
    throw new Error('Monitor commands cannot reference ${user_config.*}; read options from a plugin-owned config file')
  return command.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => pluginEnv[name] ?? process.env[name] ?? '')
}

/** One running program of a plugin, owned by one chat. */
export class PluginMonitor {
  readonly startedAt = Date.now()
  readonly log = new MonitorLog()
  status: 'running' | 'exited' | 'error' = 'running'
  exitCode?: number | null
  /** Its process tree is being ended. */
  ending = false
  private process: ChildProcess | undefined
  private readonly notifications: MonitorNotifications | undefined
  private readonly cwd: string
  private readonly env: Record<string, string>
  private readonly command: string
  /** The chat has let the monitor go: a late callback changes nothing. */
  private released = false

  /** Throws when the declared command must not run. */
  constructor(
    readonly id: string,
    private readonly tabId: string,
    private readonly plugin: InstalledPlugin,
    private readonly declared: MonitorDeclaration,
    { projectCwd, notifyClaude }: MonitorContext,
  ) {
    this.cwd = resolveWorkingDirectory(projectCwd)
    this.env = {
      CLAUDE_PLUGIN_ROOT: plugin.installPath,
      CLAUDE_PLUGIN_DATA: pluginDataDir(plugin.key),
      CLAUDE_PROJECT_DIR: this.cwd,
    }
    this.command = resolveCommand(declared.command, this.env)
    this.notifications = notifyClaude && new MonitorNotifications((text) => notifyClaude(plugin.key, declared.name, text))
  }

  start(): void {
    try {
      this.spawn()
    } catch (error) {
      this.write('meta', `[monitor] failed to spawn: ${errorText(error)}`)
      this.failed()
    }
    const { id, tabId, pluginId, pluginName, monitorName, description, command } = this.summary()
    broadcast('monitor:started', { id, tabId, pluginId, pluginName, monitorName, description, command })
  }

  /** Ends its process tree. One that would not stop stays listed with an
   *  error; true once the monitor is gone. */
  async stop(): Promise<boolean> {
    this.ending = true
    this.notifications?.close()
    const child = this.process
    const gone = !child || (await endMonitorProcess(child))
    this.ending = false
    if (gone) {
      this.released = true
      broadcast('monitor:stopped', { id: this.id })
      return true
    }
    this.failed()
    broadcast('monitor:error', {
      tabId: this.tabId,
      pluginId: this.plugin.key,
      monitorName: this.declared.name,
      error: `Monitor process ${child.pid ?? ''} did not stop`,
    })
    return false
  }

  summary() {
    const { id, tabId, plugin, declared, command, status, startedAt, exitCode } = this
    const { name: monitorName, description } = declared
    return {
      ...{ id, tabId, pluginId: plugin.key, pluginName: plugin.name, monitorName, description },
      ...{ command, status, startedAt, exitCode },
    }
  }

  private spawn(): void {
    try {
      fs.mkdirSync(this.env.CLAUDE_PLUGIN_DATA, { recursive: true })
    } catch {
      /* a program that needs the folder says so itself */
    }
    const bin = path.join(this.plugin.installPath, 'bin')
    const PATH = fs.existsSync(bin) ? { PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}` } : {}
    // The command is a shell string (pipes, redirects, &&), as in the CLI.
    assertCmdLineFits(this.command)
    const child = spawn(this.command, {
      shell: true,
      cwd: this.cwd,
      env: { ...process.env, ...this.env, ...PATH },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    this.process = child
    this.write('meta', `[monitor] spawned pid=${child.pid ?? 'n/a'}: ${this.command}`)
    const rest = { stdout: '', stderr: '' }
    for (const stream of ['stdout', 'stderr'] as const) {
      // Decoded across chunks, so a split multi-byte character stays intact.
      child[stream]?.setEncoding('utf8').on('data', (chunk: string) => {
        rest[stream] = consumeMonitorOutput(rest[stream], chunk, (line) => this.write(stream, line))
      })
    }
    child.on('error', (error) => {
      if (this.released) return
      this.write('meta', `[monitor] spawn error: ${error.message}`)
      this.failed()
    })
    // `exit` can precede the last pipe reads; `close` follows both streams,
    // also after a failed spawn.
    child.once('close', (code, signal) => {
      if (this.released || this.status === 'error') return
      for (const stream of ['stdout', 'stderr'] as const) if (rest[stream]) this.write(stream, rest[stream])
      this.notifications?.flush()
      this.write('meta', `[monitor] exited code=${code} signal=${signal ?? 'none'}`)
      this.status = 'exited'
      this.exitCode = code
      this.process = undefined
      broadcast('monitor:status', { id: this.id, status: this.status, exitCode: code })
    })
  }

  private failed(): void {
    this.status = 'error'
    broadcast('monitor:status', { id: this.id, status: this.status })
  }

  private write(stream: MonitorLine['stream'], text: string): void {
    if (this.released) return
    const entry: MonitorLine = { seq: ++lines, ts: Date.now(), stream, text }
    this.log.add(entry)
    broadcast('monitor:output', { id: this.id, entry })
    if (stream === 'stdout') this.notifications?.add(text)
  }
}
