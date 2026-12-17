import { shellStatus } from '@kamin/bridge-contracts/commands'
import { shellTimeoutMs } from '@kamin/bridge-contracts/shell-limits'
import { BASH_ID_REQUIRED, backgroundShellId } from '@kamin/bridge-host/main/mcp/tools/shell-background-id'
import type { ChildProcess } from 'node:child_process'
import { OutputTail, shellPreview, type BackgroundOutput } from '@kamin/bridge-host/main/mcp/tools/shell-output-tail'
import { runForegroundCommand } from './shell-foreground'
import path from 'node:path'
import type { ToolCallContext } from '../executor'
import { getOrCreateSnapshot, wrapCommandWithSnapshot, shouldUseLoginShell } from '@kamin/bridge-host/main/mcp/tools/shell-snapshot'
import { listEnabledPluginBinDirs } from '@kamin/bridge-host/main/plugin-helpers'
import { findBashExecutable, findPowerShellExecutable, toPosixShellPath } from '@kamin/bridge-host/main/utils/command-runtime'
import { scriptInvocation, type ScriptInvocation } from '@kamin/bridge-host/main/utils/script-file'
import { powerShellStandby, tryWarmShell } from '@kamin/bridge-host/main/mcp/tools/warm-shell'
import { bufferedOutputRunner, POWERSHELL_ENCODING } from '@kamin/bridge-host/main/mcp/tools/powershell-output'
import { errorResult, textResult } from '@kamin/bridge-host/main/mcp/tool-result'
import { afterBackgroundDrain, disposeBackgroundProcess, spawnBackground, stopBackgroundProcess } from '@kamin/bridge-host/main/mcp/tools/shell-stop'
async function shellEnv(): Promise<NodeJS.ProcessEnv> {
  const binDirs = await listEnabledPluginBinDirs()
  return {
    ...process.env,
    PATH: [...binDirs, process.env.PATH ?? ''].filter(Boolean).join(path.delimiter),
    GIT_EDITOR: 'true',
    CLAUDECODE: '1',
  }
}

export type McpResult = ReturnType<typeof textResult> & { exitCode?: number | null; cancelled?: boolean }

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

// Keep finished output for BashOutput, evicting the oldest finished shell first.
const MAX_BG_RETAINED = 100
/** At most this many background shells run at once; past it a start is refused. */
export const MAX_BG_RUNNING = 32
/** A finished shell's output stays readable this long, then it is released. */
export const BG_FINISHED_RETAIN_MS = 30 * 60_000
const finished = new Set<number>()
// A descendant may outlive the history entry. Never pin its buffers via the pipes.
const appendOutput = (id: number, stream: 'stdout' | 'stderr') =>
  (chunk: string) => backgroundOutput.get(id)?.[stream].push(chunk)
const lateClose = (id: number) => () => {
  const out = backgroundOutput.get(id)
  if (out) { out.pipesOpen = false; shellChanged(out) }
}
function releaseOutput(id: number): void {
  const out = backgroundOutput.get(id)
  if (!out || !finished.delete(id)) return
  clearTimeout(out.release)
  backgroundOutput.delete(id)
  shellChanged(out)
}
const expiredTask = () => errorResult('Task deadline expired before command execution.')
/** Flags of native Claude Code's PowerShell tool (2.1.177): no profile, no
 *  prompts, and the execution policy bypassed unless the user opts out with
 *  CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY. Loading the profile cost
 *  ~100 ms per call and made results depend on the user's profile. */
export function powerShellFlags(env: NodeJS.ProcessEnv): string[] {
  const flags = ['-NoLogo', '-NoProfile', '-NonInteractive']
  const respect = env.CLAUDE_CODE_POWERSHELL_RESPECT_EXECUTION_POLICY
  if (!respect || ['0', 'false', 'no', 'off'].includes(respect.toLowerCase())) flags.push('-ExecutionPolicy', 'Bypass')
  return [...flags, '-Command']
}

export async function powerShellExecute(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const command = input.command as string
  if (!command) return errorResult('command is required')

  if (!shellTimeoutMs(input.timeout, context?.taskDeadlineMs)) return expiredTask()

  let pwshPath: string
  try {
    pwshPath = await findPowerShellExecutable()
  } catch (err) {
    return errorResult(err instanceof Error ? err.message : String(err))
  }
  const env = await shellEnv()
  if (context?.signal?.aborted) return { ...errorResult('Command cancelled'), cancelled: true }
  const background = input.run_in_background === true && context?.taskDeadlineMs === undefined
  let script: ScriptInvocation
  try {
    const source = background ? POWERSHELL_ENCODING + '\n' + command : command
    script = scriptInvocation('powershell', powerShellFlags(process.env), source)
  } catch (err) {
    return errorResult(`Cannot write the command script: ${err instanceof Error ? err.message : String(err)}`)
  }
  const flags = script.args.slice(0, -1)
  const standby = powerShellStandby(pwshPath, flags, env, context?.cwd, script.file.path)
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
    const timeout = shellTimeoutMs(input.timeout, context?.taskDeadlineMs)
    if (!timeout) return expiredTask()
    return await runForegroundCommand(
      bufferedOutputRunner(script.loader),
      pwshPath,
      timeout,
      flags,
      env,
      context?.signal,
      context?.onOutput,
      context?.cwd,
      standby.take,
      'PowerShell',
    )
  } finally {
    standby.finish()
    script.file.dispose()
  }
}

