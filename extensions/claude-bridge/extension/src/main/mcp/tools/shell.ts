import { spawn, type ChildProcess } from 'node:child_process'
import { runForegroundCommand } from './shell-foreground'
import path from 'node:path'
import type { ToolCallContext } from '../executor'
import { getOrCreateSnapshot, wrapCommandWithSnapshot, shouldUseLoginShell } from './shell-snapshot'
import { listEnabledPluginBinDirs } from '../../plugin-helpers'
import { findBashExecutable, findPowerShellExecutable } from '../../utils/command-runtime'
import {
  POWERSHELL_STATUS_TRAILER,
  scriptInvocation,
  writeScriptFile,
  type ScriptFile,
  type ScriptInvocation,
} from '../../utils/script-file'
import { powerShellSingleQuote, toPosixShellPath } from '../../utils/command-runtime'
import { startWarmShell, takeWarmShell, warmKey, type WarmKind } from './warm-shell'
import { POWERSHELL_OUTPUT_SETUP } from './powershell-output'
import { errorResult } from '../tool-result'
import { endProcessTree } from '../../../../../server/src/shared/process-tree'

async function shellEnv(): Promise<NodeJS.ProcessEnv> {
  const binDirs = await listEnabledPluginBinDirs()
  return {
    ...process.env,
    PATH: [...binDirs, process.env.PATH ?? ''].filter(Boolean).join(path.delimiter),
    GIT_EDITOR: 'true',
    CLAUDECODE: '1',
  }
}

export type McpResult = {
  isError?: boolean
  exitCode?: number | null
  content: Array<{ type: string; text: string }>
}

function textResult(text: string): McpResult {
  return { content: [{ type: 'text', text }] }
}

/**
 * Shim functions prepended to every bash command on Windows. Certain CLI
 * tools pop a Windows MessageBox when invoked without a real console window
 * (our spawn of `bash.exe -c …` from the VSIX bridge host has no
 * attached conhost). The modal blocks the entire agent turn until the user
 * clicks OK — useless and scary.
 *
 * Defining a shell function with the same name as the binary takes priority
 * over PATH lookup, so `nvm -v 2>&1 || echo "nvm not found"` resolves to our
 * function (return 127, print to stderr) and the `|| echo` fallback still
 * fires. Add new shims here when other tools show similar modal popups.
 */
const WINDOWS_MODAL_SHIM =
  process.platform === 'win32'
    ? `\
nvm() { echo "[bridge] nvm-windows blocked: shows a modal GUI prompt in non-interactive shells — use fnm, volta, or a direct Node installer" >&2; return 127; }
`
    : ''

/** Track background processes so BashOutput can poll them and KillShell can
 *  terminate them. `stdout`/`stderr` keep the last BG_OUTPUT_CAP characters;
 *  `*Dropped` counts the characters that fell out of that window before it.
 *  `*Cursor` is the absolute character position the model has read up to, so
 *  BashOutput returns only NEW output (native-CLI parity) and reports output
 *  that was dropped before it was read. `command` is kept for the status header. */
interface BackgroundOutput {
  stdout: string
  stderr: string
  stdoutDropped: number
  stderrDropped: number
  exitCode: number | null
  running: boolean
  stdoutCursor: number
  stderrCursor: number
  command: string
  description?: string
  finishedAt?: number
  stopped?: boolean
  hiddenFromCommands?: boolean
  owner?: string
  tabId?: string | null
  startedAt: number
  tool: string
}
const backgroundProcesses = new Map<number, ChildProcess>()
const backgroundOutput = new Map<number, BackgroundOutput>()
let nextBgId = 1

// What the Commands view shows changed: a shell started, ended, was stopped or
// released. The view republishes on these instead of asking every second.
const shellChangeListeners = new Set<(tabId: string | null | undefined) => void>()
export function onLocalShellChange(listener: (tabId: string | null | undefined) => void): () => void {
  shellChangeListeners.add(listener)
  return () => shellChangeListeners.delete(listener)
}
function shellChanged(out: BackgroundOutput): void {
  for (const listener of shellChangeListeners) listener(out.tabId)
}

