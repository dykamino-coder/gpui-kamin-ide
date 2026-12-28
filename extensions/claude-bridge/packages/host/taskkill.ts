// The Windows tree killer. It waits on WMI, which serves one caller after
// another: one run takes about two seconds for any number of roots, six runs at
// once took five to fifteen. So stops asked for together share one run.
import type { spawn as nodeSpawn } from 'node:child_process'

export interface Stop {
  pid: number
  end(outcome: { tree: true; via: 'tree' }): void
  /** The tree killer did not do it: the root is ended directly. */
  fail(reason: string): void
  /** Its deadline passed before the run ended. */
  gaveUp: () => void
}

/** Stops of this turn of the event loop, by the function that starts taskkill. */
const asked = new Map<typeof nodeSpawn, Stop[]>()

function endTogether(spawn: typeof nodeSpawn, stops: Stop[]): void {
  const failAll = (reason: string): void => stops.forEach((stop) => stop.fail(reason))
  let killer: ReturnType<typeof nodeSpawn>
  try {
    const roots = stops.flatMap(({ pid }) => ['/pid', String(pid)])
    killer = spawn('taskkill', [...roots, '/T', '/F'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
  } catch (error) {
    failAll(`taskkill could not start: ${String(error)}`)
    return
  }
  let waiting = stops.length
  for (const stop of stops)
    stop.gaveUp = () => {
      if (--waiting === 0) killer.kill()
    }
  let errors = ''
  killer.stderr?.on('data', (chunk: Buffer) => (errors += chunk.toString('latin1')))
  killer.once('error', (error) => failAll(`taskkill could not start: ${error.message}`))
  killer.once('close', (code) => {
    // Its errors name the pid of each root it did not end, in every language.
    const named = new Set(errors.match(/\d+/g)?.map(Number))
    const known = stops.some(({ pid }) => named.has(pid))
    for (const stop of stops)
      if (code === 0 || (known && !named.has(stop.pid))) stop.end({ tree: true, via: 'tree' })
      else stop.fail(`taskkill exited with ${code}`)
  })
}

/** Ends the stop's tree together with every other one asked for in this turn. */
export function askTaskkill(spawn: typeof nodeSpawn, stop: Stop): void {
  const together = asked.get(spawn)
  if (together) {
    together.push(stop)
    return
  }
  const stops = [stop]
  asked.set(spawn, stops)
  queueMicrotask(() => {
    asked.delete(spawn)
    endTogether(spawn, stops)
  })
}
