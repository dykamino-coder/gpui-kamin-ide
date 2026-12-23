import { expect, it } from 'vitest'
import { hasCliXmlTags } from './cli-xml'

it.each([
  ['a command record', '<command-name>/compact</command-name>\n  <command-message>compact</command-message>\n<command-args></command-args>', true],
  ['a command output', '<local-command-stdout>Done</local-command-stdout>', true],
  ['an envelope with attributes', '\n<agent-message from="a">report with <env>x</env></agent-message>\n', true],
  ['a file that holds a tag', '<configuration>\n<env>x</env>\n</configuration>', false],
  ['output followed by a note', 'total 4\n<system-reminder>note</system-reminder>', false],
  ['a note followed by text', '<system-reminder>note</system-reminder>\nmy question', false],
  ['a tag that never closes', '<env> is not set', false],
])('%s', (_, text, markup) => {
  expect(hasCliXmlTags(text)).toBe(markup)
})