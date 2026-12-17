// The browser workspace page's one HTTP client: the workspace host's declared
// routes (sign-in, preview), with the page's session cookie.
import { BridgeHttp } from '@kamin/bridge-client/transport/http'

export const workspaceHttp = new BridgeHttp(location.origin, undefined, { session: true })
