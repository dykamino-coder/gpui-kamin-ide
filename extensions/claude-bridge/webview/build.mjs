// Build the decomposed desktop bundles and the combined browser entry.
// vite-plugin-singlefile sets
// inlineDynamicImports (single-chunk), which forbids multiple inputs in ONE
// rollup pass — so we run a separate single-input build per entry, then copy
// each desktop HTML into builtin-extensions/claude-bridge/ (the shipped artifact).
import { build } from "vite"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const dir = path.dirname(fileURLToPath(import.meta.url))
const dest = path.resolve(dir, "../../../builtin-extensions/claude-bridge")
/** Placeholder for the URL the shipped pages load their script from. */
const ASSET_BASE = "%BRIDGE_ASSET_BASE%"
/** The folder (in the extension) the pages' scripts ship in: their only resource root. */
const PAGES = "pages"

// Decomposed webview entries that ship: chat (center tool) + tools (side panel:
// sub-agents + plan + todos) + customize (Bridge's Settings/Skills/MCP/… block,
// rendered inside KaminIDE's own Customize area). KaminIDE's native sessions
// replace the Bridge sidebar (see docs/BRIDGE_VSIX_INTEGRATION.md).
const browserOnly = process.argv.includes('--browser')
for (const entry of browserOnly ? ['browser'] : ["chat", "tools", "customize", 'browser']) {
  await build({
    configFile: path.resolve(dir, "vite.config.ts"),
    root: dir,
    mode: entry === 'browser' ? 'browser' : 'production',
    build: {
      outDir: path.resolve(dir, `dist/${entry}`),
      emptyOutDir: true,
      rollupOptions: { input: path.resolve(dir, `${entry}.html`) },
    },
  })
  const builtPath = path.resolve(dir, `dist/${entry}/${entry}.html`)
  // Vite can retain Windows line endings in the HTML wrapper. Normalize those
  // line endings before committing the artifact; leave JS/CSS whitespace intact.
  let html = fs.readFileSync(builtPath, "utf8").replace(/\r+\n/g, "\n")
  // esbuild emits Highlight.js' PHP whitespace character class as a multiline
  // template literal containing a real space + TAB before the newline. A
  // generic trailing-whitespace cleanup then silently changes `[ \t\n]` into
  // `[\n]`. Store the equivalent escaped JS string in the shipped artifact so
  // formatting tools cannot alter its runtime value.
  html = html.split("`[ \t\n]`").join('"[ \\t\\n]"')
  // Browser assets are consumed by the workspace package, never the VSIX.
  if (entry === 'browser') fs.writeFileSync(builtPath, html, "utf8")
  else {
    // The page's script ships beside it and the page loads it from disk through
    // its webview resource URL (extension index.ts fills ASSET_BASE). Inlined,
    // every view's 1.7-2 MB of script went through the host socket at each start.
    const open = '<script type="module" crossorigin>'
    const start = html.indexOf(open)
    const end = html.indexOf('</script>', start)
    if (start < 0 || end < 0 || html.indexOf('</script>', end + 1) >= 0) throw new Error(`${entry}.html: expected one inline module script`)
    fs.mkdirSync(path.join(dest, PAGES), { recursive: true })
    fs.writeFileSync(path.join(dest, PAGES, `${entry}.js`), html.slice(start + open.length, end), "utf8")
    html = `${html.slice(0, start)}<script type="module" crossorigin src="${ASSET_BASE}/${entry}.js"></script>${html.slice(end + '</script>'.length)}`
    // Its styles (with the fonts and images inlined in them) the same way.
    const style = '<style rel="stylesheet" crossorigin>'
    const from = html.indexOf(style)
    const to = html.indexOf('</style>', from)
    if (from < 0 || to < 0 || html.indexOf(style, to) >= 0) throw new Error(`${entry}.html: expected one inline stylesheet`)
    const css = html.slice(from + style.length, to)
    // A page waits for its styles before it paints: they may ask nothing of the network.
    if (/@import|url\(["']?(?:https?:)?\/\//.test(css)) throw new Error(`${entry}.css: styles must not load from the network`)
    fs.writeFileSync(path.join(dest, PAGES, `${entry}.css`), css, "utf8")
    html = `${html.slice(0, from)}<link rel="stylesheet" crossorigin href="${ASSET_BASE}/${entry}.css">${html.slice(to + '</style>'.length)}`
    fs.writeFileSync(path.join(dest, `${entry}.html`), html, "utf8")
  }
  console.log(`[claude-bridge] webview → ${entry}.html`)
}
