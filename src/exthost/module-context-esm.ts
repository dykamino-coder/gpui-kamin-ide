// ESM modules share only their installation's context and graph cache.
import { readFileSync } from "node:fs"
import { dirname, extname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { SourceTextModule, SyntheticModule, type Context, type Module } from "node:vm"

interface Resolution { filename: string; value?: unknown; external: boolean }

export class EsmGraph {
  private readonly modules = new Map<string, Module>()
  private readonly linking = new Map<Module, Promise<void>>()
  private readonly evaluating = new Map<Module, Promise<unknown>>()
  constructor(private readonly context: () => Context,
    private readonly resolve: (id: string, parent: string) => Resolution,
    private readonly require: (filename: string) => unknown) {}

  private isEsm(filename: string): boolean {
    if (extname(filename) === ".mjs") return true
    if (extname(filename) === ".cjs" || extname(filename) === ".json") return false
    let directory = dirname(filename)
    for (;;) {
      try { return (JSON.parse(readFileSync(join(directory, "package.json"), "utf8")) as { type?: string }).type === "module" } catch { /* walk */ }
      const parent = dirname(directory)
      if (parent === directory) return false
      directory = parent
    }
  }

  private module(specifier: string, parent: string): Module {
    const resolution = this.resolve(specifier, parent)
    const filename = resolution.filename
    const cached = this.modules.get(filename)
    if (cached) return cached
    let module: Module
    if (!resolution.external && this.isEsm(filename)) {
      module = new SourceTextModule(readFileSync(filename, "utf8"), {
        identifier: filename, context: this.context(),
        initializeImportMeta: meta => { meta.url = pathToFileURL(filename).href },
        importModuleDynamically: id => this.import(id, filename),
      })
    } else {
      const value = resolution.external ? resolution.value : this.require(filename)
      const object = value && (typeof value === "object" || typeof value === "function") ? value as Record<string, unknown> : {}
      const names = [...new Set(["default", ...Object.keys(object)])]
      module = new SyntheticModule(names, function () {
        this.setExport("default", value)
        for (const key of names) if (key !== "default") this.setExport(key, object[key])
      }, { identifier: filename, context: this.context() })
    }
    this.modules.set(filename, module)
    return module
  }

  async import(specifier: string, parent: string): Promise<Module> {
    const module = this.module(specifier, parent)
    if (module.status === "unlinked") {
      const linking = module.link((id, referencing) => this.module(id, referencing.identifier))
      this.linking.set(module, linking)
    }
    await this.linking.get(module)
    if (module.status === "linked") this.evaluating.set(module, module.evaluate())
    await this.evaluating.get(module)
    return module
  }

  clear(): void { this.modules.clear(); this.linking.clear(); this.evaluating.clear() }
}
