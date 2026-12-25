import { expect, it } from 'vitest'
import { frontmatterFields } from './frontmatter'

const fields = (...lines: string[]) => frontmatterFields(['---', ...lines, '---', 'Body'].join('\n'))

it('keeps the text of a field as written', () => {
  const read = fields('name: review', 'description: "Fix issue #12: a, b"', 'argument-hint: "[file]"', 'version: "1.10"')
  expect(read.text('description')).toBe('Fix issue #12: a, b')
  expect(read.text('argument-hint')).toBe('[file]')
  expect(read.text('version')).toBe('1.10')
  expect(read.text('missing')).toBeUndefined()
})

it('reads the other fields when one is not valid YAML', () => {
  const read = fields('name: review', 'description: Use when: asked', 'effort: 3', 'tags: *none', 'model: |', '  opus')
  expect(read.text('name')).toBe('review')
  expect(read.text('description')).toBe('Use when: asked')
  expect(read.count('effort')).toBe(3)
  expect(read.text('model')?.trim()).toBe('opus')
})

it('keeps the rule of a tool in one piece', () => {
  expect(fields('tools: ["Bash(git add *)", Read]').list('tools')).toEqual(['Bash(git add *)', 'Read'])
  expect(fields('tools: Bash(git add *), Read Grep').list('tools')).toEqual(['Bash(git add *)', 'Read', 'Grep'])
  expect(fields('tools:', '  - Read', '  - Grep').list('tools')).toEqual(['Read', 'Grep'])
})

it('takes the first spelling that is present, and only a yes or no as a flag', () => {
  const read = fields('userInvocable: no', 'background: maybe', 'max-turns: 0')
  expect(read.flag('user-invocable', 'userInvocable')).toBe(false)
  expect(read.flag('background')).toBeUndefined()
  expect(read.count('maxTurns', 'max-turns')).toBeUndefined()
})
