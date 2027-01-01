// The background shells of this host: started, watched and kept for reading.
import type { ChildProcess } from 'node:child_process'
import type { ToolCallContext } from '../executor'
import { errorResult, textResult } from '../tool-result'
import { OutputTail, type BackgroundOutput } from './shell-output-tail'
import type { McpResult } from './shell-result'
import { afterBackgroundDrain, spawnBackground } from './shell-stop'
import { errorText } from '@kamin/bridge-contracts/error-text'

export const backgroundProcesses = new Map<number, ChildProcess>()
export const backgroundOutput = new Map<number, BackgroundOutput>()
let nextBgId = 1

// What the Commands view shows changed: a shell started, ended, was stopped or
// released. The view republishes on these instead of asking every second.
const shellChangeListeners = new Set<(tabId: string | null | undefined) => void>()
export function onLocalShellChange(listener: (tabId: string | null | undefined) => void): () => void {
  shellChangeListeners.add(listener)
  return () => shellChangeListeners.delete(listener)
}
export function shellChanged(out: BackgroundOutput): void {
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

export const BG_OUTPUT_CAP = 100 * 1024

export function runBackgroundCommand(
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
    return errorResult(`Failed to execute command: ${errorText(err)}`)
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
