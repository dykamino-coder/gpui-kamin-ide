// Every HTTP route a Bridge client calls, declared once: its method and path.
// Clients call a route only by its name here, through the one HTTP client
// (BridgeHttp.call in ./http.ts); a test holds every entry to a route
// the server (or, for `workspace`, the browser workspace host) registers.

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
export interface HttpRoute {
  readonly method: HttpMethod
  /** `:name` segments are filled from the call's params, each encoded. */
  readonly path: string
  /** Served by the browser workspace host, not the Bridge server. */
  readonly host?: 'workspace'
}

const get = <P extends string>(path: P) => ({ method: 'GET', path }) as const
const post = <P extends string>(path: P) => ({ method: 'POST', path }) as const

export const HTTP_ROUTES = {
  // Dashboard sign-in
  'dashboard.session': get('/api/dashboard/auth/session'),
  'dashboard.login': post('/api/dashboard/auth/login'),
  'dashboard.logout': post('/api/dashboard/auth/logout'),
  // Server state
  'server.version': get('/api/bridge-version'),
  'server.health': get('/health'),
  'download.check': get('/api/download/check'),
  'dashboard.status': get('/api/dashboard/status'),
  'dashboard.config': get('/api/dashboard/config'),
  'dashboard.health.refresh': post('/api/dashboard/health/refresh'),
  'dashboard.network.read': get('/api/dashboard/network-check'),
  'dashboard.network.run': post('/api/dashboard/network-check'),
  'dashboard.network.custom.read': get('/api/dashboard/network-check/custom'),
  'dashboard.network.custom.run': post('/api/dashboard/network-check/custom'),
  'dashboard.proxy.read': get('/api/dashboard/proxy-settings'),
  'dashboard.proxy.update': { method: 'PUT', path: '/api/dashboard/proxy-settings' },
  'dashboard.proxy.reset': { method: 'DELETE', path: '/api/dashboard/proxy-settings' },
  'dashboard.proxy.cert': post('/api/dashboard/proxy-settings/cert'),
  'dashboard.proxy.certInfo': get('/api/dashboard/proxy-settings/cert'),
  // Engines and accounts
  'dashboard.engines': get('/api/dashboard/engines'),
  'dashboard.engine.set': { method: 'PUT', path: '/api/dashboard/engines/:id' },
  'engine.account': get('/api/engines/:id/account/status'),
  'engine.limits': get('/api/engines/:id/account/limits'),
  'engine.login': post('/api/engines/:id/account/login'),
  'engine.login.cancel': post('/api/engines/:id/account/cancel'),
  'engine.logout': post('/api/engines/:id/account/logout'),
  'dashboard.account': get('/api/dashboard/account'),
  'dashboard.usage': get('/api/dashboard/usage'),
  'dashboard.auth-status': get('/api/dashboard/auth-status'),
  'codex.limits': get('/api/dashboard/codex/limits'),
  'codex.account': get('/api/dashboard/codex/account'),
  'codex.login': post('/api/dashboard/codex/login'),
  'codex.login.cancel': post('/api/dashboard/codex/login/cancel'),
  'codex.logout': post('/api/dashboard/codex/logout'),
  // Sessions, requests and statistics
  'dashboard.sessions': get('/api/dashboard/sessions'),
  'dashboard.session.kill': post('/api/dashboard/sessions/:id/kill'),
  'dashboard.session.delete': { method: 'DELETE', path: '/api/dashboard/sessions/:id' },
  'dashboard.mcp-report': get('/api/dashboard/mcp-report'),
  'dashboard.stats': get('/api/dashboard/stats'),
  'dashboard.stats.timeseries': get('/api/dashboard/stats/timeseries'),
  'dashboard.stats.users': get('/api/dashboard/stats/users-overview'),
  'dashboard.requests': get('/api/dashboard/requests'),
  'dashboard.requests.clear': { method: 'DELETE', path: '/api/dashboard/requests' },
  'dashboard.requests.delete': { method: 'DELETE', path: '/api/dashboard/requests/filter' },
  'dashboard.request': get('/api/dashboard/requests/:id'),
  'dashboard.user-chat': get('/api/dashboard/user-chat/:user'),
  'dashboard.users': get('/api/dashboard/users'),
  'dashboard.user.requests': get('/api/dashboard/users/:user/requests'),
  'dashboard.costs': get('/api/dashboard/costs'),
  'dashboard.errors.count': get('/api/dashboard/errors/count'),
  'dashboard.errors.timeseries': get('/api/dashboard/errors/timeseries'),
  'dashboard.errors.recent': get('/api/dashboard/errors/recent'),
  'dashboard.transcripts': get('/api/dashboard/transcripts'),
  'dashboard.transcript': get('/api/dashboard/transcripts/:id'),
  'conversation.delete': { method: 'DELETE', path: '/api/conversations/:id' },
  // API tokens
  'tokens.list': get('/api/dashboard/tokens'),
  'tokens.create': post('/api/dashboard/tokens'),
  'tokens.resolve': post('/api/dashboard/tokens/resolve'),
  'token.update': { method: 'PATCH', path: '/api/dashboard/tokens/:id' },
  'token.delete': { method: 'DELETE', path: '/api/dashboard/tokens/:id' },
  'token.sessions': get('/api/dashboard/tokens/:id/sessions'),
  // Hooks
  'hooks.library': get('/api/hooks/library'),
  'hooks.log': get('/api/hooks/log'),
  'hooks.log.clear': post('/api/hooks/log/clear'),
  'hooks.active': get('/api/hooks/active/:sessionId'),
  'hooks.test': post('/api/hooks/test'),
  'hooks.emit': post('/api/hooks/emit/:event'),
  // Customization sync, by the token's hash
  'sync.user': post('/api/sync/:tokenId/user'),
  'sync.project': post('/api/sync/:tokenId/project'),
  'sync.remove': { method: 'DELETE', path: '/api/sync/:tokenId' },
  // Browser workspace host
  'workspace.session': { method: 'GET', path: '/auth/session', host: 'workspace' },
  'workspace.login': { method: 'POST', path: '/auth/login', host: 'workspace' },
  'workspace.logout': { method: 'POST', path: '/auth/logout', host: 'workspace' },
  'workspace.preview.state': { method: 'GET', path: '/preview/state', host: 'workspace' },
  'workspace.preview.unmount': { method: 'POST', path: '/preview/unmount', host: 'workspace' },
} as const satisfies Record<string, HttpRoute>

