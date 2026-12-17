// Hooks and the foreground fallback share the bounded process-tree killer.
// A real Windows Job Object ends its own children without invoking this path.
import { afterEach, expect, it, vi } from 'vitest'

const endProcessTree = vi.hoisted(() =>
  vi.fn(async (root: { pid?: number; kill?: (signal?: string) => boolean }) => {
    try {
      root.kill?.('SIGKILL')
    } catch {
      /* gone */
    }
    return { tree: true, via: 'tree' as const }
  }),
)
vi.mock('@kamin/bridge-host/process-tree', () => ({ endProcessTree }))

vi.mock('@kamin/bridge-host/main/mcp/tools/windows-job-runner', () => ({ windowsJobRunner: () => null }))

const { executeHook } = await import('@kamin/bridge-host/main/hooks/executor')
const { runForegroundCommand } = await import('./mcp/tools/shell-foreground')

afterEach(() => endProcessTree.mockClear())

it('a timed-out hook is ended through the shared tree end', async () => {
  const result = await executeHook({
    type: 'hook:execute',
    requestId: 'r',
    sessionId: 's',
    hookId: 'h',
    event: 'PreToolUse',
    command: 'node',
    args: ['-e', 'setInterval(() => {}, 1000)'],
    cwd: process.cwd(),
    payload: { hook_event_name: 'PreToolUse' },
    timeoutMs: 300,
  })
  expect(result.outcome).toBe('timeout')
  expect(endProcessTree).toHaveBeenCalledOnce()
  expect(endProcessTree.mock.calls[0]![0].pid).toBeGreaterThan(0)
}, 20_000)

it.runIf(process.platform === 'win32')(
  'a cancelled foreground command without a job runner uses the shared tree end',
  async () => {
    const abort = new AbortController()
    const running = runForegroundCommand(
      'setInterval(() => {}, 1000)',
      process.execPath,
      30_000,
      ['-e'],
      process.env,
      abort.signal,
    )
    await new Promise((resolve) => setTimeout(resolve, 300))
    abort.abort()
    const result = await running
    expect(result.isError).toBe(true)
    expect(endProcessTree).toHaveBeenCalledOnce()
  },
  20_000,
)
