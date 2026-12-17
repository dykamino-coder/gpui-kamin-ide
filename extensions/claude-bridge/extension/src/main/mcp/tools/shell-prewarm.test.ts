import { expect, it, vi } from 'vitest'
import { findBashExecutable } from '@kamin/bridge-host/main/utils/command-runtime'
import { disposeShellTools, prewarmShellTools } from './shell-prewarm'
import { disposeShellSnapshot, getOrCreateSnapshot } from '@kamin/bridge-host/main/mcp/tools/shell-snapshot'
import { warmSearch } from '@kamin/bridge-host/main/mcp/tools/warm-search'
import { disposeWarmShells } from '@kamin/bridge-host/main/mcp/tools/warm-shell'

vi.mock('@kamin/bridge-host/main/mcp/tools/warm-shell', () => ({ disposeWarmShells: vi.fn() }))
vi.mock('@kamin/bridge-host/main/mcp/tools/shell-snapshot', () => ({ disposeShellSnapshot: vi.fn(), getOrCreateSnapshot: vi.fn() }))
vi.mock('@kamin/bridge-host/main/mcp/tools/ripgrep-path', () => ({ ripgrepPath: vi.fn() }))
vi.mock('@kamin/bridge-host/main/plugin-helpers', () => ({ listEnabledPluginBinDirs: vi.fn() }))
vi.mock('@kamin/bridge-host/main/utils/command-runtime', () => ({ findBashExecutable: vi.fn(), findPowerShellExecutable: vi.fn() }))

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
