// The person's skills, commands, agents, rules and instructions in the folder
// of Claude Code. A skill or an agent may be a folder: all in it is one thing.
import fs from 'node:fs'
import path from 'node:path'
import type { SourceItemKind } from '@kamin/bridge-contracts/extension-source'
import { bridgeHome, claudeHome } from '../bridge-home'
import { commandFiles, presentOr } from '../components/folders'
import { firstBodyLine, frontmatterFields } from '../frontmatter'
import { skipComponentDirectory } from '../sync/component-resources'
import type { Context, Found } from './found'
import { copyTree, readTree } from './tree'

interface Place { kind: SourceItemKind; id: string; from: string; to: string; about: string[] }

async function describe(files: string[]): Promise<string | undefined> {
  for (const file of files) {
    const text = await fs.promises.readFile(file, 'utf8').catch(() => null)
    if (text === null) continue
    const fields = frontmatterFields(text)
    return (fields.text('description') || firstBodyLine(text, '')).slice(0, 300) || undefined
  }
  return undefined
}

async function entries(kind: 'skill' | 'agent', folder: string, own: string): Promise<Place[]> {
  const names = await presentOr(fs.promises.readdir(folder), [])
  const places = await Promise.all(names.map(async (name): Promise<Place[]> => {
    const from = path.join(folder, name)
    // A link to nothing is nothing.
    const stat = await fs.promises.stat(from).catch(() => null)
    const markdown = /\.md$/i.test(name)
    if (!stat || (stat.isDirectory() ? skipComponentDirectory(name) : !markdown)) return []
    const main = kind === 'skill' ? ['SKILL.md', 'skill.md'] : ['AGENT.md', 'agent.md', `${name}.md`]
    return [{ kind, id: name, from, to: path.join(own, name), about: stat.isDirectory() ? main.map((file) => path.join(from, file)) : [from] }]
  }))
  return places.flat()
}

const pages = async (kind: 'command' | 'rule', folder: string, own: string): Promise<Place[]> =>
  (await commandFiles(folder)).map(({ path: from }) => {
    const id = path.relative(folder, from).split(path.sep).join('/')
    return { kind, id, from, to: path.join(own, id), about: [from] }
  })

const instructions = (theirs: string, own: string): Place[] => ['CLAUDE.md', 'AGENTS.md'].filter((name) => fs.existsSync(path.join(theirs, name)))
  .map((name) => ({ kind: 'instructions', id: name, from: path.join(theirs, name), to: path.join(own, name), about: [path.join(theirs, name)] }))

export async function findFiles({ mark }: Context, unreadable: (file: string, error: unknown) => void): Promise<Found[]> {
  const theirs = claudeHome()
  const own = bridgeHome()
  const places = [
    ...await entries('skill', theirs.skills, own.skills),
    ...await pages('command', theirs.commands, own.commands),
    ...await entries('agent', theirs.agents, own.agents),
    ...await pages('rule', theirs.rules, own.rules),
    ...instructions(theirs.root, own.root),
  ]
  const found: Found[] = []
  // One after another: the list is opened by hand, and a skill may be large.
  for (const { kind, id, from, to, about } of places) {
    try {
      const { print: theirPrint, leadsBack } = await readTree(from, mark)
      found.push({
        kind, id, name: kind === 'instructions' ? id : id.replace(/\.md$/i, ''), description: await describe(about),
        theirs: theirPrint, leadsBack,
        ours: fs.existsSync(to) ? (await readTree(to, mark)).print : undefined,
        async take() {
          await copyTree(from, to)
          return (await readTree(to, mark)).print
        },
      })
    } catch (error) {
      unreadable(from, error)
    }
  }
  return found
}
