import type { HookExecutionResult, HookInputPayload, HttpHookHandler } from './types'

/** Original HTTP hooks with native argument conditions are relayed by the server. */
export async function dispatchHttp(
  handler: HttpHookHandler,
  payload: HookInputPayload,
  start: number,
  timeoutMs: number,
): Promise<HookExecutionResult> {
  const response = await fetch(handler.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...expandedHttpHeaders(handler.headers, handler.allowedEnvVars),
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const stdout = await response.text()
  return {
    stdout,
    stderr: '',
    exitCode: response.ok ? 0 : 1,
    outcome: response.ok ? 'success' : 'error',
    durationMs: Date.now() - start,
    httpStatus: response.status,
  }
}

/** HTTP hooks expand only the variables explicitly allowed in their declaration. */
export function expandedHttpHeaders(
  headers: Record<string, string> = {},
  allowed: string[] = [],
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, braced: string, plain: string) =>
        allowed.includes(braced ?? plain) ? (process.env[braced ?? plain] ?? '') : '',
      ),
    ]),
  )
}
