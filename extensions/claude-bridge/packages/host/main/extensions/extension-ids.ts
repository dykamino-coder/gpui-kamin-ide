// What an id of the list names (extension-item.ts).
import type { ExtensionKind } from '@kamin/bridge-contracts/extension-item'

export const missing = (id: string) => new Error(`There is no extension ${id}.`)

/** `plugin/<name>@<marketplace>` itself, not what it brought. */
export const pluginOf = (id: string): string | undefined => /^plugin\/([^/]+)$/.exec(id)?.[1]

/** A connector has a switch of its own wherever it came from. */
export const isConnector = (id: string): boolean => /^(?:project\/|plugin\/[^/]+\/)?connector\//.test(id)

/** The kind and the place of something of the person's own. */
export function ownPlace(id: string): [ExtensionKind, string] {
  const [, kind, place] = /^(skill|agent|command|connector)\/(.+)$/.exec(id) ?? []
  if (kind && place) return [kind as ExtensionKind, place]
  if (id.startsWith('plugin/')) throw new Error('It is a part of a plugin. Remove or turn off the plugin.')
  if (id.startsWith('project/')) throw new Error('It is one of the files of the project. Change it there.')
  throw missing(id)
}
