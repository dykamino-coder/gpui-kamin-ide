// The person's own skills, agents and commands on disk. A change is there as a
// whole or not at all: it is written aside and put in place in one step.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ExtensionText } from '@kamin/bridge-contracts/extension-item'
import { replaceStateAsync } from '../../atomic-state'
import { moveFolder } from '../../move-folder'
import { bridgeHome } from '../bridge-home'
import { refuseLinkedAncestors, skillSlug, withSkillFrontmatter } from '../ipc/skill-files'
import { treePrint } from './fingerprint'

export type ComponentKind = 'skill' | 'agent' | 'command'
/** The upload leaves out a longer file (sync-client.ts), so no engine would see it. */
export const ENTRYPOINT_MAX_BYTES = 100_000

const folderOf = (kind: ComponentKind): string => bridgeHome()[`${kind}s`]

/** Puts a folder that is ready in place of `target`, whatever is there. */
async function putFolder(ready: string, target: string): Promise<void> {
  const old = `${ready}-old`
  const there = !!fs.lstatSync(target, { throwIfNoEntry: false })
  if (there) await moveFolder(target, old)
  try {
    await moveFolder(ready, target)
  } catch (error) {
    if (there) await moveFolder(old, target)
    throw error
  }
  // Of a linked skill only the link goes.
  fs.rmSync(old, { recursive: true, force: true })
}

/** Only on request does something new take the place of what the person has. */
export function refuseTaken(id: string): never {
  throw Object.assign(new Error(`There is already ${id}; pass replace: true to put this in its place.`), { code: 'EXTENSION_EXISTS' })
}

/** Writes one; answers its place in the id. `replace`: all of the one there is goes, a skill with its whole folder. */
export async function writeComponent(kind: ComponentKind, { name, text }: ExtensionText, replace: boolean): Promise<string> {
  if (typeof name !== 'string' || typeof text !== 'string' || !text.trim()) throw new Error(`A ${kind} needs a name and a text.`)
  const place = (kind === 'command' ? name.split('/') : [name]).map(skillSlug)
  if (place.includes('')) throw new Error(`The name of a ${kind} needs letters or digits.`)
  const content = kind === 'command' ? text : withSkillFrontmatter(place[0]!, text)
  if (Buffer.byteLength(content) > ENTRYPOINT_MAX_BYTES) throw new Error(`The text of a ${kind} can have ${ENTRYPOINT_MAX_BYTES / 1000} KB at most.`)
  const target = path.join(folderOf(kind), ...place)
  refuseLinkedAncestors(path.dirname(target))
  if (!replace && fs.lstatSync(pathOf(kind, place.join('/')), { throwIfNoEntry: false })) refuseTaken(`${kind}/${place.join('/')}`)
  await fs.promises.mkdir(path.dirname(target), { recursive: true })
  if (kind !== 'skill') await replaceStateAsync(`${target}.md`, content, () => {
    if (!replace && fs.lstatSync(`${target}.md`, { throwIfNoEntry: false })) refuseTaken(`${kind}/${place.join('/')}`)
  })
  else {
    // Beside the folder of skills: a chat that starts now must not take it for one.
    const ready = path.join(bridgeHome().root, `.new-${randomUUID()}`)
    try {
      await fs.promises.mkdir(ready)
      await fs.promises.writeFile(path.join(ready, 'SKILL.md'), content)
      await putFolder(ready, target)
    } finally {
      await fs.promises.rm(ready, { recursive: true, force: true })
    }
  }
  return place.join('/')
}

/** The place that a skill of a folder gets. */
export function skillPlace(name: string, folder: string): string {
  const place = skillSlug(name) || skillSlug(path.basename(folder))
  if (!place) throw new Error('The name of a skill needs letters or digits.')
  return place
}

/** Puts a whole folder in place as a skill; answers its place in the id. The folder is on the same disk. */
export async function adoptSkill(folder: string, name: string, replace: boolean): Promise<string> {
  const place = skillPlace(name, folder)
  const target = path.join(folderOf('skill'), place)
  refuseLinkedAncestors(path.dirname(target))
  if (!replace && fs.lstatSync(target, { throwIfNoEntry: false })) refuseTaken(`skill/${place}`)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  await putFolder(folder, target)
  return place
}

/** Its folder or file. `place`: as the id of the item has it. */
function pathOf(kind: ComponentKind, place: string): string {
  const parts = place.split('/')
  if (!parts.every((part) => part && part !== '.' && part !== '..' && !/[\\:\0]/.test(part))) throw new Error(`There is no extension ${kind}/${place}.`)
  return path.join(folderOf(kind), ...parts) + (kind === 'skill' ? '' : '.md')
}

export const hasComponent = (kind: ComponentKind, place: string): boolean => fs.existsSync(pathOf(kind, place))

/** Of all its files; empty when there is none. */
export const componentPrint = async (kind: ComponentKind, place: string): Promise<string> => hasComponent(kind, place) ? treePrint(pathOf(kind, place)) : ''

/** One that is not there is removed already. */
export function removeComponent(kind: ComponentKind, place: string): void {
  const target = pathOf(kind, place)
  refuseLinkedAncestors(path.dirname(target))
  fs.rmSync(target, { recursive: true, force: true })
}
