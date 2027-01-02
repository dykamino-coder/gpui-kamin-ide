// VSIX bridge-host hook executor. Receives `hook:execute` over WS from bridge,
// runs the user's command on the client host with full access to the user's
// PATH, env, IDE binaries, npm-installed tools, etc. Returns stdout/stderr/
// exitCode back to bridge — which forwards as a CLI-compatible hook response.

import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { installedPluginPaths } from '../plugins/enabled'
import { loadPluginOptions, substituteUserConfig } from '../plugins/options'
import { pluginDataDir } from '../plugins/plugin-id'
import {
  powerShellSingleQuote,
  resolveHookShell,
  shellSingleQuote,
  toPosixShellPath,
  type ResolvedShell,
} from '../utils/command-runtime'
import { firstDirectory, resolveWorkingDirectory } from '../utils/working-directory'
import { scriptInvocation, type ScriptInvocation } from '../utils/script-file'
import { tryWarmShell, warmKey } from '../mcp/tools/warm-shell'
import { captureEnv, capturedEnv, ENV_PROBE_COMMAND, simpleNodeArgs } from './direct-node'
import { collectHookResult, type HookProcessResult } from '../../hook-process'
import { errorText } from '@kamin/bridge-contracts/error-text'
export { HOOK_OUTPUT_CAP, HOOK_OUTPUT_DRAIN_MS } from '../../hook-process'

export interface HookExecuteRequest {
  type: 'hook:execute'
  requestId: string
  sessionId: string
  hookId: string
  /** The engine the plugin declares this hook for, when it is for that one only. */
  engine?: string
  event: string
  command: string
  args?: string[]
  pluginId?: string
  shell?: 'bash' | 'powershell' | 'sh' | 'zsh'
  cwd?: string
  env?: Record<string, string>
  payload: Record<string, unknown>
  timeoutMs?: number
}

export interface HookExecuteResponse {
  type: 'hook:response'
  requestId: string
  result: HookProcessResult
}

// Match Claude Code's DEFAULT_HTTP_HOOK_TIMEOUT_MS = 10 minutes.
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
function portableBasename(value: string): string {
  return value.split(/[\\/]/).filter(Boolean).at(-1) ?? value
}

/** Server payloads contain transcript paths from the Linux container. Local
 * hooks execute on the client, where the same JSONL is mirrored under the
 * Kamin cache directory. Do not expose a path that cannot exist on Windows. */
export function localizeHookPayload(
  payload: Record<string, unknown>,
  cacheDir: string | undefined = process.env.KAMIN_CACHE_DIR,
): Record<string, unknown> {
  const localized = { ...payload }
  if (!cacheDir) return localized
  for (const key of ['transcript_path', 'agent_transcript_path'] as const) {
    const remotePath = localized[key]
    if (typeof remotePath === 'string' && remotePath.length > 0) {
      localized[key] = path.join(cacheDir, 'transcripts', portableBasename(remotePath))
    }
  }
  return localized
}

/** Directory a local hook runs in. The server sends the client project
 * directory when the session has one; otherwise the request carries no
 * directory or one that exists only in the container. Starting a process in a
 * missing directory fails with ENOENT for the program itself, so the first
 * directory that exists on this host wins: the requested one, the tab's
 * folder, home for a tab without one. Throws when the tab's folder is not there. */
export function resolveHookCwd(requested: string | undefined, tabFolder?: string): string {
  return firstDirectory(requested) ?? resolveWorkingDirectory(tabFolder)
}

function nativeNodeCommand(command: string): string {
  return /(^|[\\/])node(?:\.exe)?$/i.test(command) ? process.execPath : command
}

function shellNodeShim(shell: ResolvedShell): string {
  if (shell.kind === 'powershell') {
    const executable = powerShellSingleQuote(process.execPath)
    return `function node { & ${executable} @args }; function node.exe { & ${executable} @args }; `
  }
  const executable = toPosixShellPath(process.execPath)
  return `node() { ${shellSingleQuote(executable)} "$@"; }; node.exe() { node "$@"; }; `
}

