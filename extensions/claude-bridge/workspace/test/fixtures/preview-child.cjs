// Isolated real shared MCP handler graph; no operator HOME or credentials.
const path = require('node:path')
const { createSharedBackend } = require('../../dist/runtime.cjs')

async function main() {
  const { createBrowserEnvironment, createAppAssetHandler, startWorkspaceServer, WorkspaceAuth, WorkspacePreview, WorkspaceFiles, TerminalWorkspaceBackend, withBrowserServer, withWorkspaceShell } = await import('../../dist/index.js')
  const [root, upstream] = process.argv.slice(2)
  // Fail only the receipt replacement requested by submission-restart.
  // The draft and all other files keep their real filesystem operations.
  const fs = require('node:fs/promises')
  const rename = fs.rename
  const journal = path.join(root, 'storage', 'workspace-submissions-v2.json')
  fs.rename = async (from, to) => {
    if (to === journal && await fs.stat(journal + '.block-rename').then(() => true, () => false)) {
      await fs.writeFile(journal + '.refused', '')
      throw new Error('Fixture blocked receipt replacement')
    }
    return rename(from, to)
  }
  if (process.env.TEST_MCP_REGISTRY) {
    const original = globalThis.fetch
    let revision = 0
    globalThis.fetch = async (input, options) => {
      const url = new URL(input.url ?? input)
      if (url.origin !== 'https://api.anthropic.com' || url.pathname !== '/mcp-registry/v0/servers') {
        return original(input, options)
      }
      if (url.searchParams.get('cursor') === 'second') return Response.json([{ name: 'last' }])
      const name = 'first-' + ++revision
      await new Promise(resolve => setTimeout(resolve, 100))
      return Response.json({ servers: [{ server: { name } }], metadata: { nextCursor: 'second' } })
    }
  }
  const preview = new WorkspacePreview()
  const browser = createBrowserEnvironment({ root, preview })
  const token = 'synthetic-preview-token'
  const backend = createSharedBackend({ root, storage: path.join(root, 'storage'), serverUrl: upstream,
    token, version: 'fixture', environment: browser.environment })
  const shell = browser.wrap(withBrowserServer(withWorkspaceShell(backend, path.join(root, 'storage', 'workspace-shell.json')), { serverUrl: upstream, token }))
  const files = process.env.TEST_FILE_PANEL ? new WorkspaceFiles(shell, {
    root, onWatchError(error) { process.stderr.write(String(error.code)) },
  }) : undefined
  const host = files ? {
    attach(view) {
      const attachment = files.attach(view)
      return {
        receive: frame => attachment.receive(frame),
        dispose() {
          attachment.dispose()
          if (process.connected) process.send({ detached: true })
        },
      }
    },
  } : shell
  const terminals = process.env.TEST_TERMINALS ? new TerminalWorkspaceBackend(host, root) : undefined
  const server = await startWorkspaceServer({ backend: terminals ?? host, preview, port: 0,
    auth: new WorkspaceAuth(token, async () => ({ id: 'fixture' }), undefined, Date.now,
      process.env.TEST_PERSISTENT_AUTH ? { secret: 'fixture-only', file: path.join(root, 'storage', 'sessions.json') } : undefined),
    serveApp: await createAppAssetHandler(path.resolve(__dirname, '../../../webview/dist/browser')) })
  process.on('message', async message => {
    if (message === 'fixture-memory' && global.gc) {
      global.gc()
      process.send({ memory: process.memoryUsage() })
      return
    }
    if (message === 'fixture-log') {
      console.warn('Fixture log entry', token)
      return
    }
    if (message !== 'shutdown') return
    await server.close()
    terminals?.dispose()
    files?.dispose()
    backend.dispose()
    process.disconnect()
  })
  process.send({ origin: server.origin })
}
main().catch(error => {
  process.exitCode = 1
  // Only the error's name and message: no runtime payload leaves the child.
  const failed = String(error instanceof Error ? `${error.name}: ${error.message}` : error).slice(0, 500)
  process.send({ failed }, () => process.disconnect())
})
