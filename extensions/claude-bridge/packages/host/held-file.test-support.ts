import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { onTestFinished, vi } from 'vitest'

/** As on Windows while a virus scanner has the file open: the first try of the
 *  call on each target is refused. Says how many were. */
export function heldOnce(call: 'rename' | 'link' | 'unlink', fits: (target: string) => boolean = () => true): () => number {
  const native = fs.promises[call] as (...paths: string[]) => Promise<void>
  const met = new Set<string>()
  const spy = vi.spyOn(fs.promises, call).mockImplementation(async (...paths: unknown[]) => {
    const target = String(paths.at(-1))
    if (fits(target) && !met.has(target)) {
      met.add(target)
      throw Object.assign(new Error(`EPERM: operation not permitted, ${call}`), { code: 'EPERM', path: target })
    }
    return native(...paths as string[])
  })
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  syncBuiltinESMExports()
  onTestFinished(() => { spy.mockRestore(); platform.mockRestore(); syncBuiltinESMExports() })
  return () => met.size
}

/** The next file that is opened stays at its `sync` until it is let go; `fail`: the disk refuses it then. */
export function holdNextSync(fail = false): { waiting: Promise<void>; release: () => void; restore: () => void } {
  let arrive!: () => void, release!: () => void
  const waiting = new Promise<void>(resolve => { arrive = resolve })
  const held = new Promise<void>(resolve => { release = resolve })
  const open = fs.promises.open
  const spy = vi.spyOn(fs.promises, 'open').mockImplementationOnce(async (...args) => {
    const file = await open(...args)
    const sync = file.sync.bind(file)
    file.sync = async () => {
      arrive()
      await held
      if (fail) throw new Error('disk full')
      await sync()
    }
    return file
  })
  return { waiting, release, restore: () => spy.mockRestore() }
}
