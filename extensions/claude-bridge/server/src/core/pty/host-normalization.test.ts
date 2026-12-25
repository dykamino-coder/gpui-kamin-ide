import { describe, expect, it } from 'vitest'
import { hostPlace, normalizeHostDeclaration } from './host-declaration'

describe('declaration normalization', () => {
  it.each(['/home/client with spaces', String.raw`C:\Users\client with spaces`])(
    'preserves client home %s as a path',
    (home) => {
      expect(normalizeHostDeclaration({ tools: ['Read'], home })).toHaveProperty('home', home)
    },
  )

  it.each(['constructor', '__proto__'])('treats %s as an unknown platform', (platform) => {
    expect(hostPlace({ tools: [], platform, place: 'workspace' })).toBe('workspace')
  })

  it('treats anything that is not a declaration as no declaration', () => {
    for (const raw of [undefined, null, 'linux', [], {}, { tools: 'Bash' }])
      expect(normalizeHostDeclaration(raw)).toBeUndefined()
  })

  it('keeps only known built-in tools, a platform token and a one-line place', () => {
    const host = normalizeHostDeclaration({
      tools: ['Grep', 'Invented', 7, 'Read', 'Read'],
      platform: 'linux; rm',
      place: '  the `build`\n host  ',
    })
    expect(host).toEqual({ tools: ['Read', 'Grep'], platform: 'unknown', place: 'the build host' })
    expect(normalizeHostDeclaration({ tools: [] })).toEqual({
      tools: [],
      platform: 'unknown',
      place: 'the client host',
    })
  })
})
