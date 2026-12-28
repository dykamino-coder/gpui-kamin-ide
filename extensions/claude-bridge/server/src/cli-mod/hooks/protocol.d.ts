// Declarations of protocol.js for the server's TypeScript.
export declare const CLI_MOD_PROTOCOL: number
export declare const CLI_MOD_ROUTES: readonly string[]
export declare const STOPPED_BEFORE_RUN: string
export interface ModuleIdentity {
  session: string
  instance: string
  version: string
}
export declare function moduleRequestBody(identity: ModuleIdentity, fields?: Record<string, unknown>): string
export declare function moduleRequest(
  $: {
    http: { fetch(url: string, init: Record<string, unknown>): Promise<{ ok: boolean; status: number; text: string }> }
  },
  state: ModuleIdentity & { socketPath: string },
  route: string,
  fields?: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; text: string }>
export declare function readModuleAnswer(response: { text: string }): any
export declare function readModuleRequest(body: string, session: string): (ModuleIdentity & Record<string, any>) | null
