// Each load of an extension owns its module graph (audit H29). Node caches
// modules for the life of the process — CommonJS by file name, ESM by URL —
// so a reinstall over the same path, or a re-enable, would otherwise run the
// code of the first load. CommonJS: the load drops every cached module under
// the extension's root before it requires its main, and its unload drops them
// again. ESM: the main is imported under a URL tagged with the load number,
// and the resolve hook carries that tag to every file the graph imports, so a
// new load evaluates fresh modules. (Node cannot unload an evaluated ESM
// module; an old load's ESM graph stays in memory, unreachable.)
import { isAbsolute, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const LOAD_PARAM = "kamin-load"
let loads = 0

/** A load number unique in this process (ESM URLs are cached process-wide). */
export function nextLoad(): number {
  loads += 1
  return loads
}

/** Whether `file` lies inside `root`. */
export function within(root: string, file: string): boolean {
  const fold = (p: string): string => (process.platform === "win32" ? resolve(p).toLowerCase() : resolve(p))
  const rel = relative(fold(root), fold(file))
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel)
}

interface CachedModule { children: CachedModule[] }

/** Drop every CommonJS module under `root` from `cache`, including the links
 *  other modules keep to them as children. Returns how many were dropped. */
export function evictCommonJs(cache: Record<string, CachedModule | undefined>, root: string): number {
  const gone = new Set<CachedModule>()
  for (const [file, mod] of Object.entries(cache)) {
    if (mod && within(root, file)) {
      gone.add(mod)
      Reflect.deleteProperty(cache, file)
    }
  }
  if (gone.size > 0) {
    for (const mod of Object.values(cache)) {
      if (mod?.children.some((child) => gone.has(child))) mod.children = mod.children.filter((child) => !gone.has(child))
    }
  }
  return gone.size
}

/** The URL an ESM main is imported under for `load`. */
export function esmMainUrl(mainPath: string, load: number): string {
  const url = pathToFileURL(mainPath)
  url.searchParams.set(LOAD_PARAM, String(load))
  return url.href
}

/** The URL a file imported by `parentURL` is loaded under: a file imported
 *  from a load's graph belongs to that load. */
export function urlForLoad(url: string, parentURL: string | undefined): string {
  if (!parentURL?.startsWith("file:") || !url.startsWith("file:")) return url
  const load = new URL(parentURL).searchParams.get(LOAD_PARAM)
  if (load === null) return url
  const child = new URL(url)
  if (child.searchParams.has(LOAD_PARAM)) return url
  child.searchParams.set(LOAD_PARAM, load)
  return child.href
}
