// Installation publishes a fresh host cache directory even for identical
// files. Preserve its exact path in the snapshot and in immutable CLI copies.
// Only the decision to replace a running process uses relative host paths.
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'

export async function pluginRoots(directory: string) {
  const roots = new Map<string, string>()
  try {
    const index = JSON.parse(await fsp.readFile(path.join(directory, 'plugins.json'), 'utf8'))
    for (const { dirName, sourceRoot } of index)
      if (typeof sourceRoot === 'string' && sourceRoot) roots.set(dirName, sourceRoot)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  return roots
}

/** Proxy manifests and source maps are generated JSON. Module declarations,
 *  their order and executable files retain their byte identity. */
export function pluginInput(file: string, root: string | undefined, bytes: Buffer, raw: string): string {
  const relative = (value: string) => (root ? value.replaceAll(root, '${CLAUDE_PLUGIN_ROOT}') : value)
  let content: string
  if (file === '.claude-plugin/plugin.json') {
    const manifest = JSON.parse(bytes.toString())
    delete manifest.version
    content = JSON.stringify(manifest)
  } else if (file === '.bridge-component-sources.json') {
    const sources = JSON.parse(bytes.toString())
    content = JSON.stringify(
      Object.keys(sources)
        .sort()
        .map((key) => [key, relative(sources[key])]),
    )
  } else if (
    root &&
    file.toLowerCase().endsWith('.md') &&
    /^(skills|commands|agents|rules|output-styles)\//.test(file)
  ) {
    content = relative(bytes.toString())
  } else return raw
  return crypto.createHash('sha256').update(content).digest('hex')
}
