import fs from 'node:fs'
import path from 'node:path'

/** Observe readiness as persistent state; arm the watcher before checking it. */
export function waitForFile(file) {
  return new Promise((resolve, reject) => {
    const watcher = fs.watch(path.dirname(file), check)
    watcher.once('error', fail)
    function fail(error) {
      watcher.close()
      reject(error)
    }
    function check() {
      try {
        if (!fs.existsSync(file)) return
        watcher.close()
        resolve()
      } catch (error) {
        fail(error)
      }
    }
    check()
  })
}