export async function bashExecute(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const command = input.command as string
  if (!command) return errorResult('command is required')

  if (!shellTimeoutMs(input.timeout, context?.taskDeadlineMs)) return expiredTask()
  const runInBackground = input.run_in_background === true && context?.taskDeadlineMs === undefined
  const description = (input.description as string) || ''

  let shell: string
  try {
    shell = await findBashExecutable()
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
  if (context?.signal?.aborted) return { ...errorResult('Command cancelled'), cancelled: true }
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
    const timeout = shellTimeoutMs(input.timeout, context?.taskDeadlineMs)
    if (!timeout) return expiredTask()
    return await runForegroundCommand(
      script.loader,
      shell,
      timeout,
      shellFlags,
      env,
      context?.signal,
      context?.onOutput,
      context?.cwd,
      () => tryWarmShell(
        'bash', shell, shellFlags, env, toPosixShellPath(context?.cwd ?? process.cwd()), toPosixShellPath(script.file.path),
      ),
      'Bash',
    )
  } finally {
    script.file.dispose()
  }
}

const BG_OUTPUT_CAP = 100 * 1024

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
    return { ...errorResult('Command cancelled'), cancelled: true }
  }
  if (backgroundProcesses.size >= MAX_BG_RUNNING) {
    onExit()
    return errorResult(
      `${MAX_BG_RUNNING} background shells are already running. Stop one with KillShell (or wait for one to finish) before starting another.`,
    )
  }
  const bgId = nextBgId++

  let child: ChildProcess
  try {
    child = spawnBackground(shell, [...shellFlags, command], tool, env, context?.cwd)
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
    return errorResult(`${tool} did not start a background process.`)
  }
  return registerBackground(child, bgId, description, context, tool, displayCommand)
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
      stdout: new OutputTail(BG_OUTPUT_CAP),
      stderr: new OutputTail(BG_OUTPUT_CAP),
      exitCode: null,
      running: true,
      command: displayCommand,
      description: description.slice(0, 1024),
      owner: context?.shellOwner,
      tabId: context?.tabId,
      startedAt: Date.now(),
      tool,
    }
    backgroundOutput.set(bgId, output)
    if (backgroundOutput.size > MAX_BG_RETAINED) releaseOutput(finished.values().next().value!)
    shellChanged(output)

    // Decoded across chunk boundaries, so a split multi-byte character and
    // the cut at the window start never produce U+FFFD.
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', appendOutput(bgId, 'stdout'))
    child.stderr?.on('data', appendOutput(bgId, 'stderr'))

    child.once('exit', (code, signal) => afterBackgroundDrain(child, closed => {
      if (!closed) { output.pipesOpen = true; child.once('close', lateClose(bgId)) }
      output.exitSignal = signal ?? undefined
      output.exitCode = code
      output.running = false
      output.finishedAt = Date.now()
      backgroundProcesses.delete(bgId)
      finished.add(bgId)
      output.release = setTimeout(releaseOutput, BG_FINISHED_RETAIN_MS, bgId)
      output.release.unref?.()
      shellChanged(output)
    }))

    child.unref()
  }

  return textResult(
    `Background process started (bash_id: ${bgId}, pid: ${child.pid}).\n` +
      (description ? `Description: ${description}\n` : '') +
      `The command is running in the background. Read its output with BashOutput ` +
      `(bash_id: ${bgId}) and stop it with KillShell.`,
  )
}

// Only trusted runtime metadata identifies the session that owns the cursor.
function ownedOutput(id: number, context?: ToolCallContext): BackgroundOutput | undefined {
  const out = backgroundOutput.get(id)
  return out && (out.tabId ?? null) === (context?.tabId ?? null) && out.owner === context?.shellOwner ? out : undefined
}

/** BashOutput — return output produced since the last read (per-stream cursor,
 *  native-CLI parity) plus the shell's live status. `filter` (optional regex)
 *  keeps only stdout lines that match. */