// Retain the output of at most this many background shells. `backgroundOutput`
// is deliberately kept after a process exits (so BashOutput can read the final
// output), but nothing evicted it — over a long session with many
// run_in_background calls it grew without bound. Evict the oldest FINISHED
// entries once over the cap (never evict a still-running shell).
const MAX_BG_RETAINED = 100
/** At most this many background shells run at once; past it a start is refused. */
export const MAX_BG_RUNNING = 32
/** A finished shell's output stays readable this long, then it is released. */
export const BG_FINISHED_RETAIN_MS = 30 * 60_000
function evictOldBackgroundOutput(): void {
  if (backgroundOutput.size <= MAX_BG_RETAINED) return
  for (const [id, out] of backgroundOutput) {
    if (backgroundOutput.size <= MAX_BG_RETAINED) break
    if (!out.running) {
      backgroundOutput.delete(id)
      shellChanged(out)
    }
  }
}

/**
 * Find bash executable — matches CLI's Windows policy:
 * 1. Check CLAUDE_CODE_GIT_BASH_PATH env var
 * 2. Find git in PATH → derive bash.exe location
 * 3. Check standard system/user Git for Windows locations
 * 4. Error if not found (never launch System32 bash.exe / WSL by accident)
 *
 * CLI ALWAYS uses bash on Windows. No PowerShell, no cmd.
 */
let cachedBash: string | null = null
let bashLookupInFlight: Promise<string> | null = null

async function findBashAsync(): Promise<string> {
  if (cachedBash) return cachedBash
  if (bashLookupInFlight) return bashLookupInFlight

  bashLookupInFlight = (async () => {
    cachedBash = await findBashExecutable()
    return cachedBash
  })()
  return bashLookupInFlight
}

/**
 * Caller execution duration, independently capped by the server's task deadline.
 */
function shellTimeout(input: Record<string, unknown>, context?: ToolCallContext): number {
  const requested = typeof input.timeout === 'number' && Number.isFinite(input.timeout)
    ? Math.max(1, Math.min(input.timeout, 1_800_000))
    : 1_500_000
  return typeof context?.taskDeadlineMs === 'number' && Number.isFinite(context.taskDeadlineMs)
    ? Math.max(1, Math.min(requested, context.taskDeadlineMs - Date.now()))
    : requested
}

/** Flags of native Claude Code's PowerShell tool (2.1.177): no profile, no
 *  prompts, and the execution policy bypassed unless the user opts out with
 *  CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY. Loading the profile cost
 *  ~100 ms per call and made results depend on the user's profile. */
/** Takes a pre-started shell for this call (null: start cold) and starts the
 *  one for the next call. `KAMIN_WARM_SHELL=0` turns the pool off. */
function warmShell(
  kind: WarmKind,
  shell: string,
  flags: string[],
  env: NodeJS.ProcessEnv,
  cwd: string | undefined,
  scriptPath: string,
): () => ChildProcess | null {
  return () => {
    if (process.env.KAMIN_WARM_SHELL === '0') return null
    const child = takeWarmShell(warmKey(shell, flags, env), shell, flags, kind, env)
    if (!child) return null
    const folder = cwd ?? process.cwd()
    return kind === 'bash'
      ? startWarmShell(child, toPosixShellPath(folder), toPosixShellPath(scriptPath))
      : startWarmShell(child, folder, scriptPath)
  }
}

/**
 * PowerShell writes every output line to a redirected stdout with its own
 * flush: `1..100000` took 70 s or more where formatting it takes about 2 s.
 * The runner gives stdout one buffered writer (host output such as Write-Host
 * goes through it too, so the order is kept) and pipes the command's output
 * through a single `Out-String -Stream`, so tables keep one header. It flushes
 * at the first line after a pause, every 50 ms while output streams, at the
 * end, and when PowerShell exits, so live output stays live. The command runs
 * through Invoke-Expression in the global scope as before, so `exit`,
 * `$LASTEXITCODE` and the final-status exit code are unchanged.
 */
