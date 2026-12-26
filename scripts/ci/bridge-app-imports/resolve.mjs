// Resolution of a module specifier to the final file, the way the compiler does it.
//
// Every tsconfig of the scanned packages is loaded with its `extends` chain, so
// `paths` aliases, `baseUrl` and the module resolution mode apply exactly as in
// the packages' own type checks. The result is a real path: an alias, a
// re-spelled relative path or a symlink that reaches the same file gives the
// same answer.
import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

const SKIPPED_DIRS = new Set(["node_modules", "dist", "out", "coverage"]);
const PROBES = [".ts", ".tsx", ".d.ts", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"];
const REWRITES = [[/\.js$/, [".ts", ".tsx"]], [/\.jsx$/, [".tsx"]], [/\.mjs$/, [".mts"]], [/\.cjs$/, [".cts"]]];

const slash = (file) => file.replaceAll("\\", "/");
const isFile = (file) => existsSync(file) && statSync(file).isFile();
const real = (file) => slash(realpathSync.native(file));

function configFiles(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name) && !entry.name.startsWith(".")) {
        configFiles(path.join(dir, entry.name), found);
      }
    } else if (/^tsconfig(\..+)?\.json$/.test(entry.name)) {
      found.push(path.join(dir, entry.name));
    }
  }
  return found;
}

function loadConfig(file) {
  const read = ts.readConfigFile(file, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(read.config ?? {}, ts.sys, path.dirname(file),
    undefined, file);
  return {
    dir: slash(path.dirname(file)),
    primary: path.basename(file) === "tsconfig.json",
    options: parsed.options,
    files: new Set(parsed.fileNames.map((name) => slash(path.resolve(name)).toLowerCase())),
  };
}

// A relative specifier the compiler does not resolve (an asset, a query suffix,
// a missing extension under NodeNext) still names a file: find it on disk.
function probe(base) {
  const clean = base.replace(/[?#].*$/, "");
  if (isFile(clean)) return clean;
  for (const extension of PROBES) if (isFile(clean + extension)) return clean + extension;
  for (const [pattern, extensions] of REWRITES) {
    for (const extension of extensions) {
      const candidate = clean.replace(pattern, extension);
      if (candidate !== clean && isFile(candidate)) return candidate;
    }
  }
  for (const extension of PROBES) {
    const index = path.join(clean, `index${extension}`);
    if (isFile(index)) return index;
  }
  return null;
}

// The fixed head of a template specifier: every file under it may be loaded.
function prefixTarget(dir, head) {
  const whole = head.endsWith("/");
  const folder = path.resolve(dir, whole ? head : path.posix.dirname(head));
  const base = existsSync(folder) ? real(folder) : slash(folder);
  return { file: `${base}/${whole ? "" : path.posix.basename(head)}*`, exists: true };
}

export class Resolver {
  /** @param {string[]} packageDirs absolute directories of the scanned packages */
  constructor(packageDirs) {
    this.configs = packageDirs.filter((dir) => existsSync(dir))
      .flatMap((dir) => configFiles(dir)).map(loadConfig);
    this.host = {
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
      directoryExists: ts.sys.directoryExists,
      getDirectories: ts.sys.getDirectories,
      realpath: ts.sys.realpath,
      getCurrentDirectory: ts.sys.getCurrentDirectory,
      useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    };
    this.caches = new Map();
  }

  // Configs that type-check the file, plus the nearest tsconfig.json above it:
  // bundlers and test runners read that one for files no config includes.
  governing(file) {
    const key = slash(file).toLowerCase();
    const listed = this.configs.filter((config) => config.files.has(key));
    const nearest = this.configs
      .filter((config) => config.primary && key.startsWith(`${config.dir.toLowerCase()}/`))
      .sort((a, b) => b.dir.length - a.dir.length)[0];
    if (nearest && !listed.includes(nearest)) listed.push(nearest);
    return listed;
  }

  verbatim(file) {
    return this.governing(file).some((config) => config.options.verbatimModuleSyntax === true);
  }

  /**
   * @returns {{file: string, exists: boolean}[]} real paths with forward slashes;
   *   more than one when the file's configs disagree, none for a package or builtin
   *   that is not on disk.
   */
  resolve(specifier, containingFile) {
    const dir = path.dirname(containingFile);
    if (specifier.startsWith("\0path:")) {
      // A path names exactly one entry; it may be a directory or a build output
      // that is not there yet, so nothing is probed and nothing is reported missing.
      const entry = path.resolve(dir, specifier.slice(6).replace(/[?#].*$/, ""));
      return [{ file: existsSync(entry) ? real(entry) : slash(entry), exists: true }];
    }
    if (specifier.startsWith("\0glob:")) return [prefixTarget(dir, specifier.slice(6))];
    const found = new Map();
    const configs = this.governing(containingFile);
    for (const config of configs.length > 0 ? configs : [PLAIN]) {
      let cache = this.caches.get(config);
      if (!cache) {
        cache = ts.createModuleResolutionCache(process.cwd(), (name) => name, config.options);
        this.caches.set(config, cache);
      }
      const resolved = ts.resolveModuleName(specifier, containingFile, config.options, this.host,
        cache).resolvedModule;
      if (resolved) found.set(real(resolved.resolvedFileName), true);
    }
    if (found.size === 0 && (/^\.{1,2}(\/|\\|$)/.test(specifier) || path.isAbsolute(specifier))) {
      const target = this.lexical(path.resolve(dir, specifier));
      found.set(target.file, target.exists);
    }
    return [...found].map(([file, exists]) => ({ file, exists }));
  }

  lexical(base) {
    const file = probe(base);
    return file ? { file: real(file), exists: true } : { file: slash(base), exists: false };
  }
}

// A file outside every tsconfig tree still resolves relative specifiers.
const PLAIN = { options: { allowJs: true, moduleResolution: ts.ModuleResolutionKind.Bundler,
  module: ts.ModuleKind.ESNext, resolveJsonModule: true } };
