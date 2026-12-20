import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { syncBuiltinESMExports } from 'node:module'

const realpath = fs.realpathSync.native
const resolve = (value) => path.resolve(value instanceof URL ? fileURLToPath(value) : String(value))
const inside = (root, value) => {
  const relative = path.relative(root, value)
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))
}

// Resolve existing ancestors too, so a junction inside the test home cannot
// redirect a newly created file into the operator's profile. Metadata only.
function canonical(value) {
  let current = resolve(value)
  const suffix = []
  for (;;) {
    try {
      return path.join(realpath(current), ...suffix.reverse())
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error
      const parent = path.dirname(current)
      if (parent === current) return resolve(value)
      suffix.push(path.basename(current))
      current = parent
    }
  }
}

/** Block before writing; unrelated processes never participate in this guard. */
export function installHomeWriteGuard(realHome, isolatedHome, onViolation = () => {}) {
  const owner = canonical(realHome)
  const isolated = canonical(isolatedHome)
  const restores = []
  function check(value, operation) {
    if (typeof value === 'number') return // descriptors were checked at open
    // ConPTY opens named pipes through fs; they are not profile files.
    if (process.platform === 'win32' && /^\\\\[.?]\\pipe\\/i.test(String(value))) return
    const lexical = resolve(value)
    const physical = canonical(value)
    for (const candidate of [lexical, physical]) {
      if (inside(owner, candidate) && !inside(isolated, candidate)) {
        const error = new Error(`Bridge home sentinel: blocked real-home write (${operation})`)
        onViolation(error)
        throw error
      }
    }
  }
  const writes = (flags) =>
    typeof flags === 'number'
      ? Boolean(
          flags &
          (fs.constants.O_WRONLY |
            fs.constants.O_RDWR |
            fs.constants.O_CREAT |
            fs.constants.O_TRUNC |
            fs.constants.O_APPEND),
        )
      : /[wa+]/.test(flags ?? 'r')
  function wrap(target, name, indices, condition = () => true) {
    const original = target[name]
    if (!original) return
    target[name] = function (...args) {
      try {
        if (condition(args)) for (const index of indices) check(args[index], name)
      } catch (error) {
        if (target === fs.promises) return Promise.reject(error)
        if (!name.endsWith('Sync') && typeof args.at(-1) === 'function') {
          queueMicrotask(() => args.at(-1)(error))
          return
        }
        throw error
      }
      return Reflect.apply(original, this, args)
    }
    restores.push(() => {
      target[name] = original
    })
  }
  for (const target of [fs, fs.promises]) {
    for (const suffix of target === fs ? ['', 'Sync'] : ['']) {
      for (const name of [
        'appendFile',
        'writeFile',
        'mkdir',
        'mkdtemp',
        'rm',
        'rmdir',
        'unlink',
        'truncate',
        'chmod',
        'chown',
        'lchmod',
        'lchown',
        'utimes',
        'lutimes',
      ]) {
        wrap(target, name + suffix, [0])
      }
      for (const name of ['copyFile', 'cp', 'symlink']) wrap(target, name + suffix, [1])
      // A hard link would let a later write bypass path-based checks.
      wrap(target, 'link' + suffix, [0, 1])
      wrap(target, 'rename' + suffix, [0, 1])
      wrap(target, 'open' + suffix, [0], (args) => writes(args[1]))
      wrap(target, 'readFile' + suffix, [0], (args) => writes(args[1]?.flag))
    }
  }
  wrap(fs, 'createWriteStream', [0])
  wrap(fs, 'createReadStream', [0], (args) => writes(args[1]?.flags))
  syncBuiltinESMExports()
  return () => {
    for (const restore of restores.reverse()) restore()
    syncBuiltinESMExports()
  }
}