export function bufferedOutputRunner(commandFile: string): string {
  return (
    POWERSHELL_OUTPUT_SETUP +
    '$__kaminFlushed = [System.Diagnostics.Stopwatch]::StartNew(); $__kaminIdle = [System.Diagnostics.Stopwatch]::StartNew(); ' +
    // No catch: an uncaught error reaches the host and keeps its native view.
    `try { Invoke-Expression ([System.IO.File]::ReadAllText(${powerShellSingleQuote(commandFile)})) | ` +
    'Microsoft.PowerShell.Utility\\Out-String -Stream | Microsoft.PowerShell.Core\\ForEach-Object { $__kaminOut.WriteLine($_); ' +
    'if ($__kaminIdle.ElapsedMilliseconds -ge 2 -or $__kaminFlushed.ElapsedMilliseconds -ge 50) { $__kaminOut.Flush(); $__kaminFlushed.Restart() }; ' +
    '$__kaminIdle.Restart() } } finally { $__kaminOut.Flush() }'
  )
}

export function powerShellFlags(env: NodeJS.ProcessEnv): string[] {
  const flags = ['-NoLogo', '-NoProfile', '-NonInteractive']
  const respect = env.CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY
  if (!respect || ['0', 'false', 'no', 'off'].includes(respect.toLowerCase())) flags.push('-ExecutionPolicy', 'Bypass')
  return [...flags, '-Command']
}

export async function powerShellExecute(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const command = input.command as string
  if (!command) return errorResult('command is required')

  // Default raised to 25 min (was 9 min) because users hit it with legit
  // long commands like `npm install` / `podman build` / test suites that
  // legitimately run for many minutes. Cap matches HEAVY_TOOL_TIMEOUT_MS
  // and BASH_MAX_TIMEOUT_MS so we don't get cut off by either layer.
  const timeout = shellTimeout(input, context)

  let pwshPath: string
  try {
    pwshPath = await resolvePowerShell()
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err))
  }
  const env = await shellEnv()
  if (context?.signal?.aborted) return errorResult('Command cancelled')
  // Both Windows PowerShell 5.1 and pwsh must write UTF-8 to our pipes.
  // Console encoding also controls native programs (cmd/git); $OutputEncoding
  // controls PowerShell pipelines into them. Keep the user's command last and
  // in the same scope so exit, $LASTEXITCODE and error handling retain their meaning.
  // PowerShell 7 colours its own output (the error view, tables) when an
  // inherited TERM names a colour terminal; the result goes to a pipe, so it
  // is always plain text. Windows PowerShell 5.1 has no $PSStyle and no colour.
  const encoding =
    '[Console]::OutputEncoding = $OutputEncoding = New-Object System.Text.UTF8Encoding $false; ' +
    "if ($null -ne $PSStyle) { $PSStyle.OutputRendering = 'PlainText' };"
  const background = input.run_in_background === true && context?.taskDeadlineMs === undefined
  let commandFile: ScriptFile | undefined
  let script: ScriptInvocation
  try {
    if (!background) {
      commandFile = writeScriptFile(command + POWERSHELL_STATUS_TRAILER, '.ps1')
      script = scriptInvocation('powershell', powerShellFlags(process.env), encoding + ' ' + bufferedOutputRunner(commandFile.path))
    } else {
      script = scriptInvocation('powershell', powerShellFlags(process.env), encoding + '\n' + command)
    }
  } catch (err) {
    commandFile?.dispose()
    return errorResult(`Cannot write the command script: ${err instanceof Error ? err.message : String(err)}`)
  }
  const flags = script.args.slice(0, -1)
  if (background) {
    return runBackgroundCommand(
      script.loader,
      pwshPath,
      String(input.description ?? ''),
      flags,
      env,
      context,
      'PowerShell',
      command,
      script.file.dispose,
    )
  }
  try {
    return await runForegroundCommand(
      script.loader,
      pwshPath,
      timeout,
      flags,
      env,
      context?.signal,
      context?.onOutput,
      context?.cwd,
      warmShell('powershell', pwshPath, flags, env, context?.cwd, script.file.path),
      'PowerShell',
    )
  } finally {
    script.file.dispose()
    commandFile?.dispose()
  }
}

