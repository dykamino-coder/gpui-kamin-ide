// ============================================================================
// The Bridge server's single codex runtime.
//
// Owner decision: one shared ChatGPT account per Bridge server, so one
// CODEX_HOME and one `codex app-server` (CodexHostRegistry) for all codex
// chats — a single writer of auth.json cannot race a token refresh. Chats are
// threads on that process. Login is the device-code flow, started by an
// administrator from the dashboard.
// ============================================================================

import os from 'node:os'
import { injectProxyEnv } from '../config/settings'
import { infoLog } from '../logging'
import { CodexAccount } from './account'
import { availabilityProbe, parseCodexVersion } from './availability'
import type { CodexCommand } from './binary'
import type { CodexHost } from './codex-host'
import { CodexHostRegistry } from './codex-host-registry'
import { assertBridgeOwnedHome, buildCodexEnv, defaultCodexHome } from './codex-home'
import { CodexLauncher } from './launcher'
import { CodexModels } from './models'
import type { RestartPolicy } from './codex-restart-history'
import { CodexNetwork } from './network-cause'
import { probeCodexNetwork, type CodexNetworkReport } from './network-probe'
import { SignInWatch } from './sign-in-watch'

export interface CodexRuntimeOptions {
  env?: NodeJS.ProcessEnv
  home?: string
  command?: CodexCommand
  /** Added to the allowlisted app-server environment (tests: fake-codex knobs). */
  extraEnv?: Record<string, string>
  /** Replaces the real app-server start (tests). */
  startHost?: (home: string) => Promise<CodexHost>
  idleCloseMs?: number
  /** Crash-restart limits of the shared app-server (tests shorten them). */
  restartPolicy?: RestartPolicy
  /** Replaces the `codex --version` probe (tests). */
  probeVersion?: () => Promise<string>
  accountTtlMs?: number
  /** Replaces the network probe behind a failed account read or login (tests). */
  probeNetwork?: (env: NodeJS.ProcessEnv) => Promise<CodexNetworkReport>
  /** How often auth.json is checked while a Codex terminal is open. */
  authWatchMs?: number
  /** A replaced app-server without threads closes after this (tests shorten it). */
  retireGraceMs?: number
}

export class CodexRuntime {
  readonly home: string
  readonly network: CodexNetwork
  readonly account: CodexAccount
  readonly models: CodexModels
  /** Whether codex starts here at all, and its version. */
  readonly availability: ReturnType<typeof availabilityProbe>
  private readonly env: NodeJS.ProcessEnv
  private readonly launcher: CodexLauncher
  private readonly registry: CodexHostRegistry
  private readonly signIn: SignInWatch
  private readonly listening = new WeakSet<CodexHost>()

  constructor(private readonly options: CodexRuntimeOptions = {}) {
    this.env = options.env ?? process.env
    this.home = options.home ?? defaultCodexHome(this.env)
    this.launcher = new CodexLauncher(this.env, options)
    this.registry = new CodexHostRegistry(
      options.startHost ?? ((home) => this.launcher.start(home)),
      options.restartPolicy,
    )
    this.availability = availabilityProbe(async () => {
      if (options.probeVersion) return parseCodexVersion(await options.probeVersion())
      // A test runtime with an injected app-server and no binary is available.
      return options.startHost && !options.command ? null : parseCodexVersion(await this.launcher.version())
    })
    this.network = new CodexNetwork(() =>
      (options.probeNetwork ?? probeCodexNetwork)(
        buildCodexEnv({ home: this.home, base: this.env, injectProxy: injectProxyEnv }),
      ),
    )
    const host = () => this.host()
    this.models = new CodexModels(host, () => this.launcher.catalog)
    this.account = new CodexAccount({
      host,
      network: this.network,
      ttlMs: options.accountTtlMs,
      changed: () => this.models.forget(),
    })
    this.signIn = new SignInWatch(
      this.home,
      (identity) => this.replaceAppServer(identity),
      () => this.account.refresh(),
      options.authWatchMs,
    )
  }

  /** The shared app-server, started on first use and after it exits. */
  async host(): Promise<CodexHost> {
    const host = await this.registry.acquire(this.home)
    if (!this.listening.has(host)) {
      this.listening.add(host)
      host.onHostNotification((method, params) => this.account.notification(method, params))
    }
    return host
  }

  /** The interactive CLI runs next to the shared app-server and its chats.
   *  codex 0.170.0 itself keeps the two apart where they would collide: one
   *  writer per thread (rollout/src/writer_lock.rs, "already has an active
   *  writer") and an auth reload only for the same account id
   *  (login/src/auth/manager.rs). A sign-in changed in the console is seen
   *  while it is open (auth.json is watched): new chats and the account card
   *  move to a new app-server at once, chats already running stay on the old
   *  one until their turn ends and move at their next message
   *  (CodexHostRegistry.replace, CodexSessionBinding.leaveReplacedHost). */
  async acquireTerminal(): Promise<() => Promise<void>> {
    if (this.account.loginPending) throw new Error('Finish or cancel Codex login before opening the terminal')
    // Use the normal home migration/preparation path even before the dashboard
    // has opened the account card.
    await this.host()
    assertBridgeOwnedHome(this.home, os.homedir(), this.env)
    const closed = this.signIn.open()
    let released = false
    return async () => {
      if (released) return
      released = true
      closed()
      this.account.forget()
      await this.account.announce()
    }
  }

  private replaceAppServer(identity: string): void {
    infoLog('codex sign-in changed in the terminal; new chats get a new app-server', { home: this.home })
    this.registry.replace(
      this.home,
      this.options.retireGraceMs,
      identity === 'signed-out' ? 'signed-out' : 'account-changed',
    )
    this.account.forget()
  }

  /** A running console keeps the tokens it loaded and would write them back at
   *  its next refresh: sign out only with no console open. */
  async logout(): Promise<void> {
    if (this.signIn.consoleOpen) throw new Error('Exit the Codex terminal before you sign out')
    await this.account.logout()
  }

  async close(options?: { shutdown: boolean }): Promise<void> {
    this.signIn.close()
    await this.registry.closeAll(options)
  }
}

let shared: CodexRuntime | undefined

export function codexRuntime(): CodexRuntime {
  return (shared ??= new CodexRuntime())
}

/** Tests install their own runtime (fake codex, temp home). */
/** @lintignore Used only through a dynamic import, which knip does not follow. */
export function setCodexRuntimeForTests(runtime: CodexRuntime | undefined): void {
  shared = runtime
}

/** Server shutdown: closes the shared app-server if it was ever started. */
export async function shutdownCodexRuntime(): Promise<void> {
  const runtime = shared
  if (runtime) await runtime.close({ shutdown: true }).catch(() => undefined)
}
