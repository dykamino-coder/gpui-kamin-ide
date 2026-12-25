// Starts codex: its environment, home, patched model catalog and the app-server.
import { execFile } from 'node:child_process'
import os from 'node:os'
import { injectProxyEnv } from '../config/settings'
import { infoLog, warnLog } from '../logging'
import { resolveCodexCommand, type CodexCommand } from './binary'
import { CodexHost } from './codex-host'
import { acquireCodexHomeLock, type CodexHomeLock } from './codex-home-lock'
import { assertBridgeOwnedHome, buildCodexEnv, migrateLegacyCodexHome, prepareCodexHome } from './codex-home'
import { codexLockdownConfig, toConfigOverrides } from './config-toml'
import { buildPatchedCatalog, type ModelCatalog } from './model-catalog'

interface LauncherOptions {
  home?: string
  command?: CodexCommand
  extraEnv?: Record<string, string>
  idleCloseMs?: number
}

function run(command: CodexCommand, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      command.command,
      [...command.args, ...args],
      { env, windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 60_000 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}${stderr ? `\n${String(stderr).slice(-2000)}` : ''}`))
        else resolve(String(stdout))
      },
    )
  })
}

export class CodexLauncher {
  /** The patched model catalog of the binary, built at the first start. */
  catalog: Promise<ModelCatalog> | undefined
  /** One lock per Bridge process on the home, shared by its app-servers
   *  (a replaced one serves its threads next to its successor). */
  private homeLock: { lock: CodexHomeLock; holders: number } | undefined

  constructor(
    private readonly env: NodeJS.ProcessEnv,
    private readonly options: LauncherOptions,
  ) {}

  private command(): CodexCommand {
    return this.options.command ?? resolveCodexCommand({ env: this.env })
  }

  version(): Promise<string> {
    return run(this.command(), ['--version'], this.env)
  }

  async start(home: string): Promise<CodexHost> {
    assertBridgeOwnedHome(home, os.homedir(), this.env)
    if (!this.options.home) migrateLegacyCodexHome(home)
    const command = this.command()
    // Same proxy / corporate CA point as the Claude CLI (injectProxyEnv).
    const env = buildCodexEnv({ home, base: this.env, injectProxy: injectProxyEnv, extra: this.options.extraEnv })
    this.catalog ??= buildPatchedCatalog((args) => run(command, args, env)).catch((error) => {
      this.catalog = undefined
      throw error
    })
    const prepared = prepareCodexHome(home, await this.catalog)
    const lock = this.holdHomeLock(home)
    infoLog('codex app-server starting', { home })
    try {
      const host = await CodexHost.start(
        {
          command,
          env,
          cwd: home,
          configOverrides: toConfigOverrides(codexLockdownConfig({ catalogPath: prepared.catalogPath })),
          onProtocolError: (error) => warnLog('codex protocol error', { error: error.message }),
        },
        { idleCloseMs: this.options.idleCloseMs },
      )
      host.onClose(() => {
        if (host.crashed) warnLog('codex app-server exited unexpectedly', { home, exit: host.process.exited })
        lock.release()
      })
      return host
    } catch (error) {
      lock.release()
      throw error
    }
  }

  private holdHomeLock(home: string): CodexHomeLock {
    this.homeLock ??= { lock: acquireCodexHomeLock(home), holders: 0 }
    const held = this.homeLock
    held.holders++
    let released = false
    return {
      release: () => {
        if (released) return
        released = true
        if (--held.holders > 0) return
        held.lock.release()
        if (this.homeLock === held) this.homeLock = undefined
      },
    }
  }
}