export async function bashExecute(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const command = input.command as string
  if (!command) return errorResult('command is required')

  // Default raised to 25 min (was 9 min) because users hit it with legit
  // long commands like `npm install` / `podman build` / test suites that
  // legitimately run for many minutes. Cap matches HEAVY_TOOL_TIMEOUT_MS
  // and BASH_MAX_TIMEOUT_MS so we don't get cut off by either layer.
  const timeout = shellTimeout(input, context)
  const runInBackground = input.run_in_background === true && context?.taskDeadlineMs === undefined
  const description = (input.description as string) || ''

  let shell: string
  try {
    shell = await findBashAsync()
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err))
  }

  // Shell snapshot — captured lazily on first call. Gives subsequent bash
  // invocations access to user aliases, functions, PATH tweaks from
  // `.profile` / `.bashrc`. If capture failed (unusual managed shells,
  // no `-i` support), fall back to a login shell flag so profile init
  // still runs, at the cost of re-sourcing per call.
  const snapshot = await getOrCreateSnapshot(shell)
  // A foreground command writes stderr into stdout, so the two keep their
  // order in one stream as in the native Bash tool; on the command's own line,
  // so its line numbers do not move.
  const merge = runInBackground ? '' : 'exec 2>&1; '
  const wrapped = wrapCommandWithSnapshot(WINDOWS_MODAL_SHIM + merge + command, snapshot)
  const shellFlags = shouldUseLoginShell(snapshot) ? ['-lc'] : ['-c']
  const env = await shellEnv()
  if (context?.signal?.aborted) return errorResult('Command cancelled')
  let script: ScriptInvocation
  try {
    script = scriptInvocation('bash', shellFlags, wrapped)
  } catch (err) {
    return errorResult(`Cannot write the command script: ${err instanceof Error ? err.message : String(err)}`)
  }

  if (runInBackground) {
    return runBackgroundCommand(
      script.loader,
      shell,
      description,
      shellFlags,
      env,
      context,
      'Bash',
      command,
      script.file.dispose,
    )
  }

  try {
    return await runForegroundCommand(
      script.loader,
      shell,
      timeout,
      shellFlags,
      env,
      context?.signal,
      context?.onOutput,
      context?.cwd,
      warmShell('bash', shell, shellFlags, env, context?.cwd, script.file.path),
      'Bash',
    )
  } finally {
    script.file.dispose()
  }
}

const BG_OUTPUT_CAP = 100 * 1024

/** Appends decoded text to a stream's tail window and returns the new window
 *  and how many leading characters fell out of it. Never starts the window
 *  inside a surrogate pair. */
export function appendTail(window: string, chunk: string, cap = BG_OUTPUT_CAP): { text: string; dropped: number } {
  const text = window + chunk
  if (text.length <= cap) return { text, dropped: 0 }
  let cut = text.length - cap
  const first = text.charCodeAt(cut)
  if (first >= 0xdc00 && first <= 0xdfff) cut++
  return { text: text.slice(cut), dropped: cut }
}

/** Output written after `cursor`, and how much of it was dropped unread. */
function unread(text: string, dropped: number, cursor: number): { fresh: string; lost: number } {
  return { fresh: text.slice(Math.max(0, cursor - dropped)), lost: Math.max(0, dropped - cursor) }
}

