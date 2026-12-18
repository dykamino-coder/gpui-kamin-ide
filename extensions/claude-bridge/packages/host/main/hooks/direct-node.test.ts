import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer, type Server, type Socket } from 'node:net'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveHookShell } from '../utils/command-runtime'
import { disposeWarmShells } from '../mcp/tools/warm-shell'
import { executeHook, HOOK_OUTPUT_DRAIN_MS, type HookExecuteRequest } from './executor'
import { resetEnvCaptures, settleEnvCaptures, simpleNodeArgs } from './direct-node'

const processes = vi.hoisted(() => ({
  closed: [] as Promise<void>[],
}))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>()
  return {
    ...actual,
    spawn: (...args: Parameters<typeof actual.spawn>) => {
      const child = actual.spawn(...args)
      processes.closed.push(
        new Promise<void>((resolve) =>
          child.once('close', () => {
            resolve()
          }),
        ),
      )
      return child
    },
  }
})

describe('provably simple node hook commands', () => {
  it('takes node with literal words, quoted or not', () => {
    expect(simpleNodeArgs('node "C:\\Users\\me\\.pixel-agents\\hooks\\claude-hook.js"', 'win32')).toEqual([
      'C:\\Users\\me\\.pixel-agents\\hooks\\claude-hook.js',
    ])
    expect(simpleNodeArgs("node.exe 'a b' c-d C:/x/y.js", 'win32')).toEqual(['a b', 'c-d', 'C:/x/y.js'])
    expect(simpleNodeArgs('  node  hook.js  ', 'win32')).toEqual(['hook.js'])
    expect(simpleNodeArgs('node /opt/hook.js --flag', 'linux')).toEqual(['/opt/hook.js', '--flag'])
  })

  it('leaves to the shell whatever the shell could change', () => {
    for (const c of [
      'node "$HOME/x.js"',
      'node x.js | tee y',
      'node x.js && true',
      'node x.js > out',
      'node ~/x.js',
      'node *.js',
      'node {a,b}.js',
      'node C:\\x.js',
      'node "a\\"b"',
      'node `x`',
      'node $(x)',
      'node x.js # c',
      'node "x',
      "node 'x",
      '"node" x.js',
      'A=1 node x.js',
      'nodejs x.js',
      'eslint --fix x',
      'node x.js; echo',
      'node x.js &',
      'node "!x"',
      'node x\ny',
    ]) {
      expect(simpleNodeArgs(c, 'linux'), c).toBeNull()
    }
    // Git Bash rewrites what looks like a POSIX path or a path list.
    for (const c of [
      'node /c/x.js',
      'node --require=/x.js y',
      'node -r/x y',
      'node a:b',
      'node a;b',
      'node x=1',
      'node //srv/x',
    ]) {
      expect(simpleNodeArgs(c, 'win32'), c).toBeNull()
    }
  })
})

// Behavior equality against the shell path: the same request run through
// bash and directly must give the hook the same arguments, directory,
// environment and stdin, and report the same stdout, stderr, exit code and
// outcome, including on a timeout.
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hook-direct-')))
const script = path.join(tmp, 'probe.js')
fs.writeFileSync(
  script,
  `let input = ''
const control = require('node:net').connect(Number(process.env.HOOK_PROBE_PORT), '127.0.0.1')
control.unref()
control.on('end', () => process.exit(0))
control.on('error', () => process.exit(0))
process.stdin.on('data', (d) => (input += d))
process.stdin.on('end', () => {
  const [mode, ...rest] = process.argv.slice(2)
  if (mode === 'sleep') return setTimeout(() => {}, 60000)
  const { ppid, ...shown } = { ppid: process.ppid, argv: rest, cwd: process.cwd(), env: process.env, stdin: JSON.parse(input) }
  process.stdout.write(JSON.stringify({ ...shown, ppidIsHost: ppid === Number(process.env.HOST_PID) }))
  process.stderr.write('err ' + rest.length + '\\n')
  process.exitCode = Number(mode)
})
`,
)
let controlServer: Server
let controlPort: number
const controls = new Set<Socket>()
afterAll(async () => {
  if (savedDirect === undefined) delete process.env.KAMIN_HOOK_DIRECT_NODE
  else process.env.KAMIN_HOOK_DIRECT_NODE = savedDirect
  fs.rmSync(tmp, { recursive: true, force: true })
})
// Close every case's shells before the next case can replace their bookkeeping.
afterEach(async () => {
  await settleEnvCaptures()
  disposeWarmShells()
  // Timeout collection can finish before Git Bash's descendant has exited.
  // Close the probe's own lifetime channel, including a late-starting probe
  // which will receive ECONNREFUSED after the server stops listening.
  const stopped = new Promise<void>((resolve, reject) =>
    controlServer.close((error) => (error ? reject(error) : resolve())),
  )
  for (const socket of controls) socket.end()
  await Promise.all(processes.closed.splice(0))
  await stopped
})
// The direct path is used on Windows; elsewhere it is forced on for this test.
const savedDirect = process.env.KAMIN_HOOK_DIRECT_NODE
process.env.KAMIN_HOOK_DIRECT_NODE = '1'
beforeEach(async () => {
  resetEnvCaptures()
  controlServer = createServer((socket) => {
    controls.add(socket)
    socket.on('error', (error: NodeJS.ErrnoException) => {
      // Terminating a timeout probe resets its lifetime channel.
      if (error.code !== 'ECONNRESET') throw error
    })
    socket.once('close', () => controls.delete(socket))
  })
  await new Promise<void>((resolve) => controlServer.listen(0, '127.0.0.1', resolve))
  controlPort = (controlServer.address() as import('node:net').AddressInfo).port
})

