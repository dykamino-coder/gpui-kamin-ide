// The output styles the enabled plugins ship.
import path from 'node:path'
import { readCatalogText } from '../ipc/catalog-read'
import { firstBodyLine } from '../frontmatter'
import { readEffectivePluginManifest } from '../plugins/effective-manifest'
import { listEnabledInstalledPlugins, type InstalledPlugin } from '../plugins/enabled'
import { declarations, declaredEntries, declaredPaths, stated } from './declared'
import { frontmatterFields } from '../frontmatter'
import { markdownFiles } from './folders'

export interface OutputStyle {
  name: string
  description: string
  path: string
  source: string
}

async function descriptionOf(file: string): Promise<string | null> {
  const content = await readCatalogText(file)
  return content === null ? null : frontmatterFields(content).text('description') ?? firstBodyLine(content, '')
}

async function readStyles(files: readonly string[], source: string): Promise<OutputStyle[]> {
  const rows = await Promise.all(
    files.map(async (file) => {
      const description = await descriptionOf(file)
      return description === null ? null : { name: path.basename(file, '.md'), description, path: file, source }
    }),
  )
  return rows.filter((row) => row !== null)
}

/** Styles named in the manifest replace the plugin's own folder of them. */
async function pluginStyles({ name, marketplace, installPath: root }: InstalledPlugin): Promise<OutputStyle[]> {
  const { outputStyles: field } = await readEffectivePluginManifest(root, name, marketplace)
  const source = `plugin:${name}`
  if (field === undefined) return readStyles(await markdownFiles(path.join(root, 'output-styles')), source)
  const items = declarations(field)
  const files: string[] = []
  for (const { path: at, folder } of await declaredPaths(root, items)) files.push(...(folder ? await markdownFiles(at) : [at]))
  const rows = await readStyles(files, source)
  for (const entry of declaredEntries(root, items)) {
    const description =
      stated(entry.meta, { description: 'description' }).description ??
      (entry.source && (await descriptionOf(entry.source))) ??
      ''
    rows.push({ name: entry.name, description, path: entry.source ?? path.join(root, `${entry.name}.md`), source })
  }
  return rows
}

/** A plugin whose styles cannot be read does not take the others off the list. */
export async function scanOutputStyles(): Promise<OutputStyle[]> {
  const installed = await listEnabledInstalledPlugins()
  const rows = await Promise.all(
    installed.map((plugin) =>
      pluginStyles(plugin).catch((error) => {
        console.warn(`[plugins] the output styles of ${plugin.key} were not read: ${(error as Error).message}`)
        return []
      }),
    ),
  )
  return rows.flat()
}