export type HttpRouteName = keyof typeof HTTP_ROUTES

type ParamsOf<P extends string> = P extends `${string}:${infer K}/${infer Rest}`
  ? K | ParamsOf<`/${Rest}`>
  : P extends `${string}:${infer K}`
    ? K
    : never
/** The `:name` segments of a route. */
export type RouteParams<N extends HttpRouteName> = ParamsOf<(typeof HTTP_ROUTES)[N]['path']>
export type RouteQuery = Record<string, string | number | boolean | undefined>

/** The method and path of `name`, its params encoded in and `query` appended (undefined entries dropped). */
export function routeTarget<N extends HttpRouteName>(
  name: N,
  ...[params, query]: [RouteParams<N>] extends [never]
    ? [params?: undefined, query?: RouteQuery]
    : [params: { readonly [K in RouteParams<N>]: string }, query?: RouteQuery]
): { method: HttpMethod; path: string } {
  const route: HttpRoute = HTTP_ROUTES[name]
  const filled = route.path.replace(/:([A-Za-z]+)/g, (_, key: string) => {
    const value = (params as Record<string, string> | undefined)?.[key]
    if (value === undefined) throw new Error(`Route ${name} needs ${key}`)
    return encodeURIComponent(value)
  })
  const text = Object.entries(query ?? {})
    .filter((entry): entry is [string, string | number | boolean] => entry[1] !== undefined)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`)
    .join('&')
  return { method: route.method, path: text ? `${filled}?${text}` : filled }
}
