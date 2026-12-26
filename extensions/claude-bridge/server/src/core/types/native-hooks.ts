/** Set by an engine driver whose CLI speaks its own hook protocol (not Claude
 *  Code's): the shared hook route (hooks/routes.ts) hands it the engine's event
 *  and payload, and the returned object is the hook's stdout JSON (undefined:
 *  nothing). A throw answers HTTP 500, so the relay applies its per-event failure
 *  answer. `signal` ends when the CLI stops waiting for the answer. */
export type NativeHooks = (
  event: string,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
) => object | undefined | Promise<object | undefined>
