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

import { eventBus } from '../events/bus'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquireCodexHomeLock, CodexHomeBusyError, type CodexHomeLock } from '../codex/codex-home-lock'
import { buildHookCommandRelay } from '../hooks/command-relay'
import { observationTime } from '../engine/observation'

export const ANTIGRAVITY_HOME_ENV = 'BRIDGE_ANTIGRAVITY_HOME'
export const ANTIGRAVITY_LOCK_FILE = 'bridge-antigravity.lock'

export function defaultAntigravityHome(env: NodeJS.ProcessEnv = process.env): string {
  return env[ANTIGRAVITY_HOME_ENV] || path.join(os.homedir(), '.kamin-bridge', 'antigravity')
}

/** The conversation store of agy; null for an id agy cannot have given. */
export function antigravityDatabase(id: string): string | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null
  return path.join(defaultAntigravityHome(), '.gemini', 'antigravity-cli', 'conversations', `${id}.db`)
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
  const relay = buildHookCommandRelay(`/${event}/native`, { event, type: 'command', host: 'server' }, false, {
    baseUrlEnv: AGY_HOOK_BASE_ENV,
    failure: event === 'PreToolUse' ? { stdout: UNAVAILABLE_DENY, exitCode: 0 } : { stdout: '', exitCode: 0 },
  })
  // Status is periodic and carries no decision. Its shell can outlive the CLI
  // with an open input pipe. Cover both stdin and HTTP without keeping it alive.
  return event === 'Status' ? 'setTimeout(()=>process.exit(0),5000).unref();' + relay : relay
}

/** Bridge's settings of one chat's agy, passed with `--settings` ("Settings
 *  for this session only, never saved: a JSON object of settings.json keys",
 *  agy --help). agy rewrites its shared settings.json itself and dropped
 *  Bridge's keys there (seen on the acceptance server: toolPermission and
 *  enableTerminalSandbox were gone), so none of them is written to it. */
export function bridgeSettings(statusCommand: string, trusted: readonly string[] = []): Record<string, unknown> {
  return {
    agentMode: '',
    toolPermission: 'request-review',
    // agy's terminal sandbox does not run inside the Bridge container: commands
    // failed with "connection reset" and the model retried them unsandboxed.
    // The container is the isolation boundary.
    enableTerminalSandbox: false,
    // agy 1.5.20+ has no `unsandboxed` rule ("Invalid "unsandboxed" permission
    // rules found; they are ignored and grant nothing"): command(*) denies the
    // terminal, sandboxed or not.
    permissions: {
      allow: ['mcp(bridge/*)'],
      // PreToolUse checks read_file against the current conversation's image
      // artifacts. A deny rule here also overrides its auto_approve decision.
      deny: ['write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)'],
      ask: [],
    },
    statusLine: { type: 'command', command: statusCommand, stack_with_default: true },
    // agy asks "Do you trust the contents of this project?" before it opens a
    // working directory missing from this list (types.CliSetting.TrustedWorkspaces).
    // The session directory Bridge created and runs agy in is trusted for
    // this process only: the shared list is never extended.
    trustedWorkspaces: [...trusted],
  }
}

/** Every Bridge key a previous Bridge version merged into the shared
 *  settings.json, recognised by its value: removed once, the administrator's
 *  own keys and list entries stay. */
function forgetSharedBridgeSettings(home: string, appDir: string, statusCommand: string): void {
  const file = path.join(appDir, 'settings.json')
  const settings = readJson(file)
  if (!Object.keys(settings).length) return
  const next: Record<string, unknown> = { ...settings }
  const ours = bridgeSettings(statusCommand) as { permissions: { allow: string[]; deny: string[] } }
  if (record(next.statusLine) && next.statusLine.command === statusCommand) delete next.statusLine
  if (next.agentMode === '') delete next.agentMode
  if (next.toolPermission === 'request-review') delete next.toolPermission
  if (next.enableTerminalSandbox === false) delete next.enableTerminalSandbox
  if (record(next.permissions)) {
    const legacy = new Set([...ours.permissions.allow, ...ours.permissions.deny, 'unsandboxed(*)'])
    const kept = Object.fromEntries(
      Object.entries(next.permissions).map(([k, v]) => [k, Array.isArray(v) ? v.filter((r) => !legacy.has(r)) : v]),
    )
    if (Object.values(kept).every((v) => Array.isArray(v) && v.length === 0)) delete next.permissions
    else next.permissions = kept
  }
  const ownFile = path.join(home, '.bridge', 'trusted-sessions.json')
  const owned = new Set(list(readJson(ownFile).dirs))
  if (Array.isArray(next.trustedWorkspaces) && owned.size)
    next.trustedWorkspaces = next.trustedWorkspaces.filter((d) => !owned.has(d))
  if (JSON.stringify(next) !== JSON.stringify(settings)) writeAtomic(file, JSON.stringify(next))
  fs.rmSync(ownFile, { force: true })
}

export interface PreparedAntigravityHome {
  home: string
  /** agy's app data dir: settings.json and brain/<conversationId>/… */
  appDir: string
  /** The statusLine command of every chat's agy (the shared Status relay). */
  statusCommand: string
}

let held: { home: string; lock: CodexHomeLock } | undefined

function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`
  fs.writeFileSync(tmp, content, { mode: 0o600 })
  try {
    fs.renameSync(tmp, file)
  } catch (error) {
    fs.rmSync(tmp, { force: true })
    throw error
  }
}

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
    writeAtomic(file, agyRelayScript(event))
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

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

function readJson(file: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    return record(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

/** The forms agy may see the directory under: as given and with links resolved. */
function directoryForms(dir: string): string[] {
  const resolved = path.resolve(dir)
  try {
    const real = fs.realpathSync.native(resolved)
    return real === resolved ? [resolved] : [resolved, real]
  } catch {
    return [resolved]
  }
}

export const AGY_SESSION_SETTINGS_FILE = '.bridge-agy-settings.json'

/** Writes the `--settings` file of a chat's agy into its session directory
 *  (agy's working directory, trusted in it) and returns its path. */
export function writeAntigravitySessionSettings(dir: string): string {
  const { statusCommand } = prepareAntigravityHome()
  const file = path.join(dir, AGY_SESSION_SETTINGS_FILE)
  writeAtomic(file, JSON.stringify(bridgeSettings(statusCommand, directoryForms(dir))))
  return file
}

/** Sets Bridge's top-level keys of a CLI JSON file and keeps the CLI's own. */
function mergeJson(file: string, keys: Record<string, unknown>): void {
  let current: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (record(parsed)) current = parsed
  } catch {
    // Missing or unreadable: Bridge's keys alone.
  }
  const merged = { ...current, ...keys }
  if (record(keys.permissions) && record(current.permissions)) {
    const ours = keys.permissions
    const theirs = current.permissions
    merged.permissions = Object.fromEntries(
      ['allow', 'deny', 'ask'].map((k) => [k, [...new Set([...list(theirs[k]), ...list(ours[k])])]]),
    )
  }
  writeAtomic(file, JSON.stringify(merged))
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