function runBackgroundCommand(
  command: string,
  shell: string,
  description: string,
  shellFlags: string[] = ['-c'],
  env: NodeJS.ProcessEnv = process.env,
  context?: ToolCallContext,
  tool = 'Bash',
  displayCommand = command,
  onExit: () => void = () => {},
): McpResult {
  // Async shell/plugin initialization can complete after terminal shutdown.
  if (context?.signal?.aborted) {
    onExit()
    return errorResult('Command cancelled')
  }
  evictOldBackgroundOutput()
  if (backgroundProcesses.size >= MAX_BG_RUNNING) {
    onExit()
    return errorResult(
      ` background shells are already running. Stop one with KillShell (or wait for one to finish) before starting another.`,
    )
  }
  const bgId = nextBgId++

  let child: ChildProcess
  try {
    child = spawnBackground(shell, [...shellFlags, command], tool, env, context)
  } catch (err) {
    onExit()
    return errorResult(`Failed to execute command: ${err instanceof Error ? err.message : String(err)}`)
  }
  child.once('error', onExit)
  child.once('exit', onExit)
  if (!child.pid) {
    // No process came of it (the error event follows): never report it as started.
    onExit()
    try { child.kill() } catch { /* nothing to stop */ }
    return errorResult(`The background command did not start: the shell () produced no process.`)
  }
  return registerBackground(child, bgId, description, context, tool, displayCommand)
}

function spawnBackground(
  shell: string,
  argv: string[],
  tool: string,
  env: NodeJS.ProcessEnv,
  context?: ToolCallContext,
): ChildProcess {
  return spawn(shell, argv, {
    stdio: ['ignore', 'pipe', 'pipe'],
    // Windows PowerShell exits without executing -Command when started with
    // DETACHED_PROCESS. Keep its console hidden without detaching it.
    detached: tool !== 'PowerShell' || process.platform !== 'win32',
    // Suppress any child-console window flashing on Windows. Modal dialogs
    // from misbehaving tools like nvm-windows are handled separately via
    // WINDOWS_MODAL_SHIM — `windowsHide` only covers console windows.
    windowsHide: true,
    // Match CLI: GIT_EDITOR=true silences interactive git editor prompts
    // (commit without -m, merge w/o --no-edit). CLAUDECODE=1 is a marker
    // some plugin-provided scripts check for to adjust behaviour.
    env,
    cwd: context?.cwd,
  })
}

function registerBackground(
  child: ChildProcess,
  bgId: number,
  description: string,
  context: ToolCallContext | undefined,
  tool: string,
  displayCommand: string,
): McpResult {
  if (child.pid) {
    backgroundProcesses.set(bgId, child)
    const output: BackgroundOutput = {
      stdout: '',
      stderr: '',
      stdoutDropped: 0,
      stderrDropped: 0,
      exitCode: null,
      running: true,
      stdoutCursor: 0,
      stderrCursor: 0,
      command: displayCommand,
      description: description.slice(0, 1024),
      owner: context?.shellOwner,
      tabId: context?.tabId,
      startedAt: Date.now(),
      tool,
    }
    backgroundOutput.set(bgId, output)
    shellChanged(output)

    // Decoded across chunk boundaries, so a split multi-byte character and
    // the cut at the window start never produce U+FFFD.
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      const next = appendTail(output.stdout, chunk)
      output.stdout = next.text
      output.stdoutDropped += next.dropped
    })

    child.stderr?.on('data', (chunk: string) => {
      const next = appendTail(output.stderr, chunk)
      output.stderr = next.text
      output.stderrDropped += next.dropped
    })

    child.on('exit', (code) => {
      output.exitCode = code
      output.running = false
      output.finishedAt = Date.now()
      backgroundProcesses.delete(bgId)
      // Read later with BashOutput, then released without waiting for a new start.
      const release = setTimeout(() => {
        if (backgroundOutput.get(bgId) !== output) return
        backgroundOutput.delete(bgId)
        shellChanged(output)
      }, BG_FINISHED_RETAIN_MS)
      release.unref?.()
      evictOldBackgroundOutput()
      shellChanged(output)
    })

    child.unref()
  }

  return textResult(
    `Background process started (bash_id: ${bgId}, pid: ${child.pid}).\n` +
      (description ? `Description: ${description}\n` : '') +
      `The command is running in the background. Read its output with BashOutput ` +
      `(bash_id: ${bgId}) and stop it with KillShell.`,
  )
}

