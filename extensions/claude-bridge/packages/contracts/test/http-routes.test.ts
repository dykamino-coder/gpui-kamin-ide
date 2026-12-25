import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { HTTP_ROUTES, routeTarget, type HttpRoute } from '@kamin/bridge-contracts/http-routes'

const bridge = fileURLToPath(new URL('../../../', import.meta.url))

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'ui' || entry.name === 'node_modules' ? [] : sources(path)
    return /\.ts$/.test(entry.name) && !/\.test\.ts$|\.test-support\.ts$/.test(entry.name) ? [path] : []
  })
}

/** METHOD path of every route the server registers or documents in its API
 *  contract (op(...): routes registered in a loop), `:name` segments as `:`. */
function registered(): Set<string> {
  const found = new Set<string>()
  const registration = /\b(?:app\.|api\.|op\(\s*')(get|post|put|patch|delete|GET|POST|PUT|PATCH|DELETE)'?(?:\(|,)\s*'(\/[^']*)'/g
  for (const file of sources(join(bridge, 'server/src/core'))) {
    for (const [, method, path] of readFileSync(file, 'utf8').matchAll(registration)) {
      found.add(`${method!.toUpperCase()} ${path!.replace(/:[A-Za-z]+/g, ':')}`)
    }
  }
  return found
}

describe('HTTP route contract', () => {
  it('declares only routes the server or the workspace host serves', () => {
    const server = registered()
    const workspace = readFileSync(join(bridge, 'workspace/src/server.ts'), 'utf8')
    const missing = Object.entries(HTTP_ROUTES as Record<string, HttpRoute>).filter(([, route]) =>
      route.host === 'workspace'
        ? !workspace.includes(`'${route.path}'`)
        : !server.has(`${route.method} ${route.path.replace(/:[A-Za-z]+/g, ':')}`),
    )
    expect(missing.map(([name]) => name)).toEqual([])
  })

  it('fills params encoded and drops absent query entries', () => {
    expect(routeTarget('engine.account', { id: 'a/b' }, { force: true, engine: undefined })).toEqual({
      method: 'GET',
      path: '/api/engines/a%2Fb/account/status?force=true',
    })
    expect(routeTarget('dashboard.stats')).toEqual({ method: 'GET', path: '/api/dashboard/stats' })
    // @ts-expect-error a route with params needs them
    expect(() => routeTarget('token.update')).toThrow('Route token.update needs id')
  })
})
