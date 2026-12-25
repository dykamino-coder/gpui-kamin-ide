// The shipped IDE page as KaminIDE serves it (extension/src/webview-html.ts):
// the page with its script and styles URL pointed at its pages folder, and
// that folder. The page alone no longer carries its script.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const builtin = fileURLToPath(new URL('../../../../builtin-extensions/claude-bridge/', import.meta.url))
const TYPES = { '.js': 'text/javascript', '.css': 'text/css' }

export async function serveShippedPage(page = 'chat.html') {
  const html = (await readFile(path.join(builtin, page), 'utf8')).split('%BRIDGE_ASSET_BASE%').join('/pages')
  const server = createServer(async (req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://page.invalid')
    if (pathname.startsWith('/pages/')) {
      const file = path.join(builtin, 'pages', path.basename(pathname))
      try {
        const body = await readFile(file)
        res.setHeader('Content-Type', TYPES[path.extname(file)] ?? 'application/octet-stream')
        res.end(body)
      } catch {
        res.statusCode = 404
        res.end()
      }
      return
    }
    res.setHeader('Content-Type', 'text/html')
    res.end(html)
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  return server
}
