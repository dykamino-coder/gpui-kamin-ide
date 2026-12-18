import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'

type Lifecycle = { directories: Set<string>; manifest?: string; onExit: () => void }
type State = {
  sync: typeof fs.mkdtempSync
  async: typeof fs.promises.mkdtemp
  callback: typeof fs.mkdtemp
  lifecycle?: Lifecycle
}
const key = Symbol.for('bridge.testDirectories')
const shared = fs as typeof fs & { [key: symbol]: State | undefined }
const state = (shared[key] ??= {
  sync: fs.mkdtempSync.bind(fs),
  async: fs.promises.mkdtemp.bind(fs.promises),
  callback: fs.mkdtemp.bind(fs),
})

function lifecycle(registry = process.env.BRIDGE_TEST_DIRECTORY_REGISTRY): Lifecycle {
  const directories = new Set<string>()
  const onExit = () => {
    for (const directory of [...directories].reverse()) {
      try {
        fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 })
      } catch {
        // The runner also reclaims journaled paths after a worker exits.
      }
    }
  }
  process.once('exit', onExit)
  return { directories, onExit, manifest: registry && path.join(registry, `${randomUUID()}.jsonl`) }
}

function register<T extends string | Buffer>(directory: T, prefix: string): T {
  const current = (state.lifecycle ??= lifecycle())
  const absolute = path.resolve(directory.toString())
  try {
    if (current.manifest) {
      fs.appendFileSync(current.manifest, `${JSON.stringify({ directory: absolute, prefix: path.resolve(prefix) })}\n`)
    }
    current.directories.add(absolute)
    return directory
  } catch (error) {
    fs.rmSync(absolute, { recursive: true, force: true })
    throw error
  }
}

export const testDirectorySync = ((...args: Parameters<typeof fs.mkdtempSync>) =>
  register(state.sync(...args), args[0])) as typeof fs.mkdtempSync

export const testDirectory = (async (...args: Parameters<typeof fs.promises.mkdtemp>) =>
  register(await state.async(...args), args[0])) as typeof fs.promises.mkdtemp

type Callback = (error: NodeJS.ErrnoException | null, directory?: string | Buffer) => void
const testDirectoryCallback = ((prefix: string, options: fs.EncodingOption | Callback, callback?: Callback) => {
  const done = typeof options === 'function' ? options : callback!
  const original = state.callback as (
    prefix: string,
    options: fs.EncodingOption | undefined,
    callback: Callback,
  ) => void
  original(prefix, typeof options === 'function' ? undefined : options, (error, directory) => {
    if (error || directory === undefined) return done(error, directory)
    try {
      register(directory, prefix)
    } catch (registrationError) {
      return done(registrationError as NodeJS.ErrnoException)
    }
    done(null, directory)
  })
}) as typeof fs.mkdtemp

export function installTestDirectories(registry: string): () => Promise<void> {
  const current = lifecycle(registry)
  state.lifecycle = current
  process.env.BRIDGE_TEST_DIRECTORY_REGISTRY = registry
  fs.mkdtempSync = testDirectorySync
  fs.promises.mkdtemp = testDirectory
  fs.mkdtemp = testDirectoryCallback
  syncBuiltinESMExports()
  return async () => {
    const failures: unknown[] = []
    for (const directory of [...current.directories].reverse()) {
      try {
        await fs.promises.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
        current.directories.delete(directory)
      } catch (error) {
        failures.push(error)
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Test temporary-directory cleanup failed')
    process.removeListener('exit', current.onExit)
    if (state.lifecycle === current) state.lifecycle = undefined
  }
}
