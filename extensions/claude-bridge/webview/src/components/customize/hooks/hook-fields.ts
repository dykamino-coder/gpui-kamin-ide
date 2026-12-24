// What the form shows, per hook type. An edited hook keeps every other field it
// has (`headers`, `model`, `statusMessage`, `once`…): the form cannot show them.
const COMMON = ['type', 'timeout', 'if']
const SHOWN: Record<string, string[]> = {
  command: ['command', 'args', 'shell', 'host', 'async', 'asyncRewake'], prompt: ['prompt'], agent: ['prompt'],
  http: ['url'], mcp_tool: ['server', 'tool', 'input'],
}
export function notShown(handler: Record<string, unknown> | undefined, type: string): Record<string, unknown> {
  if (!handler) return {}
  const shown = [...COMMON, ...(SHOWN[String(handler.type)] ?? [])]
  // Another type takes only what every type has.
  const kept = handler.type === type ? Object.keys(handler) : ['statusMessage', 'once']
  return Object.fromEntries(kept.filter(key => key in handler && !shown.includes(key)).map(key => [key, handler[key]]))
}
