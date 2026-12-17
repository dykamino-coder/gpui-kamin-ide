import { expect, it, vi } from 'vitest'
import { grepSearch } from './grep-tool'
import { warmSearch } from '@kamin/bridge-host/main/mcp/tools/warm-search'

vi.mock('@kamin/bridge-host/main/mcp/tools/ripgrep-path', () => ({ ripgrepPath: async () => 'rg' }))

it.each(['files_with_matches', 'content'])('stops %s when the client cancels an active search', async (output_mode) => {
  const owner = new AbortController()
  const reason = new Error('synthetic cancellation')
  const run = vi.spyOn(warmSearch(), 'run').mockImplementationOnce(async (_, options) => {
    expect(options.signal).toBeDefined()
    owner.abort(reason)
    expect(options.signal?.aborted).toBe(true)
    return null
  })
  try {
    await expect(grepSearch(
      { pattern: 'synthetic', path: '.', type: 'ts', output_mode, head_limit: 20 },
      { signal: owner.signal },
    )).rejects.toBe(reason)
    expect(run).toHaveBeenCalledTimes(1)
  } finally {
    run.mockRestore()
  }
})
