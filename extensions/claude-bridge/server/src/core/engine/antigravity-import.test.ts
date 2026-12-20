import { expect, it, vi } from 'vitest'

// A card can be rendered before a session exists. Keep its cold path independent
// of the PTY runtime, even when the server runs under heavy load.
vi.mock('../pty/session-io', () => {
  throw new Error('Antigravity card loaded session I/O')
})
vi.mock('../pty/session-cli-control', () => {
  throw new Error('Antigravity card loaded CLI control')
})

it('loads Antigravity account and model metadata without the session runtime', async () => {
  const home = await import('../pty/antigravity-home')
  const models = await import('../pty/antigravity-models')
  expect(home.antigravityObservedSignIn()).toBeNull()
  expect(models.agyEffortOf('family-high')).toEqual({ family: 'family', level: 'high' })
})
