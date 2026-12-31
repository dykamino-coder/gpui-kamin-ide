// A console measured with a fallback font is measured again with its own.
import { expect, it, vi } from 'vitest'
import { followConsoleFont } from './terminal-font'

function console_(): { options: { fontFamily: string; fontSize: number }; seen: string[] } {
  const seen: string[] = []
  const options = { fontSize: 13 } as { fontFamily: string; fontSize: number }
  let family = 'JetBrains Mono'
  Object.defineProperty(options, 'fontFamily', {
    get: () => family,
    set: (next: string) => { family = next; seen.push(next) },
  })
  return { options, seen }
}

it('measures again when the font comes', async () => {
  const terminal = console_()
  const measured = vi.fn()
  followConsoleFont(terminal, { check: () => false, load: async () => [] }, measured)
  expect(measured).not.toHaveBeenCalled()
  await vi.waitFor(() => { expect(measured).toHaveBeenCalledOnce() })
  expect(terminal.seen).toEqual(['monospace', 'JetBrains Mono'])
})

it('leaves a console alone that had its font, or is gone', async () => {
  const measured = vi.fn()
  const load = vi.fn(async () => [])
  followConsoleFont(console_(), { check: () => true, load }, measured)
  expect(load).not.toHaveBeenCalled()
  followConsoleFont(console_(), { check: () => false, load }, measured)()
  await Promise.resolve(); await Promise.resolve()
  expect(measured).not.toHaveBeenCalled()
})
