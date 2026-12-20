// The browser workspace host's own HTTP routes (sign-in and the preview). Part
// of HTTP_ROUTES (./http-routes.ts); a page that calls only these imports this
// table, not every route of the Bridge server.

export const WORKSPACE_ROUTES = {
  'workspace.session': { method: 'GET', path: '/auth/session', host: 'workspace' },
  'workspace.login': { method: 'POST', path: '/auth/login', host: 'workspace' },
  'workspace.logout': { method: 'POST', path: '/auth/logout', host: 'workspace' },
  'workspace.preview.state': { method: 'GET', path: '/preview/state', host: 'workspace' },
  'workspace.preview.unmount': { method: 'POST', path: '/preview/unmount', host: 'workspace' },
} as const
