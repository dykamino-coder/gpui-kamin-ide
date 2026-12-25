import { shellTimeoutMs } from '@kamin/bridge-contracts/shell-limits'
import { runBackgroundCommand } from './shell-background'
import { runForegroundCommand } from './shell-foreground'
import path from 'node:path'
import type { ToolCallContext } from '../executor'
import { getOrCreateSnapshot, wrapCommandWithSnapshot, shouldUseLoginShell } from './shell-snapshot'
import { listEnabledPluginBinDirs } from '../../plugins/enabled'
import { findBashExecutable, findPowerShellExecutable, toPosixShellPath } from '../../utils/command-runtime'
import { scriptInvocation, type ScriptInvocation } from '../../utils/script-file'
import { powerShellStandby, tryWarmShell } from './warm-shell'
import { bufferedOutputRunner, POWERSHELL_ENCODING } from './powershell-output'
import { errorResult } from '../tool-result'
import type { McpResult } from './shell-result'

async function shellEnv(): Promise<NodeJS.ProcessEnv> {
  const binDirs = await listEnabledPluginBinDirs()
  return {
    ...process.env,
    PATH: [...binDirs, process.env.PATH ?? ''].filter(Boolean).join(path.delimiter),
    GIT_EDITOR: 'true',
    CLAUDECODE: '1',
  }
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
