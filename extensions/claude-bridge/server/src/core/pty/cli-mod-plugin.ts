import fs from 'node:fs'
import path from 'node:path'
import { APP_ROOT } from '../utils/app-root'

export const CLI_MOD_PLUGIN = path.join(APP_ROOT, 'src/cli-mod')
const CONDITION_MODULES = [
  'bridge-conditions.js',
  'conditions.js',
  'transport.js',
  'exchange.js',
  'input-delivery.js',
  'returned-text.js',
  'composer.js',
  'own-text.js',
  'rewind.js',
  'protocol.js',
  'version.js',
]

/** Materialize the condition-enabled entry in the session's private directory. */
export function createConditionsPlugin(directory: string, created: string[]): string {
  const root = path.join(directory, 'plugin')
  if (created.length) return root
  const write = (relative: string, data: string | Buffer) => {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
    fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' })
    created.push(file)
  }
  write('.claude-plugin/plugin.json', fs.readFileSync(path.join(CLI_MOD_PLUGIN, '.claude-plugin', 'plugin.json')))
  write('hooks/hooks.json', JSON.stringify({ modules: ['./bridge-conditions.js'] }))
  for (const name of CONDITION_MODULES)
    write(`hooks/${name}`, fs.readFileSync(path.join(CLI_MOD_PLUGIN, 'hooks', name)))
  return root
}
