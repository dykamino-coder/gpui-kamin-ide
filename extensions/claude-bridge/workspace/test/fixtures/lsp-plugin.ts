import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function installLspPlugin(home: string, trace: string) {
  const plugin = path.join(home, '.kbridge', 'plugins', 'cache', 'fixture')
  fs.mkdirSync(path.join(plugin, '.claude-plugin'), { recursive: true })
  fs.copyFileSync(fileURLToPath(new URL('./lsp-server.cjs', import.meta.url)), path.join(plugin, 'server.cjs'))
  fs.writeFileSync(path.join(plugin, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'fixture', lspServers: {
    fixture: { command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/server.cjs'], extensionToLanguage: { '.proof': 'plaintext' },
      env: { BRIDGEWEB_LSP_TRACE: trace }, restartOnCrash: false },
    broken: { command: 'bridgeweb-nonexistent-lsp-fixture', extensionToLanguage: { '.broken': 'plaintext' }, restartOnCrash: false },
  } }))
  fs.writeFileSync(path.join(home, '.kbridge', 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2,
    plugins: { 'fixture@local': [{ installPath: plugin }] } }))
  fs.writeFileSync(path.join(home, '.kbridge', 'settings.json'), JSON.stringify({ enabledPlugins: { 'fixture@local': true } }))
}
