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
// bytes identical for every session — the hook relays, its `bridge` entry of
// hooks.json and its settings.json keys — as prepareCodexHome does, so
// concurrent sessions cannot corrupt each other. Hooks reach the shared Bridge
// hook route (hooks/routes.ts) through the shared command relay; the session
// route base and credential travel in each agy process's environment. Two
// servers on one volume are refused by the shared home lock (codex-home-lock.ts).
// ============================================================================

import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { acquireCodexHomeLock, CodexHomeBusyError, type CodexHomeLock } from '../codex/codex-home-lock'
import { buildHookCommandRelay } from '../hooks/proxy-rewriter'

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
export const AGY_HOOK_EVENTS = ['SessionStart', 'PreInvocation', 'PreToolUse', 'Stop', 'Status'] as const
export type AgyHookEvent = (typeof AGY_HOOK_EVENTS)[number]

const UNAVAILABLE_DENY = JSON.stringify({ decision: 'deny', reason: 'Bridge hook unavailable' })

/** The shared command relay (proxy-rewriter.ts) for one agy event. A broken
 *  Bridge refuses only a tool call (PreToolUse prints deny); Stop and every
 *  other event print nothing and exit 0, so a down Bridge never blocks or
 *  loops a turn (docs/hooks: only Stop decision "continue" keeps it going). */
export function agyRelayScript(event: AgyHookEvent): string {
  return buildHookCommandRelay(
    `/${event}/native`,
    { event, type: 'command', host: 'server' },
    false,
    {
      baseUrlEnv: AGY_HOOK_BASE_ENV,
      failure: event === 'PreToolUse' ? { stdout: UNAVAILABLE_DENY, exitCode: 0 } : { stdout: '', exitCode: 0 },
    },
  )
}

/** Bridge's keys of the CLI settings; the rest of the file stays the CLI's. */
export function bridgeSettings(statusCommand: string): Record<string, unknown> {
  return {
    agentMode: '',
    toolPermission: 'request-review',
    permissions: {
      allow: ['mcp(bridge/*)'],
      deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'unsandboxed(*)', 'read_url(*)', 'execute_url(*)'],
      ask: [],
    },
    statusLine: { type: 'command', command: statusCommand, stack_with_default: true },
  }
}

export interface PreparedAntigravityHome {
  home: string
  /** agy's app data dir: settings.json and brain/<conversationId>/… */
  appDir: string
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

/** Creates the server home (0700), takes its lock once per server process and
 *  (re)writes Bridge's session-independent files atomically. */
export function prepareAntigravityHome(home: string = defaultAntigravityHome()): PreparedAntigravityHome {
  const resolved = path.resolve(home)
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
  const hook = (event: AgyHookEvent) => ({ type: 'command', command: command(event), timeout: 10 })
  // Session-independent bytes only: every session's identity and credential
  // travel in its process environment (AGY_HOOK_BASE_ENV, HOOK_RELAY_TOKEN_ENV).
  mergeJson(path.join(globalConfig, 'hooks.json'), {
    bridge: {
      SessionStart: [hook('SessionStart')],
      PreInvocation: [hook('PreInvocation')],
      PreToolUse: [{ matcher: '*', hooks: [hook('PreToolUse')] }],
      Stop: [hook('Stop')],
    },
  })
  mergeJson(path.join(appDir, 'settings.json'), bridgeSettings(command('Status')))
  return { home: resolved, appDir }
}

/** Sets Bridge's top-level keys of a CLI JSON file and keeps the CLI's own. */
function mergeJson(file: string, keys: Record<string, unknown>): void {
  let current: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed as Record<string, unknown>
  } catch {
    // Missing or unreadable: Bridge's keys alone.
  }
  writeAtomic(file, JSON.stringify({ ...current, ...keys }))
}

/** Test seam: a new server process starts without the previous one's lock. */
export function releaseAntigravityHomeForTests(): void {
  held?.lock.release()
  held = undefined
}