export async function readBackgroundOutput(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const bgId = backgroundShellId(input)
  if (bgId === null) return errorResult(BASH_ID_REQUIRED)
  const out = ownedOutput(bgId, context)
  if (!out) return errorResult(`No background shell with bash_id ${bgId} (it may have been evicted).`)

  const stdoutPart = out.stdout.read()
  const stderrPart = out.stderr.read()
  let newStdout = stdoutPart.fresh
  const newStderr = stderrPart.fresh

  const filter = typeof input.filter === 'string' ? input.filter : null
  if (filter && newStdout) {
    try {
      const re = new RegExp(filter)
      newStdout = newStdout.split('\n').filter((line) => re.test(line)).join('\n')
    } catch {
      /* invalid regex — return unfiltered */
    }
  }

  const parts = [`Status: ${shellStatus(out)}`]
  if (out.pipesOpen) parts.push('\nOutput pipes stayed open after exit. A descendant may still be running.')
  const lostNote = (stream: string, lost: number): string =>
    `\n[${lost} characters of ${stream} were dropped before this read: only the last ${BG_OUTPUT_CAP} are kept]`
  if (stdoutPart.lost) parts.push(lostNote('stdout', stdoutPart.lost))
  if (stderrPart.lost) parts.push(lostNote('stderr', stderrPart.lost))
  if (newStdout) parts.push(`\n<stdout>\n${newStdout}\n</stdout>`)
  if (newStderr) parts.push(`\n<stderr>\n${newStderr}\n</stderr>`)
  if (!newStdout && !newStderr) parts.push(out.running || out.pipesOpen ? '\n(no new output yet)' : '\n(no more output)')
  return textResult(parts.join(''))
}

/** KillShell — terminate a background shell by bash_id. */
export async function killBackgroundShell(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const bgId = backgroundShellId(input)
  if (bgId === null) return errorResult(BASH_ID_REQUIRED)
  const child = backgroundProcesses.get(bgId)
  const out = ownedOutput(bgId, context)
  if (!out) return errorResult(`No background shell with bash_id ${bgId}.`)
  if (!child || !out.running) return textResult(`Background shell ${bgId} already ${shellStatus(out)}.`)
  out.stopped = true
  shellChanged(out)
  try {
    await stopBackgroundProcess(child)
  } catch (e) {
    out.stopped = false
    shellChanged(out)
    return errorResult(`Failed to kill shell ${bgId}: ${e instanceof Error ? e.message : String(e)}`)
  }
  return textResult(`Killed background shell ${bgId}.`)
}

/** Read-only UI snapshot: does not advance the model's BashOutput cursors. */
export function backgroundShellSnapshot(
  tabId: string,
  owner?: string,
): import('@kamin/bridge-host/shared/commands').ShellSnapshot[] {
  return snapshotBackgroundOutput([...backgroundOutput].filter(([, out]) => out.tabId === tabId && out.owner === owner))
}

/** The local UI owns all shells in its tab, including ones from an older server session. */
export function localBackgroundShellSnapshot(tabId: string, includeOutput = true, shellId?: string): import('@kamin/bridge-host/shared/commands').ShellSnapshot[] {
  if (shellId !== undefined) {
    const id = Number(shellId.slice(6))
    const out = backgroundOutput.get(id)
    if (!out || out.tabId !== tabId || shellId !== `shell:${id}`) return []
    return snapshotBackgroundOutput([[id, out]], includeOutput)
  }
  return snapshotBackgroundOutput([...backgroundOutput].filter(([, out]) => out.tabId === tabId), includeOutput)
}

function snapshotBackgroundOutput(
  entries: Array<[number, BackgroundOutput]>, includeOutput = true,
): import('@kamin/bridge-host/shared/commands').ShellSnapshot[] {
  return entries.slice(-100).map(([id, out]) => ({
    id: `shell:${id}`,
    tool: out.tool,
    command: out.command,
    description: out.description,
    finishedAt: out.finishedAt,
    exitCode: out.exitCode,
    exitSignal: out.exitSignal,
    stopped: out.stopped,
    ...(out.pipesOpen ? { pipesOpen: true } : {}),
    hiddenFromCommands: out.hiddenFromCommands,
    startedAt: out.startedAt,
    running: out.running,
    output: includeOutput ? shellPreview(out.stdout, out.stderr) : '',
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
  await killBackgroundShell({ bash_id: Number(id.slice(6)) }, { tabId, shellOwner: out.owner })
}

/** Terminal host cleanup only. Do not change reconnect or ordinary KillShell. */
export function disposeBackgroundShells(tabId: string): void {
  for (const [id, out] of backgroundOutput) {
    if (out.tabId !== tabId || !out.running) continue
    const child = backgroundProcesses.get(id)
    if (!child?.pid) continue
    out.stopped = true
    shellChanged(out)
    disposeBackgroundProcess(child)
  }
}
export async function stopBackgroundShellForOwner(tabId: string, owner: string | undefined, id: string): Promise<void> {
  if (!/^shell:[0-9]+$/.test(id)) return
  const out = backgroundOutput.get(Number(id.slice(6)))
  if (out?.tabId !== tabId || out.owner !== owner) return
  await stopLocalBackgroundShell(tabId, id)
}
