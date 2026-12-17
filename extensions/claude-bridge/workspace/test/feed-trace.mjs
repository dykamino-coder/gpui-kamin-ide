// Trace is reduced in memory to timing aggregates; no journal text is saved.
export async function traceFrames(page, exercise) {
  const cdp = await page.context().newCDPSession(page)
  const completed = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve))
  await cdp.send('Tracing.start', { categories: 'toplevel,devtools.timeline,disabled-by-default-devtools.timeline.frame',
    transferMode: 'ReturnAsStream' })
  await exercise()
  await cdp.send('Tracing.end')
  const { stream } = await completed
  let json = ''
  for (;;) {
    const chunk = await cdp.send('IO.read', { handle: stream })
    json += chunk.data
    if (chunk.eof) break
  }
  await cdp.send('IO.close', { handle: stream })
  const events = JSON.parse(json).traceEvents
  const main = events.find(e => e.name === 'thread_name' && e.args?.name === 'CrRendererMain')
  const thread = events.filter(e => e.pid === main?.pid && e.tid === main?.tid)
  const names = Object.entries(thread.reduce((counts, e) => {
    counts[e.name] = (counts[e.name] ?? 0) + 1; return counts
  }, {})).sort((a, b) => b[1] - a[1]).slice(0, 25)
  const tasks = thread.filter(e => e.ph === 'X' && /RunTask$/.test(e.name))
  const frames = thread.filter(e => e.name === 'BeginMainThreadFrame').map(e => e.ts).sort((a, b) => a - b)
  const frameCosts = cpu => frames.slice(1).map((end, i) => tasks.reduce((sum, task) => {
    const overlap = Math.max(0, Math.min(end, task.ts + task.dur) - Math.max(frames[i], task.ts))
    return sum + overlap * (cpu && typeof task.tdur === 'number' ? task.tdur / task.dur : 1)
  }, 0) / 1000).sort((a, b) => a - b)
  const samples = frameCosts(true), wall = frameCosts(false)
  const longest = [...tasks].sort((a, b) => b.dur - a.dur).slice(0, 5).map(task => ({ ms: task.dur / 1000,
    work: Object.entries(thread.filter(e => e.ph === 'X' && e.ts >= task.ts && e.ts + e.dur <= task.ts + task.dur)
      .reduce((sum, e) => { sum[e.name] = (sum[e.name] ?? 0) + e.dur / 1000; return sum }, {}))
      .sort((a, b) => b[1] - a[1]).slice(0, 8) }))
  return { samples: samples.length, maxFrameCpuMs: samples.at(-1),
    maxFrameWallMs: wall.at(-1), threadClock: tasks.every(task => typeof task.tdur === 'number'),
    p95FrameCpuMs: samples[Math.floor(samples.length * 0.95)], taskCount: tasks.length, names, longest,
    render: await page.evaluate(() => window.chatPerfSummary?.()),
    maxDrawn: await page.locator('[data-row-key]').count() }
}