const BASH_ID_REQUIRED =
  'bash_id is required: the numeric id from a legacy run_in_background result. For a background command that returned an MCP task, pass the MCP task id (a UUID such as 56ad45d4-ce5a-…), not the short task name the CLI shows.'

/** The numeric legacy shell id of a BashOutput/KillShell call, or null. Only a
 *  whole number counts: `parseInt` read the leading digit of a task id such as
 *  "7fc6…" as shell 7, so KillShell could stop an unrelated shell. */
function backgroundShellId(input: Record<string, unknown>): number | null {
  const raw = input.bash_id ?? input.shell_id ?? input.id
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw >= 0 ? raw : null
  const text = typeof raw === 'string' ? raw.trim() : ''
  return /^\d{1,15}$/.test(text) ? Number(text) : null
}

/** BashOutput — return output produced since the last read (per-stream cursor,
 *  native-CLI parity) plus the shell's live status. `filter` (optional regex)
 *  keeps only stdout lines that match. */
export async function readBackgroundOutput(input: Record<string, unknown>): Promise<McpResult> {
  const bgId = backgroundShellId(input)
  if (bgId === null) return errorResult(BASH_ID_REQUIRED)
  const out = backgroundOutput.get(bgId)
  if (!out) return errorResult(`No background shell with bash_id ${bgId} (it may have been evicted).`)

  // Cursors are absolute: the window shifts once output passes the cap, and a
  // window-relative cursor then hid every later line from the model.
  const stdoutPart = unread(out.stdout, out.stdoutDropped, out.stdoutCursor)
  const stderrPart = unread(out.stderr, out.stderrDropped, out.stderrCursor)
  let newStdout = stdoutPart.fresh
  const newStderr = stderrPart.fresh
  out.stdoutCursor = out.stdoutDropped + out.stdout.length
  out.stderrCursor = out.stderrDropped + out.stderr.length

  const filter = typeof input.filter === 'string' ? input.filter : null
  if (filter && newStdout) {
    try {
      const re = new RegExp(filter)
      newStdout = newStdout
        .split('\n')
        .filter((l) => re.test(l))
        .join('\n')
    } catch {
      /* invalid regex — return unfiltered */
    }
  }

  const status = out.running ? 'running' : `exited (code ${out.exitCode ?? 'unknown'})`
  const parts = [`Status: ${status}`]
  const lostNote = (stream: string, lost: number): string =>
    `\n[${lost} characters of ${stream} were dropped before this read: only the last ${BG_OUTPUT_CAP} are kept]`
  if (stdoutPart.lost) parts.push(lostNote('stdout', stdoutPart.lost))
  if (stderrPart.lost) parts.push(lostNote('stderr', stderrPart.lost))
  if (newStdout) parts.push(`\n<stdout>\n${newStdout}\n</stdout>`)
  if (newStderr) parts.push(`\n<stderr>\n${newStderr}\n</stderr>`)
  if (!newStdout && !newStderr) parts.push(out.running ? '\n(no new output yet)' : '\n(no more output)')
  return textResult(parts.join(''))
}

