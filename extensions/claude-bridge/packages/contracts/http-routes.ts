// The HTTP route contract lives with the one HTTP client that calls it (the packed SDK carries both).
export {
  type HttpMethod,
  type HttpRoute,
  HTTP_ROUTES,
  type HttpRouteName,
  type RouteParams,
  type RouteQuery,
  routeTarget,
} from '@kamin/bridge-client/http'
