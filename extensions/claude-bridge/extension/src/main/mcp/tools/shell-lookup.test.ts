import { expect, it, vi } from 'vitest'
import { findBashExecutable, findPowerShellExecutable } from '@kamin/bridge-host/main/utils/command-runtime'
import { bashExecute, powerShellExecute } from './shell'

vi.mock('@kamin/bridge-host/main/utils/command-runtime', () => ({
  findBashExecutable: vi.fn(),
  findPowerShellExecutable: vi.fn(),
}))

it.each([
  ['Bash', findBashExecutable, bashExecute],
  ['PowerShell', findPowerShellExecutable, powerShellExecute],
] as const)('%s retries discovery after a failed lookup', async (_, lookup, execute) => {
  const resolver = vi.mocked(lookup)
  resolver.mockRejectedValueOnce(new Error('unavailable')).mockRejectedValueOnce(new Error('second lookup'))
  const input = { command: 'echo test' }
  expect(await execute(input)).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('unavailable') }] })
  expect(await execute(input)).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('second lookup') }] })
})
