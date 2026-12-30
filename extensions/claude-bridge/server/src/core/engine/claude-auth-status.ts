// Read a single CLI sign-in observation independently of caching and account changes.
import { claudeInvocation } from '../pty/dev-cli'

export interface ClaudeAuthResult {
  observedAt?: string
  account?: Record<string, unknown>
  loggedIn: boolean
  authMethod?: string
  apiProvider?: string
  error?: string
}

type CliOutput = { stdout: string; stderr: string }

async function execClaudeAuthStatus(): Promise<CliOutput> {
  const { execFile } = await import('child_process')
  const { promisify } = await import('util')
  const cli = claudeInvocation(['--dangerously-skip-permissions', 'auth', 'status'])
  return promisify(execFile)(cli.command, cli.args, {
    timeout: 10_000,
    env: { ...process.env, HOME: process.env.HOME || '/home/bridge' },
  })
}

/** Runs `claude auth status`. Throws when the CLI does not answer: that is an
 *  unknown state, not a sign-out.
 *  Field lesson (acceptance 2026-11-12): a signed-out CLI prints its JSON
 *  (`"loggedIn": false`) and exits 1, so a non-zero exit with that answer on
 *  stdout is a sign-out — before, it was taken for "no answer" and Claude
 *  never showed as signed out. */
export async function runClaudeAuthStatus(
  run: () => Promise<CliOutput> = execClaudeAuthStatus,
): Promise<ClaudeAuthResult> {
  let stdout: string
  let stderr: string
  try {
    ;({ stdout, stderr } = await run())
  } catch (error) {
    const out = error as Partial<CliOutput> & { killed?: boolean }
    if (out.killed || !out.stdout?.trim()) throw error
    stdout = out.stdout
    stderr = out.stderr ?? ''
  }
  const trimmed = stdout.trim()
  if (!trimmed) throw new Error(`Empty stdout from \`claude auth status\`. stderr: ${(stderr || '').slice(0, 200)}`)
  let parsed: Record<string, unknown>
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>
  } catch {
    throw new Error(`claude auth status returned non-JSON: ${trimmed.slice(0, 200)}`)
  }
  return {
    account: parsed,
    loggedIn: parsed.loggedIn === true,
    authMethod: typeof parsed.authMethod === 'string' ? parsed.authMethod : undefined,
    apiProvider: typeof parsed.apiProvider === 'string' ? parsed.apiProvider : undefined,
  }
}
