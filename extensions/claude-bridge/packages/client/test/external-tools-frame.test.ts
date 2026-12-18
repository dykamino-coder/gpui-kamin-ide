import { describe, expect, it, vi } from 'vitest'
import { infoFrame } from '../host/info-frames'

describe('mcp:external-tools', () => {
  it('hands the stage and the tool names to the host', () => {
    const noteExternalTools = vi.fn()
    const ctx = { rules: {}, noteExternalTools } as never
    expect(infoFrame({ type: 'mcp:external-tools', stage: 'published', tools: ['a', 7, 'b'] } as never, ctx)).toBe(true)
    expect(noteExternalTools).toHaveBeenCalledWith('published', ['a', 'b'])
  })

  it('ignores a frame with an unknown stage', () => {
    const noteExternalTools = vi.fn()
    infoFrame({ type: 'mcp:external-tools', stage: 'later', tools: [] } as never, { rules: {}, noteExternalTools } as never)
    expect(noteExternalTools).not.toHaveBeenCalled()
  })
})