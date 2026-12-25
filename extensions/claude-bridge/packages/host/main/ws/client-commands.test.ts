import { afterEach, expect, it, vi } from 'vitest'
const fixture = vi.hoisted(() => ({
  shells: vi.fn(),
  stop: vi.fn(),
  clear: vi.fn(),
  changed: new Set<(tabId: string | null | undefined) => void>(),
}))
vi.mock('../mcp/tools/shell-background-panel', () => ({
  onLocalShellChange: (listener: (tabId: string | null | undefined) => void) => {
    fixture.changed.add(listener)
    return () => fixture.changed.delete(listener)
  },
  clearLocalCompletedShells: fixture.clear,
  localBackgroundShellSnapshot: fixture.shells,
  stopLocalBackgroundShell: fixture.stop,
}))
import { ClientCommands } from './client-commands'

afterEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
})
const shell = {
  id: 'shell:1',
  tool: 'PowerShell',
  command: 'legacy',
  startedAt: 1,
  running: true,
  output: 'Привет',
}
const task = {
  id: 'task:2',
  tool: 'Bash',
  command: 'task',
  startedAt: 2,
  background: true,
  status: 'running' as const,
}
it('deduplicates reordered fields but publishes a terminal transition exactly once', () => {
  fixture.shells.mockReturnValue([])
  const publish = vi.fn()
  const client = new ClientCommands('a', publish)
  try {
    client.receive({ sessionId: 's', commands: [task] })
    client.receive({ sessionId: 's', commands: [Object.assign({ status: task.status }, task)] })
    expect(publish).toHaveBeenCalledTimes(1)
    client.receive({ sessionId: 's', commands: [{ ...task, status: 'completed', exitCode: 0 }] })
    client.list('s')
    expect(publish).toHaveBeenCalledTimes(2)
  } finally {
    client.dispose()
  }
})

it('lists, reads and stops local legacy shells without any server snapshot', () => {
  fixture.shells.mockImplementation((tab) => (tab === 'a' ? [shell] : []))
  const publish = vi.fn()
  const commands = new ClientCommands('a', publish)
  commands.list('old-server')
  expect(publish).toHaveBeenLastCalledWith(
    'commands:snapshot',
    expect.objectContaining({
      serverAvailable: false,
      commands: [expect.objectContaining({ id: shell.id, background: true })],
    }),
  )
  expect(commands.localAction('output', shell.id)).toBe(true)
  expect(publish).toHaveBeenLastCalledWith('commands:output', {
    id: shell.id,
    output: 'Привет',
  })
  expect(commands.localAction('stop', shell.id)).toBe(true)
  expect(fixture.stop).toHaveBeenCalledWith('a', shell.id)
  expect(new ClientCommands('b', publish).localAction('stop', shell.id)).toBe(false)
  expect(commands.localAction('stop', task.id)).toBe(false)
})
it('merges server tasks and keeps connected snapshots until disconnect or replacement', () => {
  fixture.shells.mockReturnValue([shell])
  const publish = vi.fn()
  const commands = new ClientCommands('a', publish)
  commands.receive({
    sessionId: 's',
    commands: [task, { ...task, id: shell.id }],
  })
  expect(publish.mock.lastCall?.[1]).toMatchObject({
    serverAvailable: true,
    commands: [{ id: shell.id, command: 'legacy' }, task],
  })
  fixture.shells.mockReturnValue([{ ...shell, running: false }])
  commands.list('s')
  expect(publish.mock.lastCall?.[1].commands).toEqual([
    expect.objectContaining({ id: shell.id, status: 'failed' }),
    task,
  ])
  commands.list('replacement')
  expect(publish.mock.lastCall?.[1]).toMatchObject({
    serverAvailable: false,
    commands: [expect.objectContaining({ id: shell.id, status: 'failed' })],
  })
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 16000)
  commands.list('s')
  expect(publish.mock.lastCall?.[1].serverAvailable).toBe(true)
  commands.reset()
  commands.list('s')
  expect(publish.mock.lastCall?.[1].serverAvailable).toBe(false)
  expect(publish.mock.lastCall?.[1].commands).toEqual([expect.objectContaining({ id: shell.id, status: 'failed' })])
})

