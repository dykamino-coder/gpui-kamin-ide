// ============================================================================
// The Antigravity home of this Bridge server: one per server, like Codex's.
//
// Owner decision (2026-11-30): the Google account survives a container restart
// and recreation, so it lives on its own volume, signed in once for every chat.
// agy runs with HOME=<this home>; its config (~/.gemini/antigravity-cli,
// ~/.gemini/config) and its account data live under it. Google documents no
// path for the account data (docs/settings: the telemetry choice "is saved
// with your account"), so the whole CLI home is kept, not one file.
// In the image: /home/bridge/.antigravity (BRIDGE_ANTIGRAVITY_HOME from the
// Dockerfile, volume open-claude-bridge-antigravity). On a host install:
// ~/.kamin-bridge/antigravity, never the operator's own home (~/.gemini).
//
// Per-session data never enters this home: the MCP gateway URL and token go
// to the session directory, agy's working directory, as the documented
// workspace file .agents/mcp_config.json (docs/mcp). Here Bridge writes only
// bytes identical for every session — the hook relays and its `bridge` entry of
// hooks.json — as prepareCodexHome does, so concurrent sessions cannot corrupt
// each other. agy's settings.json stays the CLI's own: each chat's agy gets
// Bridge's settings, its trusted session directory included, from a
// `--settings` file in its session directory (writeAntigravitySessionSettings).
// Hooks reach the shared Bridge
// hook route (hooks/routes.ts) through the shared command relay; the session
// route base and credential travel in each agy process's environment. Two
// servers on one volume are refused by the shared home lock (codex-home-lock.ts).
// ============================================================================

import { bridgeSettings, forgetSharedBridgeSettings, directoryForms, mergeJson } from './antigravity-home-settings'
export { bridgeSettings } from './antigravity-home-settings'
import { eventBus } from '../events/bus'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquireCodexHomeLock, CodexHomeBusyError, type CodexHomeLock } from '../codex/codex-home-lock'
import { buildHookCommandRelay } from '../hooks/command-relay'
import { observationTime } from '../engine/observation'
import { replaceFile } from '../utils/replace-file'

export const ANTIGRAVITY_HOME_ENV = 'BRIDGE_ANTIGRAVITY_HOME'
export const ANTIGRAVITY_LOCK_FILE = 'bridge-antigravity.lock'

export function defaultAntigravityHome(env: NodeJS.ProcessEnv = process.env): string {
  return env[ANTIGRAVITY_HOME_ENV] || path.join(os.homedir(), '.kamin-bridge', 'antigravity')
}

/** Refuses the operator's home or any of its ancestors: agy would use the personal ~/.gemini. */
export function assertBridgeOwnedAntigravityHome(home: string, operatorHome: string = os.homedir()): void {
  const rel = path.relative(path.resolve(home), path.resolve(operatorHome))
  if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)))
    throw new Error('Refusing to use the operator home as the Bridge Antigravity home')
}

/** Env var of an agy process: its session's shared hook route base,
 *  `http://127.0.0.1:<port>/api/hooks/<sessionId>` (hooks/routes.ts). */
export const AGY_HOOK_BASE_ENV = 'BRIDGE_AGY_HOOK_BASE'
/** Hook events Bridge subscribes to (docs/hooks) plus the statusLine command. */
export const AGY_HOOK_EVENTS = [
  'SessionStart',
  'PreInvocation',
  'PostInvocation',
  'PreToolUse',
  'PostToolUse',
  'Stop',
  'Status',
] as const
export type AgyHookEvent = (typeof AGY_HOOK_EVENTS)[number]

const UNAVAILABLE_DENY = JSON.stringify({ decision: 'deny', reason: 'Bridge hook unavailable' })

/** Only PreToolUse fails closed. Other hooks must not block the CLI on failure. */
export function agyRelayScript(event: AgyHookEvent): string {
  const relay = buildHookCommandRelay(
    `/${event}/native`,
    { event, type: 'command', host: 'server' },
    {
      baseUrlEnv: AGY_HOOK_BASE_ENV,
      failure: event === 'PreToolUse' ? { stdout: UNAVAILABLE_DENY, exitCode: 0 } : { stdout: '', exitCode: 0 },
    },
  )
  // Status is periodic and carries no decision. Its shell can outlive the CLI
  // with an open input pipe. Cover both stdin and HTTP without keeping it alive.
  return event === 'Status' ? 'setTimeout(()=>process.exit(0),5000).unref();' + relay : relay
}

export interface PreparedAntigravityHome {
  home: string
  /** agy's app data dir: settings.json and brain/<conversationId>/… */
  appDir: string
  /** The statusLine command of every chat's agy (the shared Status relay). */
  statusCommand: string
}

let held: { home: string; lock: CodexHomeLock } | undefined

function mkdirPrivate(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') fs.chmodSync(dir, 0o700)
}

