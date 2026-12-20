import { expect, it } from 'vitest'
import { shellCommand, shellStatus } from '@kamin/bridge-contracts/commands'

const shell = { id: 'shell:1', tool: 'Bash', command: 'echo', startedAt: 1, output: 'private', running: false }
it.each([
  [{ running: true }, 'running', 'running'],
  [{ running: true, stopped: true }, 'stopping', 'stopping'],
  [{ exitCode: 0 }, 'completed', 'exited (code 0)'],
  [{ exitCode: 7 }, 'failed', 'exited (code 7)'],
  [{ exitSignal: 'SIGTERM' }, 'failed', 'exited (signal SIGTERM)'],
  [{ exitSignal: 'SIGKILL', stopped: true }, 'stopped', 'exited (stopped by request, signal SIGKILL)'],
  [{ exitCode: null, stopped: true }, 'stopped', 'exited (stopped by request)'],
] as const)('reports %j consistently', (state, status, description) => {
  const source = { ...shell, ...state }
  const command = shellCommand(source)
  expect(command.status).toBe(status)
  expect(command).not.toHaveProperty('pipesOpen')
  expect(shellCommand({ ...source, pipesOpen: true }).pipesOpen).toBe(true)
  expect(command).not.toHaveProperty('output')
  expect(command.exitSignal).toBe('exitSignal' in state ? state.exitSignal : undefined)
  expect(shellStatus(source)).toBe(description)
  expect(shellCommand(source, true).status).toBe(source.running ? 'disconnected' : status)
})
