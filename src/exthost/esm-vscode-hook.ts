// ESM counterpart of loader-hook.ts. The CJS hook only patches
// `require('vscode')`; ESM extensions (esbuild `type:module` bundles like
// prettier 12.x) do `import { window } from "vscode"`, which goes through Node's
// ESM resolver and would fail with ERR_MODULE_NOT_FOUND. registerHooks (Node
// 22.15+, synchronous + in-thread, so the load hook can read our keys directly)
// resolves "vscode" to a virtual module that re-exports the live API from a
// global map keyed by the importing extension API identity.
import { registerHooks } from "node:module"
import { fileURLToPath } from "node:url"
import type { VscodeApi } from "./api.js"
import { esmMainUrl, urlForLoad } from "./module-generation.js"

const VIRTUAL_URL = "kaminvscode:"
const GLOBAL_KEY = "__KAMIN_VSCODE_APIS__"
let resolver: (parent: string) => VscodeApi
let installed = false
const apis = new Map<string, VscodeApi>()

/** Each importing extension receives its own API, just like the CJS hook. */
export function installEsmVscodeHook(resolveApi: (parent: string) => VscodeApi): void {
  resolver = resolveApi
  ;(globalThis as Record<string, unknown>)[GLOBAL_KEY] = apis
  if (installed) return
  installed = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier !== "vscode") {
        // A file imported from a load's graph belongs to that load (H29).
        const resolved = nextResolve(specifier, context)
        const url = urlForLoad(resolved.url, context.parentURL)
        return url === resolved.url ? resolved : { ...resolved, url }
      }
      const parent = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : ""
      const api = resolver(parent)
      let key = [...apis].find(([, value]) => value === api)?.[0]
      if (key === undefined) { key = String(apis.size); apis.set(key, api) }
      return { url: VIRTUAL_URL + key, shortCircuit: true }
    },
    load(url, context, nextLoad) {
      if (!url.startsWith(VIRTUAL_URL)) return nextLoad(url, context)
      const key = url.slice(VIRTUAL_URL.length)
      const api = apis.get(key)
      if (!api) throw new Error(`Unknown virtual vscode API: ${key}`)
      const named = Object.keys(api).filter(k => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k))
        .map(k => `export const ${k} = __a[${JSON.stringify(k)}];`).join("\n")
      const source = `const __a = globalThis[${JSON.stringify(GLOBAL_KEY)}].get(${JSON.stringify(key)});\nexport default __a;\n${named}`
      return { format: "module", source, shortCircuit: true }
    },
  })
}

/** The `vscode` API of an unloaded extension: its virtual module has already
 *  read it, so the entry only keeps the old API alive. */
export function forgetEsmApi(api: VscodeApi | undefined): void {
  if (!api) return
  for (const [key, value] of apis) if (value === api) apis.delete(key)
}

/** Load an extension's main module for `load`: ESM (`type:module` manifest or
 *  `.mjs` main) via dynamic import under the load's URL (its `import "vscode"`
 *  hits the hook above); everything else via the CJS `require` path. */
export function loadExtensionModule(mainPath: string, manifest: Record<string, unknown>, requireFrom: (p: string) => unknown, load: number): unknown {
  const isEsm = manifest.type === "module" || mainPath.toLowerCase().endsWith(".mjs")
  return isEsm ? import(/* @vite-ignore */ esmMainUrl(mainPath, load)) : requireFrom(mainPath)
}