let bashAvailable = true
try {
  await resolveHookShell('bash')
} catch {
  bashAvailable = false
}

const request = (command: string, timeoutMs = 20_000): HookExecuteRequest => ({
  type: 'hook:execute',
  requestId: 'r',
  sessionId: 's',
  hookId: 'h',
  event: 'PreToolUse',
  command,
  shell: 'bash',
  cwd: tmp,
  env: { CLAUDE_BRIDGE_HOOK: '1', HOST_PID: String(process.pid), HOOK_PROBE_PORT: String(controlPort) },
  payload: { tool_name: 'Read', tool_input: { file_path: 'ü.txt' } },
  timeoutMs,
})

const shown = (r: Awaited<ReturnType<typeof executeHook>>) => ({
  stdout: r.stdout,
  stderr: r.stderr,
  exitCode: r.exitCode,
  outcome: r.outcome,
})

/** The shell path started cold and warm (a shell waiting from the previous
 *  run), and the direct path. */
async function both(command: string, timeoutMs?: number) {
  disposeWarmShells()
  const viaShell = await executeHook(request(command, timeoutMs), undefined, {
    shellOnly: true,
  })
  const viaWarmShell = await executeHook(request(command, timeoutMs), undefined, { shellOnly: true })
  // The first run of a simple command captures its environment; the next runs directly.
  await executeHook(request(command, timeoutMs))
  await settleEnvCaptures()
  const direct = await executeHook(request(command, timeoutMs))
  return { viaShell, viaWarmShell, direct }
}

describe.skipIf(!bashAvailable)('a simple node hook run directly behaves as through bash', () => {
  const quoted = process.platform === 'win32' ? `"${script}"` : `'${script}'`
  for (const [name, command] of [
    ['a quoted script path and words', `node ${quoted} 0 a b-c x.y`],
    ['an exit code', `node ${quoted} 3`],
    ['node.exe and a quoted word with a space', `node.exe ${quoted} 0 'two words'`],
  ] as const) {
    it(
      name,
      async () => {
        const { viaShell, viaWarmShell, direct } = await both(command)
        // A failure names the path and its whole result. A durationMs at or past
        // HOOK_OUTPUT_DRAIN_MS means the result came from the window after exit
        // (its pipes were still open), not from close.
        const paths = new Map<object, string>([
          [viaShell, 'cold shell'],
          [viaWarmShell, 'warm shell'],
          [direct, 'direct'],
        ])
        const parsed = (r: typeof direct) => {
          try {
            return JSON.parse(r.stdout)
          } catch (error) {
            throw new Error(
              `${paths.get(r)} output is not JSON (${String(error)}): ${JSON.stringify({ ...shown(r), durationMs: r.durationMs, drainMs: HOOK_OUTPUT_DRAIN_MS })}`,
            )
          }
        }
        expect(parsed(viaShell).ppidIsHost).toBe(false)
        expect(parsed(viaWarmShell).ppidIsHost).toBe(false)
        expect(parsed(direct).ppidIsHost).toBe(true)
        const comparable = (r: typeof direct) => ({
          ...shown(r),
          stdout: { ...parsed(r), ppidIsHost: null },
        })
        expect(comparable(viaWarmShell)).toEqual(comparable(viaShell))
        expect(comparable(direct)).toEqual(comparable(viaShell))
      },
      60_000,
    )
  }

  it('times out the same way', async () => {
    const { viaShell, viaWarmShell, direct } = await both(`node ${quoted} sleep`, 1500)
    expect(shown(viaWarmShell)).toEqual(shown(viaShell))
    expect(shown(direct)).toEqual(shown(viaShell))
    expect(direct.outcome).toBe('timeout')
  }, 60_000)
})
