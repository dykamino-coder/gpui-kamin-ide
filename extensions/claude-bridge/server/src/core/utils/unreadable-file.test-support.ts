import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'

export let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-unreadable-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true })
})

/** Every `operation` on this file fails from now on, as on a broken disk. */
export function fault(file: string, operation: 'statSync' | 'readFileSync') {
  const check = (candidate: unknown) => {
    if (String(candidate) === file) throw Object.assign(new Error('EIO'), { code: 'EIO' })
  }
  const { statSync, readFileSync } = fs
  if (operation === 'statSync')
    vi.spyOn(fs, operation).mockImplementation(
      new Proxy(statSync, {
        apply(target, self, args) {
          check(args[0])
          return Reflect.apply(target, self, args)
        },
      }),
    )
  else
    vi.spyOn(fs, operation).mockImplementation(
      new Proxy(readFileSync, {
        apply(target, self, args) {
          check(args[0])
          return Reflect.apply(target, self, args)
        },
      }),
    )
}

export function seed(file: string, data = '{"keep":true}') {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, data)
}
