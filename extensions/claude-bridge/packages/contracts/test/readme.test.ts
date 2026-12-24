// README.md: its example runs here as it is printed there, and its list names
// every entry of the package and no other.
import fs from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'

// README:start
import { ConversationCost, type CostEntry } from '@kamin/bridge-contracts/conversation-cost'

export function costOf(journal: string) {
  const cost = new ConversationCost(() => 'anthropic')
  for (const line of journal.split('\n')) if (line) cost.accept(JSON.parse(line) as CostEntry)
  return cost.totals()
}
// README:end

const root = path.join(import.meta.dirname, '..')
const read = (file: string) => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const readme = read(path.join(root, 'README.md'))

it('prints an example that prices a journal, a repeated answer once', () => {
  const answer = JSON.stringify({
    type: 'assistant', uuid: 'u1',
    message: { id: 'm1', model: 'claude-opus-5-5', usage: { input_tokens: 1_000_000, output_tokens: 0 } },
  })
  expect(costOf(`${answer}\n${answer}\n`)).toMatchObject({ cost: 4, engineCosts: [] })
  const example = read(import.meta.filename).split('// README:start\n')[1]!.split('// README:end')[0]!
  expect(readme).toContain('```ts\n' + example + '```')
})

it('lists every entry of the package and no other', () => {
  const { exports } = JSON.parse(read(path.join(root, 'package.json'))) as { exports: object }
  const rows = readme.split('\n').filter(line => line.startsWith('| ') && line.includes('`'))
  const named = rows.flatMap(row => [...row.split('|')[2]!.matchAll(/`([\w-]+)`/g)].map(match => './' + match[1]!))
  expect(named.toSorted()).toEqual(Object.keys(exports).toSorted())
})
