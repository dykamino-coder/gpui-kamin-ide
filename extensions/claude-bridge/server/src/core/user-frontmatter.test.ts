import { afterEach, describe, expect, it, vi } from 'vitest'
import { parse, stringify } from 'yaml'
import { parseUserFrontmatter } from './user-frontmatter'

afterEach(() => vi.restoreAllMocks())

describe('tolerant user frontmatter', () => {
  it.each(['[file-path] | [component-name]', '[a] | [b]', 'example: value', '"unclosed', 'text\tvalue', ''])(
    'preserves free text and valid nested metadata: %j',
    (hint) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { meta, body } = parseUserFrontmatter(
        `---\nargument-hint: ${hint}\ntools:\n  - Read\nnested:\n  enabled: true\n  values: [1, 2]\n---\n  BODY\n`,
        'commands/example.md',
      )
      expect(meta['argument-hint']).toBe(hint === '' ? null : hint)
      expect(meta.tools).toEqual(['Read'])
      expect(meta.nested).toEqual({ enabled: true, values: [1, 2] })
      expect(body).toBe('  BODY\n')
      expect(parse(stringify(meta))).toEqual(meta)
    },
  )

  it('logs the source of an unrecoverable header and retains the body exactly', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(parseUserFrontmatter('---\n[broken header\n---\n body\n', 'skills/example/SKILL.md')).toEqual({
      meta: {},
      body: ' body\n',
    })
    expect(warn).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      expect.objectContaining({
        source: 'skills/example/SKILL.md',
        reason: 'expected key: value',
      }),
    )
  })

  it('does not interpret a body without frontmatter', () => {
    expect(parseUserFrontmatter('body: [not YAML', 'command.md')).toEqual({ meta: {}, body: 'body: [not YAML' })
  })
})
