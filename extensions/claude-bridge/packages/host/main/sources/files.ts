// The person's skills, commands, agents, rules and instructions in the folders
// of a source. A skill or an agent may be a folder: all in it is one thing.
import { ChangedCopy } from './found'
import fs from 'node:fs'
import path from 'node:path'
import type { SourceItemKind } from '@kamin/bridge-contracts/extension-source'
import { bridgeHome } from '../bridge-home'
import { commandFiles } from '../components/folders'
import { firstBodyLine, frontmatterFields } from '../frontmatter'
import { skipComponentDirectory } from '../sync/component-resources'
import { held, type Context, type Failed, type Found } from './found'
import { copyTree, readTree } from './tree'

/** One such thing: where it is, where Bridge keeps it, and the files that say what it is. */
export interface Place { kind: SourceItemKind; id: string; from: string; to: string; about: string[]; off?: boolean }

async function describe(files: string[]): Promise<string | undefined> {
  for (const file of files) {
    const text = await fs.promises.readFile(file, 'utf8').catch(() => null)
    if (text === null) continue
    const fields = frontmatterFields(text)
    return (fields.text('description') || firstBodyLine(text, '')).slice(0, 300) || undefined
  }
  return undefined
}

export async function entries(kind: 'skill' | 'agent', folder: string, own: string, failed: Failed): Promise<Place[]> {
  const names = await held(fs.promises.readdir(folder), folder, failed)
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

export const pages = async (kind: 'command' | 'rule', folder: string, own: string, failed: Failed): Promise<Place[]> =>
  (await held(commandFiles(folder), folder, failed)).map(({ path: from }) => {
    const id = path.relative(folder, from).split(path.sep).join('/')
    return { kind, id, from, to: path.join(own, id), about: [from] }
  })

/** The file with what the person tells every agent. */
export const instructionsAt = (from: string, id = path.basename(from)): Place =>
  ({ kind: 'instructions', id, from, to: path.join(bridgeHome().root, id), about: [from] })

/** A thing that gets another text in Bridge than it has in the source. */
export function written({ mark, paths }: Context, { text, to, ...about }: Omit<Found, 'theirs' | 'ours' | 'take'> & { text: string; to: string }): Found {
  const current = () => fs.statSync(to, { throwIfNoEntry: false })?.isFile()
    ? mark(fs.readFileSync(to, 'utf8')) : fs.existsSync(to) ? mark('') : undefined
  const ours = current()
  return {
    ...about, theirs: mark(text), leadsBack: paths.namedIn(Buffer.from(text)) || undefined,
    ours,
    async take() {
      await fs.promises.mkdir(path.dirname(to), { recursive: true })
      await fs.promises.writeFile(`${to}.part`, text)
      if (current() !== ours) {
        await fs.promises.unlink(`${to}.part`)
        throw new ChangedCopy()
      }
      await fs.promises.rename(`${to}.part`, to)
      return mark(text)
    },
  }
}

export async function findFiles(context: Context, places: Place[], failed: Failed): Promise<Found[]> {
  const found: Found[] = []
  // One after another: the list is opened by hand, and a skill may be large.
  for (const { kind, id, from, to, about, off } of places) {
    try {
      const { print: theirPrint, leadsBack } = await readTree(from, context)
      const current = async () => fs.existsSync(to) ? (await readTree(to, context)).print : undefined
      const ours = await current()
      found.push({
        kind, id, name: kind === 'instructions' ? id : id.replace(/\.md$/i, ''), description: await describe(about),
        theirs: theirPrint, leadsBack, off,
        ours,
        async take(step) {
          await copyTree(from, to, { step, async check(copy) {
            if ((await readTree(copy, context)).print !== theirPrint || await current() !== ours) throw new ChangedCopy()
          } })
          return (await readTree(to, context)).print
        },
      })
    } catch (error) {
      failed(from, error)
    }
  }
  return found
}
