import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { executeHook, localizeHookPayload, resolveHookCwd, type HookExecuteRequest } from './executor'

function request(overrides: Partial<HookExecuteRequest>): HookExecuteRequest {
  return {
    type: 'hook:execute',
    requestId: 'request',
    sessionId: 'session',
    hookId: 'hook',
    event: 'PreToolUse',
    command: process.execPath,
    args: [],
    cwd: process.cwd(),
    payload: { hook_event_name: 'PreToolUse' },
    ...overrides,
  }
}

describe('client hook executor', () => {
  it('gives the names of Codex only to a hook declared for it and to a plugin without a manifest for Claude', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-plugin-'))
    vi.stubEnv('KBRIDGE_HOME', path.join(root, 'home'))
    try {
      const names = async (engine?: string) => (await executeHook(request({
        engine, pluginId: 'both@shop', command: 'node', args: ['-p', '[process.env.PLUGIN_ROOT, process.argv[1]].join("|")', '${PLUGIN_ROOT}'],
      }), undefined, { verifiedPluginRoot: root })).stdout.trim()
      expect(await names()).toBe(`${root}|${root}`)
      fs.mkdirSync(path.join(root, '.claude-plugin'))
      fs.writeFileSync(path.join(root, '.claude-plugin/plugin.json'), '{"name":"both"}')
      expect(await names()).toBe('|${PLUGIN_ROOT}')
      expect(await names('codex')).toBe(`${root}|${root}`)
    } finally {
      vi.unstubAllEnvs()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  it.each(['script', 'executable'])('reports a missing SessionStart %s without waiting for the hook timeout', async kind => {
    const missing = path.join(os.tmpdir(), 'missing-startup-' + process.pid + '.cjs')
    const result = await executeHook(request({
      command: kind === 'script' ? 'node' : missing,
      args: kind === 'script' ? [missing] : [],
      event: 'SessionStart',
      payload: { hook_event_name: 'SessionStart', source: 'startup' },
      timeoutMs: 10000,
    }))
    expect(result.outcome).toBe('error')
    expect(result.stderr).toContain(kind === 'script' ? 'MODULE_NOT_FOUND' : 'ENOENT')
    expect(result.durationMs).toBeLessThan(2000)
  }, 3500)

  it('keeps dollar sequences in the project directory literal in exec arguments', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'hooks-$&-$$-'))
    try {
      const result = await executeHook(request({
        cwd, command: 'node', args: ['-p', 'process.argv[1]', '${CLAUDE_PROJECT_DIR}'],
      }))
      expect(result.stdout.trim()).toBe(cwd)
    } finally {
      fs.rmdirSync(cwd)
    }
  })

  it('does not relay success for a hook terminated by a signal', async () => {
    const result = await executeHook(request({
      command: 'node', args: ['-e', 'process.kill(process.pid, "SIGTERM")'],
    }))
    expect(result.outcome).toBe('error')
    expect(result.exitCode).not.toBe(0)
    if (process.platform !== 'win32') expect(result.stderr).toContain('SIGTERM')
  })

  it('uses the packaged Node runtime for exec-form node hooks', async () => {
    const result = await executeHook(
      request({
        command: 'node',
        args: ['-e', 'process.stdout.write(process.execPath)'],
      }),
    )
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(process.execPath)
  })

  it('substitutes the client project directory in exec-form args', async () => {
    const result = await executeHook(request({
      command: 'node.exe',
      args: ['-e', 'process.stdout.write(process.argv[1])', '${CLAUDE_PROJECT_DIR}'],
    }))
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe(process.cwd())
  })

  it('provides the packaged Node runtime to shell-form hooks', async () => {
    const result = await executeHook(
      request({
        command: 'node -p "process.execPath"',
        args: undefined,
      }),
    )
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe(process.execPath)
  })

  it('runs a shell-form hook longer than any argv limit completely, with its stdin payload', async () => {
    const body = 'Ж'.repeat(70_000)
    const result = await executeHook(
      request({
        command: `: '${body}'\nread -r payload; echo "$payload" | grep -c PreToolUse; echo TAIL_ХВОСТ; exit 5`,
        args: undefined,
        shell: 'bash',
      }),
    )
    expect(result.stdout).toContain('1\n')
    expect(result.stdout).toContain('TAIL_ХВОСТ')
    expect(result.exitCode).toBe(5)
  }, 60_000)

  it('decodes split characters and reports a cut stdout instead of passing it on as whole', async () => {
    const split = await executeHook(request({
      command: 'node',
      args: ['-e', "const z=Buffer.from('{\"r\":\"Ж\"}','utf8');process.stdout.write(z.subarray(0,7));setTimeout(()=>process.stdout.write(z.subarray(7)),50)"],
    }))
    expect(split.stdout).toBe('{"r":"Ж"}')
    expect(split.jsonOutput).toEqual({ r: 'Ж' })

    const big = await executeHook(request({
      command: 'node',
      args: ['-e', "process.stdout.write('{\"a\":\"'+'x'.repeat(1100000)+'\"}')"],
    }))
    expect(big.stdout.length).toBe(1024 * 1024)
    expect(big.jsonOutput).toBeUndefined()
    expect(big.stderr).toMatch(/hook stdout exceeded 1048576 characters; \d+ were dropped/)
  }, 30_000)

  it('does not parse stdout JSON when the hook exits with code 2', async () => {
    const result = await executeHook(
      request({
        command: 'node',
        args: ['-e', 'process.stdout.write(JSON.stringify({permissionDecision:"allow"}));process.stderr.write("blocked");process.exitCode=2'],
      }),
    )
    expect(result.exitCode).toBe(2)
    expect(result.stderr).toBe('blocked')
    expect(result.jsonOutput).toBeUndefined()
  })

  const containerDir = '/home/bridge/.claude/bridge-sessions/token/session'
  const printCwd = 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>process.stdout.write(JSON.stringify([process.cwd(),JSON.parse(s).cwd,process.env.CLAUDE_PROJECT_DIR])))'

  it('runs a hook in the home directory when the requested one does not exist here', async () => {
    const result = await executeHook(
      request({ command: 'node', args: ['-e', printCwd], cwd: containerDir, payload: { cwd: containerDir } }),
    )
    expect(result.stderr).toBe('')
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual([os.homedir(), os.homedir(), os.homedir()])
  })

  it('starts a shell-form hook although the requested directory does not exist here', async () => {
    const result = await executeHook(request({ command: 'echo started', args: undefined, cwd: containerDir }))
    expect(result.stderr).not.toContain('ENOENT')
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe('started')
  })

  it('prefers the tab working directory over home when the request has no usable directory', async () => {
    const tabDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kamin-hook-cwd-'))
    try {
      for (const cwd of [undefined, containerDir]) {
        const result = await executeHook(request({ command: 'node', args: ['-e', printCwd], cwd }), tabDir)
        expect(JSON.parse(result.stdout).map((dir: string) => fs.realpathSync(dir))).toEqual(
          Array(3).fill(fs.realpathSync(tabDir)),
        )
      }
      expect(resolveHookCwd(process.cwd(), tabDir)).toBe(process.cwd())
      expect(() => resolveHookCwd(path.join(tabDir, 'missing'), path.join(tabDir, 'gone'))).toThrow('is not there')
    } finally {
      fs.rmSync(tabDir, { recursive: true, force: true })
    }
  })

  it('maps container transcript paths to the client mirror', () => {
    const cacheDir = path.join(os.tmpdir(), 'kamin-cache')
    expect(
      localizeHookPayload(
        {
          transcript_path: '/home/bridge/.claude/projects/workspace/session.jsonl',
          agent_transcript_path: '/home/bridge/.claude/projects/workspace/subagent.jsonl',
        },
        cacheDir,
      ),
    ).toEqual({
      transcript_path: path.join(cacheDir, 'transcripts', 'session.jsonl'),
      agent_transcript_path: path.join(cacheDir, 'transcripts', 'subagent.jsonl'),
    })
  })
})
