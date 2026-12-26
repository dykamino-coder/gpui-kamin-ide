// Keeps what V8 compiled of the extensions between starts. A file of 3 MB takes
// 55 ms to compile before its first line runs. Node drops an entry whose file
// or whose own version changed.
import { constants, enableCompileCache, flushCompileCache } from "node:module"
import { join } from "node:path"

/** Call before the first extension loads. Without a cache everything works as before. */
export function keepCompiledCode(cacheDir: string | undefined): void {
  if (!cacheDir) return
  const { status, message } = enableCompileCache(join(cacheDir, "compiled-code"))
  if (status === constants.compileCacheStatus.FAILED) console.warn("[exthost] compiled code is not kept:", message)
}

/** The shell ends this process without a goodbye, so the new entries are written now. */
export function flushCompiledCode(): void {
  flushCompileCache()
}
