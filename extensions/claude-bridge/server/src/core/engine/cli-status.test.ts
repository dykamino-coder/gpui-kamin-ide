import { beforeEach, expect, it, vi } from 'vitest'

const probes = vi.hoisted(() => ({ exec: vi.fn(), codex: vi.fn(), claudeCommand: 'fixture-claude' }))
vi.mock('node:child_process', () => ({ execFile: probes.exec }))
vi.mock('../pty/dev-cli', () => ({
  claudeInvocation: (args: string[]) => ({ command: probes.claudeCommand, args }),
  devCli: () => undefined,
}))
vi.mock('../codex/codex-runtime', () => ({ codexRuntime: () => ({ availability: probes.codex }) }))
import { engineCliStatus } from './cli-status'

beforeEach(() => {
  vi.clearAllMocks()
  probes.claudeCommand = 'fixture-claude'
})

it.each(['claude', 'codex', 'antigravity'] as const)(
  '%s reports an inert account launcher without failing availability',
  async (id) => {
    vi.stubEnv('BRIDGE_CLI_INSTALLATION_WARNINGS', 'claude,codex,antigravity')
    try {
      const { promisify } = await import('node:util')
      Object.assign(probes.exec, { [promisify.custom]: async () => ({ stdout: 'fixture 1.2\n', stderr: '' }) })
      probes.codex.mockResolvedValue({ available: true, version: '1.2', reason: null })
      expect(await engineCliStatus(id, true)).toMatchObject({
        available: true,
        warning: expect.stringContaining('excluded from PATH'),
      })
      vi.stubEnv('BRIDGE_CLI_INSTALLATION_WARNINGS', '')
      expect((await engineCliStatus(id)).warning).toBeUndefined()
    } finally {
      vi.unstubAllEnvs()
    }
  },
)

it('supports the fixed Windows Claude shim without using a shell for other probes', async () => {
  probes.claudeCommand = 'claude.cmd'
  const { promisify } = await import('node:util')
  Object.assign(probes.exec, {
    [promisify.custom]: async (...args: unknown[]) => {
      probes.exec(...args)
      return { stdout: 'fixture 1.2\n', stderr: '' }
    },
  })
  await engineCliStatus('claude', true)
  expect(probes.exec.mock.calls[0]!.slice(0, 3)).toEqual([
    'claude.cmd',
    ['--version'],
    { timeout: 5000, maxBuffer: 65536, ...(process.platform === 'win32' ? { shell: true } : {}) },
  ])
})

it('uses only a bounded version probe, shares its cache and supports an explicit refresh', async ({
  onTestFinished,
}) => {
  vi.stubEnv('BRIDGE_AGY_CLI', undefined)
  onTestFinished(() => {
    vi.unstubAllEnvs()
  })
  probes.exec.mockImplementation((_command, _args, _options, callback) =>
    callback(null, { stdout: 'fixture 1.2\n', stderr: '' }),
  )
  // The mock supplies promisify custom output, just as execFile does.
  const { promisify } = await import('node:util')
  Object.assign(probes.exec, {
    [promisify.custom]: async (...args: unknown[]) => {
      probes.exec(...args, () => {})
      return { stdout: 'fixture 1.2\n', stderr: '' }
    },
  })
  const original = await engineCliStatus('antigravity', true)
  expect(original).toEqual({ available: true, version: '1.2', reason: null, observedAt: expect.any(String) })
  expect(await engineCliStatus('antigravity')).toEqual(original)
  expect(probes.exec).toHaveBeenCalledTimes(1)
  const windows = process.platform === 'win32'
  expect(probes.exec.mock.calls[0]!.slice(0, 3)).toEqual([
    windows ? 'agy.cmd' : 'agy',
    ['--version'],
    {
      timeout: 5000,
      maxBuffer: 65536,
      // The probe runs with the engine's launch settings: it never updates the CLI.
      env: expect.objectContaining({ AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' }),
      ...(windows ? { shell: true } : {}),
    },
  ])
  const refreshed = await engineCliStatus('antigravity', true)
  expect(Date.parse(refreshed.observedAt!)).toBeGreaterThan(Date.parse(original.observedAt!))
  expect(probes.exec).toHaveBeenCalledTimes(2)
})

it('retains Codex binary selection and reports missing CLI without raw diagnostics', async () => {
  probes.codex.mockResolvedValue({ available: false, version: null, reason: 'Not installed' })
  expect(await engineCliStatus('codex', true)).toMatchObject({ available: false })
  expect(probes.codex).toHaveBeenCalledWith({ fresh: true })
  const { promisify } = await import('node:util')
  Object.assign(probes.exec, {
    [promisify.custom]: async () => {
      throw Object.assign(new Error('private path'), { code: 'ENOENT' })
    },
  })
  expect(await engineCliStatus('claude', true)).toEqual({
    available: false,
    version: null,
    reason: 'CLI is not installed',
    observedAt: expect.any(String),
  })
})

it('probes the pinned agy that chats run, not the first agy on PATH', async () => {
  vi.stubEnv('BRIDGE_AGY_CLI', '/usr/local/bin/agy')
  try {
    const { promisify } = await import('node:util')
    Object.assign(probes.exec, {
      [promisify.custom]: async (...args: unknown[]) => {
        probes.exec(...args, () => {})
        return { stdout: '1.5.20\n', stderr: '' }
      },
    })
    expect(await engineCliStatus('antigravity', true)).toEqual({
      available: true,
      version: '1.5.20',
      reason: null,
      observedAt: expect.any(String),
    })
    expect(probes.exec.mock.calls[0]!.slice(0, 2)).toEqual(['/usr/local/bin/agy', ['--version']])
  } finally {
    vi.unstubAllEnvs()
  }
})
