// An installation-local JS graph. Node's process-wide require/ESM caches never
// own extension source modules; dropping this object releases the whole graph.
import { readFileSync } from "node:fs"
import { createRequire, isBuiltin } from "node:module"
import type * as NodeModule from "node:module"
import { dirname, extname } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { createContext, Script, type Context } from "node:vm"
import { EsmGraph } from "./module-context-esm.js"
import { ModuleGeneration } from "./module-generation.js"

interface CommonModule { exports: unknown; filename: string; loaded: boolean; require?: NodeJS.Require }

export class ExtensionModuleContext {
  readonly generation = new ModuleGeneration()
  private context: Context | undefined
  private readonly modules = new Map<string, CommonModule>()
  private readonly esm: EsmGraph
  private readonly timers = new Set<ReturnType<typeof setTimeout>>()
  private readonly intervals = new Set<ReturnType<typeof setInterval>>()
  private readonly immediates = new Set<ReturnType<typeof setImmediate>>()

  constructor(private readonly vscode: unknown, private readonly kaminide: unknown) {
    this.context = createContext({
      Buffer, process, console, URL, URLSearchParams, TextEncoder, TextDecoder,
      AbortController, AbortSignal, fetch, performance, structuredClone,
      setTimeout: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        this.generation.assertLive()
        const timer = setTimeout(() => { this.timers.delete(timer); fn(...args) }, ms)
        this.timers.add(timer); return timer
      },
      clearTimeout: (timer: ReturnType<typeof setTimeout>) => { this.timers.delete(timer); clearTimeout(timer) },
      setInterval: (fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        this.generation.assertLive()
        const timer = setInterval(fn, ms, ...args); this.intervals.add(timer); return timer
      },
      clearInterval: (timer: ReturnType<typeof setInterval>) => { this.intervals.delete(timer); clearInterval(timer) },
      setImmediate: (fn: (...args: unknown[]) => void, ...args: unknown[]) => {
        this.generation.assertLive()
        const timer = setImmediate(() => { this.immediates.delete(timer); fn(...args) })
        this.immediates.add(timer); return timer
      },
      clearImmediate: (timer: ReturnType<typeof setImmediate>) => { this.immediates.delete(timer); clearImmediate(timer) },
      queueMicrotask: (fn: () => void) => { queueMicrotask(() => { try { this.generation.assertLive(); fn() } catch { /* revoked */ } }) },
    })
    this.context.global = this.context
    this.esm = new EsmGraph(() => this.currentContext(),
      (specifier, parent) => this.resolve(specifier, parent),
      filename => this.require(filename, filename))
  }

  private currentContext(): Context {
    this.generation.assertLive()
    if (!this.context) throw new Error("Extension context released")
    return this.context
  }

  private resolve(specifier: string, parent: string): { filename: string; value?: unknown; external: boolean } {
    this.generation.assertLive()
    if (specifier === "vscode") return { filename: specifier, value: this.generation.api(this.vscode), external: true }
    if (specifier === "kaminide") return { filename: specifier, value: this.generation.api(this.kaminide), external: true }
    const require = createRequire(parent)
    if (specifier === "module" || specifier === "node:module") {
      const builtin = require(specifier) as typeof NodeModule
      return { filename: specifier, external: true, value: new Proxy(builtin, {
        get: (target, key, receiver): unknown => key === "createRequire"
          ? (path: string | URL) => this.makeRequire(path instanceof URL ? fileURLToPath(path) : path)
          : Reflect.get(target, key, receiver),
      }) }
    }
    if (isBuiltin(specifier)) return { filename: specifier, value: require(specifier), external: true }
    const filename = specifier.startsWith("file:") ? fileURLToPath(specifier) : require.resolve(specifier)
    if (extname(filename) === ".node") return { filename, value: require(filename), external: true }
    return { filename, external: false }
  }

  require(specifier: string, parent: string): unknown {
    const resolved = this.resolve(specifier, parent)
    if (resolved.external) return resolved.value
    const filename = resolved.filename
    const previous = this.modules.get(filename)
    if (previous) return previous.exports
    const module: CommonModule = { filename, exports: {}, loaded: false }
    this.modules.set(filename, module)
    try {
      const source = readFileSync(filename, "utf8").replace(/^#![^\n]*(\n|$)/, "$1")
      if (extname(filename) === ".json") module.exports = JSON.parse(source)
      else {
        const require = this.makeRequire(filename)
        module.require = require
        const script = new Script(`(function(exports,require,module,__filename,__dirname){${source}\n})`, {
          filename,
          importModuleDynamically: async specifier => await this.esm.import(specifier, filename),
        })
        const fn = script.runInContext(this.currentContext()) as (...args: unknown[]) => void
        fn.call(module.exports, module.exports, require, module, filename, dirname(filename))
      }
      module.loaded = true
      return module.exports
    } catch (error) { this.modules.delete(filename); throw error }
  }

  private makeRequire(filename: string): NodeJS.Require {
    const native = createRequire(filename)
    return Object.assign((id: string) => this.require(id, filename), {
      resolve: Object.assign((id: string) => this.resolve(id, filename).filename, { paths: (id: string) => native.resolve.paths(id) }),
      // Preserve CommonJS compatibility for packages inspecting require.extensions.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      cache: Object.fromEntries(this.modules), extensions: native.extensions, main: undefined,
    }) as unknown as NodeJS.Require
  }

  async load(filename: string, esm: boolean): Promise<unknown> {
    return esm ? (await this.esm.import(pathToFileURL(filename).href, filename)).namespace : this.require(filename, filename)
  }

  dispose(): void {
    this.generation.revoke()
    for (const timer of this.timers) clearTimeout(timer)
    for (const timer of this.intervals) clearInterval(timer)
    for (const timer of this.immediates) clearImmediate(timer)
    this.timers.clear(); this.intervals.clear(); this.immediates.clear()
    this.modules.clear(); this.esm.clear(); this.context = undefined
  }
}