it('clears only finished records from both sources without losing active tasks or output', () => {
  const done = {
    ...shell,
    description: 'Legacy job',
    running: false,
    finishedAt: 9000,
    exitCode: 0,
  }
  fixture.shells.mockReturnValue([done, { ...shell, id: 'shell:2' }])
  const publish = vi.fn()
  const commands = new ClientCommands('a', publish)
  commands.receive({
    sessionId: 's',
    commands: [task, { ...task, id: 'lost', status: 'indeterminate' }, { ...task, id: 'done', status: 'stopped', finishedAt: 8000 }],
  })
  expect(publish.mock.lastCall?.[1].commands[0]).toMatchObject({
    description: 'Legacy job',
    status: 'completed',
    finishedAt: 9000,
    exitCode: 0,
  })
  fixture.clear.mockImplementation(() =>
    fixture.shells.mockReturnValue([
      { ...done, hiddenFromCommands: true },
      { ...shell, id: 'shell:2' },
    ]),
  )
  commands.clear()
  commands.list('s')
  expect(fixture.clear).toHaveBeenCalledWith('a')
  expect(publish.mock.lastCall?.[1].commands.map((item: { id: string }) => item.id)).toEqual(['shell:2', task.id, 'lost'])
  expect(commands.localAction('output', shell.id)).toBe(true)
  expect(publish).toHaveBeenLastCalledWith('commands:output', {
    id: shell.id,
    output: shell.output,
  })
})

it('publishes only changed snapshots and requests the server only for a missing connection snapshot', () => {
  fixture.shells.mockReturnValue([shell])
  const publish = vi.fn()
  const commands = new ClientCommands('a', publish)
  expect(commands.needsServerList('s')).toBe(true)
  commands.receive({ sessionId: 's', commands: [task] })
  expect(publish).toHaveBeenCalledTimes(1)
  expect(commands.needsServerList('s')).toBe(false)
  expect(commands.needsServerList('other')).toBe(true)
  commands.list('s')
  commands.receive({ sessionId: 's', commands: [task] })
  expect(publish).toHaveBeenCalledTimes(1)
  commands.list('s', true)
  expect(publish).toHaveBeenCalledTimes(2)
  fixture.shells.mockReturnValue([{ ...shell, running: false, exitCode: 0 }])
  commands.list('s')
  expect(publish).toHaveBeenCalledTimes(3)
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now + 13000)
  expect(commands.needsServerList('s')).toBe(false)
  commands.list('s')
  expect(publish).toHaveBeenCalledTimes(3)
  vi.spyOn(Date, 'now').mockReturnValue(now + 16000)
  commands.list('s')
  expect(publish).toHaveBeenCalledTimes(3)
  expect(publish.mock.lastCall?.[1].serverAvailable).toBe(true)
})
it('publishes a local shell change of its own tab without being asked', () => {
  fixture.shells.mockReturnValue([shell])
  const publish = vi.fn()
  const ask = vi.fn()
  const listening = fixture.changed.size
  const commands = new ClientCommands('a', publish, ask)
  expect(fixture.changed.size).toBe(listening + 1)
  commands.list('s')
  expect(publish).toHaveBeenCalledTimes(1)
  fixture.shells.mockReturnValue([{ ...shell, running: false, exitCode: 0, finishedAt: 5 }])
  for (const listener of fixture.changed) listener('b')
  expect(publish).toHaveBeenCalledTimes(1)
  expect(ask).not.toHaveBeenCalled()
  for (const listener of fixture.changed) listener('a')
  expect(publish).toHaveBeenCalledTimes(2)
  expect(ask).toHaveBeenCalledTimes(1)
  expect(publish.mock.lastCall?.[1].commands[0]).toMatchObject({ id: shell.id, status: 'completed' })
  commands.dispose()
  expect(fixture.changed.size).toBe(listening)
})

it('schedules no idle work for connected snapshots, including a long-running command', () => {
  vi.useFakeTimers()
  try {
    fixture.shells.mockReturnValue([])
    const publish = vi.fn()
    const ask = vi.fn()
    const commands = new ClientCommands('a', publish, ask)
    commands.receive({ sessionId: 's', commands: [task] })
    expect(publish.mock.lastCall?.[1].serverAvailable).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    vi.advanceTimersByTime(3_600_000)
    expect(ask).not.toHaveBeenCalled()
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish.mock.lastCall?.[1]).toMatchObject({ serverAvailable: true, commands: [task] })
    commands.receive({ sessionId: 's', commands: [task] })
    commands.dispose()
    vi.advanceTimersByTime(20_000)
    expect(ask).not.toHaveBeenCalled()
  } finally {
    vi.useRealTimers()
  }
})
it('drops the stale server timer on disconnect and skips shell output for list updates', () => {
  vi.useFakeTimers()
  const publish = vi.fn()
  const ask = vi.fn()
  const commands = new ClientCommands('a', publish, ask)
  try {
    fixture.shells.mockReturnValue([shell])
    commands.receive({ sessionId: 'old', commands: [task] })
    expect(fixture.shells).toHaveBeenCalledWith('a', false)
    commands.reset()
    vi.advanceTimersByTime(16000)
    expect(ask).not.toHaveBeenCalled()
    expect(publish).toHaveBeenCalledTimes(1)
    commands.localAction('output', shell.id)
    expect(publish).toHaveBeenLastCalledWith('commands:output', { id: shell.id, output: shell.output })
    expect(fixture.shells).toHaveBeenLastCalledWith('a', true, shell.id)
  } finally {
    commands.dispose()
    vi.useRealTimers()
  }
})
