// Executed only in the disposable acceptance HOME. Preserve existing hooks and
// other plugin registrations on the test volume.
const fs = require('node:fs')
const path = require('node:path')
const home = require('node:os').homedir()
const { name, script, manifest } = JSON.parse(fs.readFileSync(0, 'utf8'))
if (!['acceptance-lsp', 'acceptance-monitor'].includes(name)) throw new Error('Unexpected fixture')
const config = path.join(home, '.kbridge')
const plugins = path.join(config, 'plugins')
const installPath = path.join(plugins, 'cache', name)
const key = name + '@local'
function merge(file, field, value, initial = {}) {
  const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : initial
  current[field] = { ...current[field], [key]: value }
  fs.writeFileSync(file, JSON.stringify(current))
}
fs.mkdirSync(path.join(installPath, '.claude-plugin'), { recursive: true })
fs.writeFileSync(path.join(installPath, 'peer.cjs'), script, { flag: 'wx' })
fs.writeFileSync(path.join(installPath, '.claude-plugin', 'plugin.json'),
  JSON.stringify({ name, ...manifest }), { flag: 'wx' })
if (name === 'acceptance-lsp') {
  const dir = path.join(installPath, 'output-styles')
  fs.mkdirSync(dir)
  fs.writeFileSync(path.join(dir, 'brief.md'), '---\ndescription: Short replies\n---\nBe concise.', { flag: 'wx' })
}
merge(path.join(plugins, 'installed_plugins.json'), 'plugins', [{ installPath }], { version: 2 })
merge(path.join(config, 'settings.json'), 'enabledPlugins', true)