/** KillShell — terminate a background shell by bash_id. */
export async function killBackgroundShell(input: Record<string, unknown>): Promise<McpResult> {
  const bgId = backgroundShellId(input)
  if (bgId === null) return errorResult(BASH_ID_REQUIRED)
  const child = backgroundProcesses.get(bgId)
  const out = backgroundOutput.get(bgId)
  if (!child && !out) return errorResult(`No background shell with bash_id ${bgId}.`)
  if (!child || child.killed || (out && !out.running)) {
    return textResult(`Background shell ${bgId} already exited (code ${out?.exitCode ?? 'unknown'}).`)
  }
  try {
    // detached:true spawns the child in its own process group (negative pid) so
    // killing the group takes down grandchildren too (dev servers spawn workers).
    if (typeof child.pid === 'number' && process.platform !== 'win32') {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {
        child.kill('SIGTERM')
      }
    } else {
      // Windows has no group signal: the shared tree end stops the shell and
      // what it started (a dev server's workers), bounded without WMI.
      void endProcessTree(child)
    }
  } catch (e) {
    return errorResult(`Failed to kill shell ${bgId}: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (out) {
    out.stopped = true
    shellChanged(out)
  }
  return textResult(`Killed background shell ${bgId}.`)
}

let cachedPwsh: string | null = null
let pwshLookupInFlight: Promise<string> | null = null

async function resolvePowerShell(): Promise<string> {
  if (cachedPwsh) return cachedPwsh
  if (pwshLookupInFlight) return pwshLookupInFlight
  pwshLookupInFlight = (async () => {
    cachedPwsh = await findPowerShellExecutable()
    return cachedPwsh
  })()
  return pwshLookupInFlight
}

/** Read-only UI snapshot: does not advance the model's BashOutput cursors. */
export function backgroundShellSnapshot(
  tabId: string,
  owner?: string,
): import('../../../shared/commands').ShellSnapshot[] {
  return snapshotBackgroundOutput([...backgroundOutput].filter(([, out]) => out.tabId === tabId && out.owner === owner))
}

/** The local UI owns all shells in its tab, including ones from an older server session. */
export function localBackgroundShellSnapshot(tabId: string): import('../../../shared/commands').ShellSnapshot[] {
  return snapshotBackgroundOutput([...backgroundOutput].filter(([, out]) => out.tabId === tabId))
}

function snapshotBackgroundOutput(
  entries: Array<[number, BackgroundOutput]>,
): import('../../../shared/commands').ShellSnapshot[] {
  return entries.slice(-100).map(([id, out]) => ({
    id: `shell:${id}`,
    tool: out.tool,
    command: out.command,
    description: out.description,
    finishedAt: out.finishedAt,
    exitCode: out.exitCode,
    stopped: out.stopped,
    hiddenFromCommands: out.hiddenFromCommands,
    startedAt: out.startedAt,
    running: out.running,
    output: (out.stdout + (out.stderr ? '\n--- stderr ---\n' + out.stderr : '')).slice(-16384),
  }))
}
export function clearLocalCompletedShells(tabId: string): void {
  for (const out of backgroundOutput.values()) {
    if (out.tabId === tabId && !out.running) out.hiddenFromCommands = true
  }
}

export async function stopLocalBackgroundShell(tabId: string, id: string): Promise<void> {
  if (!/^shell:[0-9]+$/.test(id)) return
  const out = backgroundOutput.get(Number(id.slice(6)))
  if (out?.tabId !== tabId) return
  await killBackgroundShell({ bash_id: Number(id.slice(6)) })
}

/** Terminal host cleanup only. Do not change reconnect or ordinary KillShell. */
export function disposeBackgroundShells(tabId: string): void {
  for (const [id, out] of backgroundOutput) {
    if (out.tabId !== tabId || !out.running) continue
    const child = backgroundProcesses.get(id)
    if (!child?.pid) continue
    out.stopped = true
    shellChanged(out)
    void endProcessTree(child)
  }
}
export async function stopBackgroundShellForOwner(tabId: string, owner: string | undefined, id: string): Promise<void> {
  if (!/^shell:[0-9]+$/.test(id)) return
  const out = backgroundOutput.get(Number(id.slice(6)))
  if (out?.tabId !== tabId || out.owner !== owner) return
  await stopLocalBackgroundShell(tabId, id)
}
