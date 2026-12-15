import { check } from './report.mjs'

export const sequence = ['Write', 'Read', 'Edit', 'Read', 'Glob', 'Grep']

// Only return verdicts and timings from the page. Never include file contents
// or other chat activity in acceptance diagnostics.
export function observeFiles({ tab, file, before, after, tools, bridge = window.kaminBridge }) {
  const calls = []
  const seen = new Set()
  const pending = new Map()
  const root = file.slice(0, file.lastIndexOf('/'))
  const name = file.slice(root.length + 1)
  let invalid = false
  function expected(tool, input, text, index) {
    if (tool === 'Glob' || tool === 'Grep') {
      if (input.path !== root || !text.split(/\r?\n/).includes(file)) return false
      return tool === 'Glob' ? input.pattern === name :
        input.pattern === after && input.glob === name && input.output_mode === 'files_with_matches'
    }
    if (input.file_path !== file) return false
    if (tool === 'Write') return input.content === before + '\n'
    if (tool === 'Edit') return input.old_string === before && input.new_string === after
    return text === '1\t' + (index === 1 ? before : after) + '\n2\t'
  }
  const stop = bridge.onMcpActivity((id, call) => {
    const { toolName: tool, requestId: key, status, result, durationMs } = call
    if (id !== tab || tool === 'ToolSearch') return
    if (!tools.includes(tool) || !key || invalid) { invalid = true; return }
    if (status === 'pending') {
      if (seen.has(key) || seen.size >= tools.length ||
          (calls.length < 4 && pending.size)) { invalid = true; return }
      seen.add(key)
      pending.set(key, tool)
      return
    }
    if (status !== 'completed' || pending.get(key) !== tool || result?.isError) {
      invalid = true
      return
    }
    pending.delete(key)
    const text = result?.content?.filter(c => c.type === 'text').map(c => c.text).join('\n')
    const valid = !!text && !/^Error:/i.test(text) && expected(tool, call.input ?? {}, text, calls.length)
    calls.push({ tool, valid, durationMs })
  })
  return {
    done: (count = tools.length) => invalid || calls.length >= count,
    finish() {
      stop()
      return { calls, invalid: invalid || pending.size > 0 }
    },
  }
}

export function verifyFiles({ calls, invalid }) {
  check(!invalid && calls.length === sequence.length, 'FILE_ACTIVITY')
  const timings = []
  for (const [i, { tool, valid, durationMs }] of calls.entries()) {
    check(i < 4 ? tool === sequence[i] : ['Glob', 'Grep'].includes(tool) && tool !== calls[i - 1].tool,
      'FILE_SEQUENCE')
    check(valid, 'FILE_TOOL_RESULT_' + i)
    check(Number.isFinite(durationMs) && durationMs >= 0, 'FILE_DURATION')
    timings.push({ tool, clientAndDeliveryMs: durationMs })
  }
  return timings
}

export async function trackFiles(page, options, run) {
  const listener = await page.evaluateHandle(observeFiles, { ...options, tools: sequence })
  let sample
  try {
    await run(count => page.waitForFunction(({ listener, count }) => listener.done(count), { listener, count }, { timeout: 5000 }))
    // The host response and the page event travel over separate sockets.
    await page.waitForFunction(observer => observer.done(), listener, { timeout: 5000 })
      .catch(error => { if (error.name !== 'TimeoutError') throw error })
  } finally {
    try { sample = await listener.evaluate(observer => observer.finish()) }
    finally { await listener.dispose() }
  }
  return verifyFiles(sample)
}
