const fs = require('node:fs')
const path = require('node:path')

// This process alone owns the mock. The real workspace transport stays on loopback.
module.exports = root => {
  const original = globalThis.fetch
  globalThis.fetch = async (input, options) => {
    const url = new URL(input.url ?? input)
    if (url.hostname === '127.0.0.1') return original(input, options)
    if (url.origin !== 'https://203.0.113.11') throw new Error('Unexpected fixture destination')
    if (url.pathname === '/slow') {
      return new Promise((_, reject) => {
        options.signal.addEventListener('abort', () => {
          fs.writeFileSync(path.join(root, 'abort-seen'), 'yes')
          reject(options.signal.reason)
        }, { once: true })
        fs.writeFileSync(path.join(root, 'fetch-started'), 'yes')
      })
    }
    if (url.pathname === '/page') {
      return new Response('<nav>menu</nav><h1>Пример</h1>', { headers: { 'content-type': 'text/html' } })
    }
    if (url.pathname === '/deny') return new Response('private', { status: 403 })
    if (url.pathname === '/huge') return new Response('private', { headers: { 'content-length': '50000000' } })
    const location = { '/go': '/page', '/blocked': 'http://localhost/', '/loop': '/loop' }[url.pathname]
    if (!location) throw new Error('Unknown fixture')
    return new Response(null, { status: 302, headers: { location } })
  }
}
