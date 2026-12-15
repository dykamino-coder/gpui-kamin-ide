import { beforeEach, expect, it, vi } from 'vitest'
import { resolve } from 'node:path'
import { sessionMenu } from './session-menu'

const host = vi.hoisted(() => ({
  all: [{ id: 'chat', projectId: 'project', pinned: false }],
  projects: [{ id: 'project', folderPath: '' }],
  updateSession: vi.fn(async (_id: string, patch: { pinned: boolean }) => patch),
  exitCode: 0,
  spawn: vi.fn((_program: string, _args: string[]) => ({
    once(event: string, callback: (code?: number) => void) {
      if (event === 'spawn') callback()
      if (event === 'exit') callback(host.exitCode)
    },
    unref: vi.fn(),
  })),
}))
vi.mock('kaminide', () => ({ sessions: host }))
vi.mock('node:child_process', () => ({ spawn: host.spawn }))
beforeEach(() => { vi.clearAllMocks(); host.projects[0].folderPath = resolve('folder with spaces & symbols') })

it('reads and writes the native session pin', async () => {
  expect(await sessionMenu('chat', 'state')).toEqual({ ok: true, pinned: false, hasFolder: true })
  expect(await sessionMenu('chat', 'pin')).toEqual({ ok: true, pinned: true })
  expect(host.updateSession).toHaveBeenCalledWith('chat', { pinned: true })
  expect(await sessionMenu('chat', 'unpin')).toEqual({ ok: true, pinned: false })
})

it.each(['terminal', 'explorer'])('opens %s only in the host project without a shell', async action => {
  expect(await sessionMenu('chat', action)).toEqual({ ok: true })
  if (process.platform === 'win32' && action === 'terminal') {
    expect(host.spawn).toHaveBeenCalledWith(expect.any(String),
      ['-NoProfile', '-NonInteractive', '-Command', expect.stringContaining('Start-Process')],
      expect.objectContaining({ windowsHide: true, detached: false }))
    const [, args] = host.spawn.mock.calls[0]
    expect(args.join(' ')).not.toContain(host.projects[0].folderPath)
  }
  expect(host.spawn).toHaveBeenCalledWith(expect.any(String), expect.any(Array),
    expect.objectContaining({ shell: false, cwd: host.projects[0].folderPath }))
})

it('reports failure when the Windows console launcher exits unsuccessfully', async () => {
  const platform = process.platform
  Object.defineProperty(process, 'platform', { value: 'win32' })
  host.exitCode = 1
  try {
    expect((await sessionMenu('chat', 'terminal')).ok).toBe(false)
  } finally {
    host.exitCode = 0
    Object.defineProperty(process, 'platform', { value: platform })
  }
})

it('rejects stale sessions, arbitrary targets and missing folders', async () => {
  expect((await sessionMenu('unknown', 'terminal')).ok).toBe(false)
  expect((await sessionMenu('chat', 'custom')).ok).toBe(false)
  host.projects[0].folderPath = ''
  expect((await sessionMenu('chat', 'explorer')).ok).toBe(false)
  expect(host.spawn).not.toHaveBeenCalled()
})
