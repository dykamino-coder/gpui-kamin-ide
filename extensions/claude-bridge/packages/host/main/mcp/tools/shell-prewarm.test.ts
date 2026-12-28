import { expect, it, vi } from 'vitest'
import { findBashExecutable } from '../../utils/command-runtime'
import { disposeShellTools, prewarmShellTools } from './shell-prewarm'
import { disposeShellSnapshot, getOrCreateSnapshot } from './shell-snapshot'
import { warmSearch } from './warm-search'
import { disposeWarmShells } from './warm-shell'

vi.mock('./warm-shell', () => ({ disposeWarmShells: vi.fn() }))
vi.mock('./shell-snapshot', () => ({ disposeShellSnapshot: vi.fn(), getOrCreateSnapshot: vi.fn() }))
const mayStart = vi.hoisted(() => vi.fn(() => true))
vi.mock('./windows-job-runner', () => ({ bashMayStartAhead: mayStart, prepareWindowsJobRunner: vi.fn() }))
vi.mock('./ripgrep-path', () => ({ ripgrepPath: vi.fn() }))
vi.mock('../../plugins/enabled', () => ({ listEnabledPluginBinDirs: vi.fn() }))
vi.mock('../../utils/command-runtime', () => ({ findBashExecutable: vi.fn(), findPowerShellExecutable: vi.fn() }))

it('drops late shell discovery on unload and shares one new probe on reactivation', async () => {
  let finish!: (path: string) => void
  vi.mocked(findBashExecutable)
    .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce('new-bash')
  const first = prewarmShellTools()
  const worker = warmSearch()
  const shutdown = vi.spyOn(worker, 'shutdown')
  disposeShellTools()
  expect(shutdown).toHaveBeenCalledOnce()
  expect(warmSearch()).not.toBe(worker)
  expect(disposeShellSnapshot).toHaveBeenCalledOnce()
  expect(disposeWarmShells).toHaveBeenCalledOnce()
  const second = prewarmShellTools()
  expect(prewarmShellTools()).toBe(second)
  finish('old-bash')
  await Promise.all([first, second])
  expect(getOrCreateSnapshot).toHaveBeenCalledExactlyOnceWith('new-bash')
  disposeShellTools()
})

it('leaves the snapshot to the first command where a dying host would leave the shell behind', async () => {
  vi.mocked(getOrCreateSnapshot).mockClear()
  vi.mocked(findBashExecutable).mockResolvedValueOnce('bash')
  mayStart.mockReturnValueOnce(false)
  await prewarmShellTools()
  expect(getOrCreateSnapshot).not.toHaveBeenCalled()
  disposeShellTools()
})
