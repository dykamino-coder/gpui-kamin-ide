import { isObject, readSettingFile, readJsonStore } from '../utils/json-store'
import { replaceFile } from '../utils/replace-file'
import fs from 'node:fs'
import path from 'node:path'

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
export function forgetSharedBridgeSettings(home: string, appDir: string, statusCommand: string): void {
  const file = path.join(appDir, 'settings.json')
  const settings = readJsonStore<unknown>(file)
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
  const trusted = readSettingFile(
    ownFile,
    (value): value is { dirs: string[] } =>
      isObject(value) && Array.isArray(value.dirs) && value.dirs.every((d) => typeof d === 'string'),
  )
  const owned = new Set(trusted?.dirs)
  if (Array.isArray(next.trustedWorkspaces) && owned.size)
    next.trustedWorkspaces = next.trustedWorkspaces.filter((d) => !owned.has(d))
  if (JSON.stringify(next) !== JSON.stringify(settings)) replaceFile(file, JSON.stringify(next))
  fs.rmSync(ownFile, { force: true })
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** The forms agy may see the directory under: as given and with links resolved. */
export function directoryForms(dir: string): string[] {
  const resolved = path.resolve(dir)
  try {
    const real = fs.realpathSync.native(resolved)
    return real === resolved ? [resolved] : [resolved, real]
  } catch {
    return [resolved]
  }
}

/** Sets Bridge's top-level keys of a CLI JSON file and keeps the CLI's own. */
export function mergeJson(file: string, keys: Record<string, unknown>): void {
  const current = readJsonStore<unknown>(file)
  const merged = { ...current, ...keys }
  if (record(keys.permissions) && record(current.permissions)) {
    const ours = keys.permissions
    const theirs = current.permissions
    merged.permissions = Object.fromEntries(
      ['allow', 'deny', 'ask'].map((k) => [k, [...new Set([...list(theirs[k]), ...list(ours[k])])]]),
    )
  }
  replaceFile(file, JSON.stringify(merged))
}
