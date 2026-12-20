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
      meta: { tools: [] },
      body: '---\n[broken header\n---\n body\n',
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

  it('retains an indentless tool list when another field needs recovery', () => {
    const { meta } = parseUserFrontmatter(
      '---\ndescription: Review: staged changes\ntools:\n- Read\n---\nReview',
      'agent.md',
    )
    expect(meta.tools).toEqual(['Read'])
    expect(meta.description).toBe('Review: staged changes')
  })

  it.each(['tools', 'allowed-tools', 'disallowedTools', 'disallowed-tools', 'permissions'])(
    'fails closed when %s cannot be recovered',
    (key) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { meta } = parseUserFrontmatter(
        `---\n${key}: [Read\ndescription: Review: staged changes\n---\nReview`,
        'agent.md',
      )
      expect(meta.tools).toEqual([])
    },
  )

  it('resolves cross-field aliases after repairing an unrelated hint', () => {
    const { meta } = parseUserFrontmatter(
      '---\nlabel: &label Review\ndescription: *label\nargument-hint: [a] | [b]\n---\nReview',
      'command.md',
    )
    expect(meta.description).toBe('Review')
    expect(meta['argument-hint']).toBe('[a] | [b]')
  })

  it.each(['Review the staged diff.\n\n---\nDetails', 'body: preserved\n---\nDetails'])(
    'does not consume body after an empty header: %s',
    (body) => {
      expect(parseUserFrontmatter(`---\n---\n${body}`, 'command.md')).toEqual({ meta: {}, body })
    },
  )

  it('stops searching for a closing delimiter at an instruction line', () => {
    const text = '---\ndescription: Review\nReview the diff.\n---\nDetails'
    expect(parseUserFrontmatter(text, 'agent.md')).toEqual({ meta: { tools: [] }, body: text })
  })

  it('does not interpret a body without frontmatter', () => {
    expect(parseUserFrontmatter('body: [not YAML', 'command.md')).toEqual({ meta: {}, body: 'body: [not YAML' })
  })
})
