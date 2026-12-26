import { once } from 'node:events'
import { createServer } from 'node:http'

// A non-forwarding HTTP proxy serves a documentation address without DNS or
// internet access. Node's fetch, redirect checks and streamed body are real.
export async function webFetchFixture(t) {
  const origin = 'http://192.0.2.1'
  const requests = []
  const server = createServer((req, res) => {
    requests.push(req.url)
    if (req.method === 'GET' && req.url === origin + '/start') {
      res.writeHead(302, { location: '/article' }).end()
    } else if (req.method === 'GET' && req.url === origin + '/article') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.write('<nav>discard-menu</nav><h1>Чтение</h1>')
      res.end('<p>Тест <strong>Bridge</strong></p><script>discard-script</script>')
    } else if (req.method === 'GET' && req.url === origin + '/blocked') {
      res.writeHead(302, { location: 'http://localhost/denied' }).end()
    } else res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    return new Promise(resolve => server.close(resolve))
  })
  return { origin, requests, proxy: 'http://127.0.0.1:' + server.address().port }
}
