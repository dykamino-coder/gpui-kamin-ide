// What `~/.claude.json` has to say for a chat's CLI to start without asking:
// the folder is trusted, the Bridge tools are approved, onboarding is over.
// Every CLI of the server keeps its own settings in the same file, so a file
// that cannot be read is put aside, never overwritten, and a write replaces the
// file whole: a CLI reading it meanwhile sees the old one or the new one.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { debugLog, warnLog } from '../logging'
import { SESSIONS_BASE } from './session-paths'

/** The session's .mcp.json server that carries the Bridge tools. */
export const USER_TOOLS_SERVER = 'user-tools'

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

function read(file: string): Json {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
    throw error
  }
  try {
    const parsed: unknown = JSON.parse(text)
    if (isObject(parsed)) return parsed
  } catch {
    /* put aside below */
  }
  if (text.trim()) {
    const aside = `${file}.unreadable-${Date.now()}`
    fs.copyFileSync(file, aside)
    warnLog('~/.claude.json is not valid JSON: a copy was kept', { aside })
  }
  return {}
}

function replace(file: string, value: Json): void {
  // A link stays a link: its target is replaced.
  const target = fs.existsSync(file) ? fs.realpathSync(file) : file
  const mode = fs.statSync(target, { throwIfNoEntry: false })?.mode ?? 0o600
  const next = `${target}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(next, JSON.stringify(value, null, 2), { mode: mode & 0o777 })
    fs.renameSync(next, target)
  } finally {
    fs.rmSync(next, { force: true })
  }
}

/** Sets `key` where the file does not have it. True when it changed. */
function set(into: Json, key: string, value: unknown, has = Boolean(into[key])): boolean {
  if (!has) into[key] = value
  return !has
}

function child(of: Json, key: string): Json {
  if (!isObject(of[key])) of[key] = {}
  return of[key] as Json
}

function trust(projects: Json, dir: string): boolean {
  const project = child(projects, path.resolve(dir))
  if (!set(project, 'hasTrustDialogAccepted', true)) return false
  project.hasCompletedProjectOnboarding = true
  return true
}

/** Without these flags the CLI asks "Do you trust the files in this folder?". */
export function ensureTrustFlags(settingsDir: string): void {
  const file = path.join(os.homedir(), '.claude.json')
  const json = read(file)
  const projects = child(json, 'projects')
  const changed = [
    set(json, 'hasCompletedOnboarding', true),
    set(json, 'hasTrustDialogAccepted', true),
    set(json, 'hasCompletedProjectOnboarding', true),
    // The effort level dialog.
    set(json, 'effortCalloutDismissed', true),
    set(json, 'effortCalloutV2Dismissed', true),
    set(json, 'numStartups', 5, Number(json.numStartups) > 1),
    trust(projects, settingsDir),
    trust(projects, SESSIONS_BASE),
  ]
  const approvals = child(child(projects, path.resolve(settingsDir)), 'mcpServerApprovals')
  changed.push(set(approvals, USER_TOOLS_SERVER, 'approved', approvals[USER_TOOLS_SERVER] === 'approved'))
  if (!changed.includes(true)) return
  replace(file, json)
  debugLog('Trust flags set', { settingsDir })
}