/** Quotes a path for the hook command line of both shells; paths hold no secrets. */
function relayCommand(relayFile: string): string {
  if (/["%$`\r\n]/.test(process.execPath + relayFile)) throw new Error('Unsafe relay command path')
  return `"${process.execPath}" "${relayFile}"`
}

let prepared: PreparedAntigravityHome | undefined

/** Creates the server home (0700), takes its lock and writes Bridge's
 *  session-independent files atomically — once per server process. Later
 *  calls (every session launch) return the same paths and write nothing, so
 *  running agy processes never see these files change under them. */
export function prepareAntigravityHome(home: string = defaultAntigravityHome()): PreparedAntigravityHome {
  const resolved = path.resolve(home)
  if (prepared?.home === resolved) return prepared
  assertBridgeOwnedAntigravityHome(resolved)
  mkdirPrivate(resolved)
  if (held?.home !== resolved) {
    held?.lock.release()
    held = undefined
    try {
      held = { home: resolved, lock: acquireCodexHomeLock(resolved, { file: ANTIGRAVITY_LOCK_FILE }) }
    } catch (error) {
      if (error instanceof CodexHomeBusyError)
        throw new Error('Another Bridge server already uses this Antigravity home', { cause: error })
      throw error
    }
  }
  const bridgeDir = path.join(resolved, '.bridge')
  const appDir = path.join(resolved, '.gemini', 'antigravity-cli')
  const globalConfig = path.join(resolved, '.gemini', 'config')
  for (const dir of [bridgeDir, appDir, globalConfig]) mkdirPrivate(dir)
  const command = (event: AgyHookEvent) => {
    const file = path.join(bridgeDir, `agy-hook-${event}.cjs`)
    replaceFile(file, agyRelayScript(event))
    return relayCommand(file)
  }
  const hook = (event: AgyHookEvent) => ({ type: 'command', command: command(event), timeout: 600 })
  // Session-independent bytes only: every session's identity and credential
  // travel in its process environment (AGY_HOOK_BASE_ENV, HOOK_RELAY_TOKEN_ENV).
  mergeJson(path.join(globalConfig, 'hooks.json'), {
    bridge: {
      SessionStart: [hook('SessionStart')],
      PreInvocation: [hook('PreInvocation')],
      PreToolUse: [{ matcher: '*', hooks: [hook('PreToolUse')] }],
      PostToolUse: [{ matcher: '*', hooks: [hook('PostToolUse')] }],
      PostInvocation: [hook('PostInvocation')],
      Stop: [hook('Stop')],
    },
  })
  const statusCommand = command('Status')
  forgetSharedBridgeSettings(resolved, appDir, statusCommand)
  prepared = { home: resolved, appDir, statusCommand }
  return prepared
}

export const AGY_SESSION_SETTINGS_FILE = '.bridge-agy-settings.json'

/** Writes the `--settings` file of a chat's agy into its session directory
 *  (agy's working directory, trusted in it) and returns its path. */
export function writeAntigravitySessionSettings(dir: string): string {
  const { statusCommand } = prepareAntigravityHome()
  const file = path.join(dir, AGY_SESSION_SETTINGS_FILE)
  replaceFile(file, JSON.stringify(bridgeSettings(statusCommand, directoryForms(dir))))
  return file
}

// agy does not promise a credential filename. Check both known locations
// using metadata only. Neither polling nor chat admission should start a CLI.
function tokenMetadata(): { modified: number | null; error: string | null } {
  const home = defaultAntigravityHome()
  let modified: number | null = null
  let error: string | null = null
  for (const dir of [home, path.join(home, '.gemini', 'antigravity-cli')]) {
    try {
      const file = fs.statSync(path.join(dir, 'antigravity-oauth-token'), { throwIfNoEntry: false })
      if (file?.isFile() && file.size > 0) modified = Math.max(modified ?? 0, file.mtimeMs)
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException).code ?? 'IO_ERROR'
      error = `Antigravity token storage metadata check failed (${code})`
    }
  }
  return { modified, error: modified === null ? error : null }
}

let signedIn: boolean | null = null
let refusedAt = 0
let confirmedWithoutFile = false
let accountObservation: string | undefined

export function antigravityAccountObservedAt(): string | undefined {
  return accountObservation
}

export function observeAntigravitySignIn(value: boolean, source: 'admin' | 'session' = 'session'): void {
  const changed = signedIn !== value
  signedIn = value
  if (!value) {
    confirmedWithoutFile = false
    refusedAt = Date.now()
  } else if (source === 'admin') {
    // A successful login/status may use a store we cannot identify. The
    // dashboard refresh triggered below must not immediately revoke it.
    confirmedWithoutFile = tokenMetadata().modified === null
  }
  accountObservation = observationTime()
  if (changed || source === 'admin')
    eventBus.emit('antigravity:account-updated', { engine: 'antigravity', loggedIn: value })
}

function reconcileFile(modified: number | null): void {
  if (modified === null) return
  confirmedWithoutFile = false
  // New credentials invalidate the old refusal. Only the CLI confirms login.
  if (signedIn === false && modified > refusedAt) signedIn = null
}

export function antigravityObservedSignIn(): boolean | null {
  if (signedIn === false) reconcileFile(tokenMetadata().modified)
  return signedIn
}

/** The dashboard and the interactive driver's startup use the same evidence. */
export function antigravityAccount(fresh = false): { loggedIn: boolean | null; error: string | null } {
  if (!fresh && signedIn === true) return { loggedIn: true, error: null }
  const { modified, error } = tokenMetadata()
  if (error) return { loggedIn: fresh ? null : signedIn, error }
  accountObservation = observationTime()
  reconcileFile(modified)
  if (modified !== null) return { loggedIn: signedIn !== false, error: null }
  if (confirmedWithoutFile) return { loggedIn: true, error: null }
  if (signedIn === true) observeAntigravitySignIn(false)
  return { loggedIn: false, error: null }
}

/** What a chat is told; no link or code — the administrator signs in. */
export const ANTIGRAVITY_SIGN_IN_REQUIRED =
  'Antigravity is not signed in on this Bridge server. Ask an administrator to sign in from the dashboard.'

/** Test seam: a new server process starts without the previous one's lock or state. */
export function releaseAntigravityHomeForTests(): void {
  held?.lock.release()
  held = undefined
  prepared = undefined
  signedIn = null
  confirmedWithoutFile = false
  refusedAt = 0
  accountObservation = undefined
}
