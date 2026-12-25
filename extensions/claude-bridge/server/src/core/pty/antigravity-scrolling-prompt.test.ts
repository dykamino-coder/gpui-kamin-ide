import { describe, expect, it, vi } from 'vitest'
import { scrollingPromptChunks } from '../../../test-support/antigravity-scrolling-prompt.mjs'
import { PromptFooter } from './prompt-footer'
import { antigravityInputGrammar } from './antigravity-permission-mode'
vi.mock('./antigravity-catalog', async (original) => ({
  ...(await original<object>()),
  lastAntigravityModels: () => [{ id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' }],
}))

describe('live Antigravity scrolling prompt packets', () => {
  it('confirms the returning editor across a scroll between PTY packets', async () => {
    const detector = new PromptFooter({ grammar: antigravityInputGrammar })
    detector.resize(83, 20)
    const flush = () => new Promise<void>((resolve) => detector.screen.flush(resolve))
    try {
      const handoff = Date.now() - 1
      const [first, second] = scrollingPromptChunks()
      detector.output(first!)
      await flush()
      expect(detector.ready(handoff)).toBe(false)
      detector.output(second!)
      await flush()
      expect(detector.screen.lines[16]).toBe('─'.repeat(83))
      expect(detector.screen.lines[17]).toBe('>')
      expect(detector.screen.current).toMatchObject({ kind: 'composer', complete: true, draft: '' })
      await new Promise((resolve) => setTimeout(resolve, 310))
      expect(detector.wait(handoff)).toBeUndefined()
    } finally {
      detector.dispose()
    }
  })
})
