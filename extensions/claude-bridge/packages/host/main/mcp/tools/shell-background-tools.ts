import { shellStatus } from '@kamin/bridge-contracts/commands'
import type { ToolCallContext } from '../executor'
import { errorResult, textResult } from '../tool-result'
import { filterLines } from './output-filter'
import { backgroundOutput, backgroundProcesses, BG_OUTPUT_CAP, shellChanged } from './shell-background'
import { BASH_ID_REQUIRED, backgroundShellId } from './shell-background-id'
import type { BackgroundOutput } from './shell-output-tail'
import type { McpResult } from './shell-result'
import { stopBackgroundProcess } from './shell-stop'
import { errorText } from '@kamin/bridge-contracts/error-text'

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
  const filtered = filter && newStdout ? filterLines(newStdout, filter) : undefined
  if (filtered) newStdout = filtered.text

  const parts = [`Status: ${shellStatus(out)}`]
  if (out.pipesOpen) parts.push('\nOutput pipes stayed open after exit. A descendant may still be running.')
  const lostNote = (stream: string, lost: number): string =>
    `\n[${lost} characters of ${stream} were dropped before this read: only the last ${BG_OUTPUT_CAP} are kept]`
  if (stdoutPart.lost) parts.push(lostNote('stdout', stdoutPart.lost))
  if (stderrPart.lost) parts.push(lostNote('stderr', stderrPart.lost))
  if (filtered?.note) parts.push(`\n[${filtered.note}]`)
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
    return errorResult(`Failed to kill shell ${bgId}: ${errorText(e)}`)
  }
  return textResult(`Killed background shell ${bgId}.`)
}
