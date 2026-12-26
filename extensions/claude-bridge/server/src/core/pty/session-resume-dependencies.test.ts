import { expect, it, vi } from 'vitest'

vi.mock('./session-settings', () => {
  throw new Error('Filesystem resume helpers must not load PTY settings')
})

it('loads filesystem resume helpers without the PTY settings graph', async () => {
  const helpers = await import('./session-resume-helpers')
  expect(helpers.reverseSlugToPath).toBeTypeOf('function')
})