function shellPluginEnvValue(value: string, shell: ResolvedShell): string {
  return shell.kind === 'bash' || shell.kind === 'sh' || shell.kind === 'zsh'
    ? toPosixShellPath(value)
    : value
}

function powerShellEnvPlaceholders(command: string): string {
  return command.replace(/\$\{(CLAUDE_PROJECT_DIR|(?:CLAUDE_)?PLUGIN_(?:ROOT|DATA))\}/g, '${env:$1}')
}

/** A Bash hook runs in a shell started after the previous run of the same
 *  hook environment, like the Bash tool's warm shell: the hook fires around
 *  every tool call, and a cold Git Bash costs ~100 ms on Windows each time.
 *  The script still starts fresh in its own process; stdin carries the input. */
function warmHookShell(shell: ResolvedShell, scriptPath: string, cwd: string, env: NodeJS.ProcessEnv): ChildProcess | null {
  if (shell.kind !== 'bash') return null
  return tryWarmShell('bash-hook', shell.bin, shell.args, env, toPosixShellPath(cwd), toPosixShellPath(scriptPath))
}

export async function executeHook(
  req: HookExecuteRequest,
  fallbackCwd?: string,
  execution: { shellOnly?: boolean; verifiedPluginRoot?: string } = {},
): Promise<HookExecuteResponse['result']> {
  const start = Date.now()
  const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const cwd = resolveHookCwd(req.cwd, fallbackCwd)
  const execForm = req.args !== undefined

  let shell: ResolvedShell | undefined
  if (!execForm) {
    try {
      shell = await resolveHookShell(req.shell)
    } catch (err) {
      return {
        stdout: '', stderr: errorText(err),
        exitCode: 127, outcome: 'error', durationMs: Date.now() - start,
      }
    }
  }

  let command = req.command
  let args = req.args
  const pluginEnv: Record<string, string> = {}
  if (shell?.kind === 'powershell') command = powerShellEnvPlaceholders(command)
  if (req.pluginId) {
    const pluginRoot = execution.verifiedPluginRoot ?? installedPluginPaths().get(req.pluginId)
    if (!pluginRoot || !fs.existsSync(pluginRoot)) {
      return {
        stdout: '', stderr: `Plugin ${req.pluginId} is not installed on the client host`,
        exitCode: 127, outcome: 'error', durationMs: Date.now() - start,
      }
    }
    const options = loadPluginOptions(req.pluginId)
    const dataDir = pluginDataDir(req.pluginId)
    try { fs.mkdirSync(dataDir, { recursive: true }) } catch { /* best effort */ }
    if (!execForm && /\$\{user_config\.[^}]+\}/.test(command)) {
      return {
        stdout: '',
        stderr: 'Shell-form plugin hook commands cannot reference ${user_config.*}; use exec-form args or CLAUDE_PLUGIN_OPTION_<KEY>',
        exitCode: 2,
        outcome: 'error',
        durationMs: Date.now() - start,
      }
    }
    // Exec-form keeps configurable values in argv slots and receives native
    // host paths. Shell-form keeps Claude's documented env placeholders so
    // quoting remains the plugin author's responsibility instead of ours.
    if (execForm) {
      command = substituteUserConfig(command, options)
      args = args?.map(arg => substituteUserConfig(arg, options))
    }
    for (const [key, value] of Object.entries(options)) {
      pluginEnv[`CLAUDE_PLUGIN_OPTION_${key.toUpperCase()}`] = String(value)
    }
    pluginEnv.CLAUDE_PLUGIN_ROOT = shell ? shellPluginEnvValue(pluginRoot, shell) : pluginRoot
    pluginEnv.CLAUDE_PLUGIN_DATA = shell ? shellPluginEnvValue(dataDir, shell) : dataDir
    // Codex also gives them without the prefix. A hook declared for Claude must not
    // see them, on any engine: scripts written for both programs tell Codex by them.
    if (req.engine === 'codex' || !fs.existsSync(path.join(pluginRoot, '.claude-plugin', 'plugin.json'))) {
      pluginEnv.PLUGIN_ROOT = pluginEnv.CLAUDE_PLUGIN_ROOT
      pluginEnv.PLUGIN_DATA = pluginEnv.CLAUDE_PLUGIN_DATA
    }
    const pluginBin = path.join(pluginRoot, 'bin')
    if (fs.existsSync(pluginBin)) pluginEnv.PATH = `${pluginBin}${path.delimiter}${process.env.PATH ?? ''}`
  }
  pluginEnv.CLAUDE_PROJECT_DIR = shell ? shellPluginEnvValue(cwd, shell) : cwd
  const hookEnv: NodeJS.ProcessEnv = { ...process.env, ...(req.env ?? {}), ...pluginEnv, CLAUDE_BRIDGE_HOOK: '1' }
  // A provably simple `node …` Bash hook runs node directly with the
  // environment the shell path gave it (direct-node.ts).
  let direct: { args: string[]; env: NodeJS.ProcessEnv } | undefined
  // Windows only: there Git Bash costs ~50 ms per hook; elsewhere bash starts
  // in a few milliseconds, and a hook killed by a signal gets a message from
  // bash (`Terminated`) that a direct run would not print.
  // KAMIN_HOOK_DIRECT_NODE=0 turns it off, =1 on (tests on other systems).
  const directWanted = process.env.KAMIN_HOOK_DIRECT_NODE === '1' || (process.platform === 'win32' && process.env.KAMIN_HOOK_DIRECT_NODE !== '0')
  const nodeArgs = !execForm && !execution.shellOnly && shell!.kind === 'bash' && directWanted
    ? simpleNodeArgs(req.command)
    : null
  if (nodeArgs) {
    const key = JSON.stringify([warmKey(shell!.bin, shell!.args, hookEnv), cwd])
    const env = capturedEnv(key)
    if (env) direct = { args: nodeArgs, env }
    else captureEnv(key, () => executeHook({ ...req, command: ENV_PROBE_COMMAND, payload: {} }, fallbackCwd, { ...execution, shellOnly: true }))
  }
  if (execForm) {
    const expand = (value: string) => value.replace(/\$\{(CLAUDE_PROJECT_DIR|(?:CLAUDE_)?PLUGIN_(?:ROOT|DATA))\}/g,
      (match, key) => pluginEnv[key] ?? match)
    command = nativeNodeCommand(expand(command))
    args = args?.map(expand)
  } else command = shellNodeShim(shell!) + command

  // The hook reads the directory it really runs in, not a container path.
  const payload = {
    ...localizeHookPayload(req.payload, req.env?.KAMIN_CACHE_DIR ?? process.env.KAMIN_CACHE_DIR),
    cwd,
  }
  let proc: ChildProcess
  let script: ScriptInvocation | undefined
  try {
    // A shell-form command of any length runs from a file: Git Bash cuts
    // long command-line arguments without an error.
    if (!execForm && !direct) script = scriptInvocation(shell!.kind, shell!.args, command)
    const spawnOptions = (env: NodeJS.ProcessEnv) => ({
      cwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'] as ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    })
    proc = direct
      ? spawn(process.execPath, direct.args, spawnOptions(direct.env))
      : execForm
        ? spawn(command, args ?? [], spawnOptions(hookEnv))
        : warmHookShell(shell!, script!.file.path, cwd, hookEnv) ?? spawn(shell!.bin, script!.args, spawnOptions(hookEnv))
  } catch (err) {
    script?.file.dispose()
    return {
      stdout: '', stderr: `spawn failed: ${errorText(err)}`,
      exitCode: 127, outcome: 'error', durationMs: Date.now() - start,
    }
  }
  if (script) {
    proc.once('exit', script.file.dispose)
    proc.once('error', script.file.dispose)
  }
  return collectHookResult(proc, payload, start, timeoutMs)
}
