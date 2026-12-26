// What the form shows, per hook type. An edited hook keeps every other field it
// has (`headers`, `model`, `statusMessage`, `once`…): the form cannot show them.
const COMMON = ['type', 'timeout', 'if']
const SHOWN: Record<string, string[]> = {
  command: ['command', 'args', 'shell', 'host', 'async', 'asyncRewake'], prompt: ['prompt'], agent: ['prompt'],
  http: ['url'], mcp_tool: ['server', 'tool', 'input'],
}

/** A hook as the editor takes it in and gives it back. */
export interface EditedHandler extends Record<string, unknown> {
  type?: string
  timeout?: number
  if?: string
  command?: string
  args?: string[]
  shell?: string
  host?: string
  async?: boolean
  asyncRewake?: boolean
  prompt?: string
  url?: string
  server?: string
  tool?: string
  input?: Record<string, unknown>
}

/** The hook that the editor is opened with; `index`: its place among the saved ones. */
export interface EditedHook { event: string; matcher?: string; handler: EditedHandler; index?: { matcherIdx: number; handlerIdx: number } }

export function notShown(handler: Record<string, unknown> | undefined, type: string): Record<string, unknown> {
  if (!handler) return {}
  const shown = [...COMMON, ...(SHOWN[String(handler.type)] ?? [])]
  // Another type takes only what every type has.
  const kept = handler.type === type ? Object.keys(handler) : ['statusMessage', 'once']
  return Object.fromEntries(kept.filter(key => key in handler && !shown.includes(key)).map(key => [key, handler[key]]))
}
