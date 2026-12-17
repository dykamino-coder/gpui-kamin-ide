import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'
import { endProcessTree } from '@kamin/bridge-host/process-tree'
import { disposeBackgroundProcess, spawnBackground, stopBackgroundProcess } from './shell-stop'

const spawn = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn }))
vi.mock('@kamin/bridge-host/main/mcp/tools/windows-job-runner', () => ({ windowsJobRunner: () => 'fixture-runner' }))
vi.mock('@kamin/bridge-host/process-tree', () => ({
  endProcessTree: vi.fn(async () => ({tree:true, via:'tree'})),
  TREE_KILL_DEADLINE_MS: 1000,
}))

it.each(['Bash', 'PowerShell'])('runs background %s inside the same job as its descendants', async (tool) => {
  const runner = Object.assign(new EventEmitter(), { kill: vi.fn(() => true) })
  spawn.mockReturnValueOnce(runner)
  const child = spawnBackground('test shell', ['-c', 'echo a b'], tool, {}, 'test project')
  expect(spawn).toHaveBeenLastCalledWith('fixture-runner', ['test shell', '-c', 'echo a b'],
    expect.objectContaining({ cwd: 'test project', windowsHide: true }))
  const stop = stopBackgroundProcess(child)
  expect(stopBackgroundProcess(child)).toBe(stop)
  expect(runner.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  expect(endProcessTree).not.toHaveBeenCalled()
  runner.emit('exit', 1)
  await stop
})

it('stops the job on tab disposal and falls back to tree cleanup if the runner cannot be signalled', () => {
  const runner = { kill: vi.fn(() => true) }
  spawn.mockReturnValueOnce(runner)
  const child = spawnBackground('test shell', [], 'Bash', {})
  disposeBackgroundProcess(child)
  expect(runner.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL')
  expect(endProcessTree).not.toHaveBeenCalled()
  runner.kill.mockReturnValueOnce(false)
  disposeBackgroundProcess(child)
  expect(endProcessTree).toHaveBeenCalledExactlyOnceWith(child)
})
