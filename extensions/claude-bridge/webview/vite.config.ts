import { fileURLToPath } from "node:url"
import preact from "@preact/preset-vite"
import { defineConfig, normalizePath } from "vite"
import { viteSingleFile } from "vite-plugin-singlefile"
import { buildSync } from 'esbuild'

const previewReact = normalizePath(fileURLToPath(new URL('./src/browser/preview-react.ts', import.meta.url)))
// Only the deferred preview renderer uses development React. Bundle its entire
// React/DOM/JSX/Refresh graph with one NODE_ENV before Vite's production define
// can select a different build for any member of that graph.
export const developmentPreview = {
  name: 'development-preview-react',
  enforce: 'pre' as const,
  load(id: string) {
    if (id !== previewReact) return
    return buildSync({ entryPoints: [previewReact], bundle: true, write: false,
      format: 'esm', platform: 'browser', target: 'es2022',
      define: { 'process.env.NODE_ENV': '"development"' },
    }).outputFiles[0].text
  },
}

// Desktop entries are self-contained HTML copied into builtin-extensions.
// Browser assets retain a deferred renderer chunk and are served by the host.
export default defineConfig(({ mode }) => ({
  // Browser startup must install its private transport before renderer modules
  // execute. Inlining dynamic imports would eagerly evaluate those modules.
  plugins: mode === 'browser' ? [developmentPreview, preact({ reactAliasesEnabled: false })] : [preact(), viteSingleFile()],
  resolve: {
    alias: {
      // Persisted KV for the webview UI (replaces the renderer's localStorage,
      // forbidden in the sandboxed webview iframe — see src/lib/storage.ts).
      "@bridge/storage": fileURLToPath(new URL("./src/lib/storage.ts", import.meta.url)),
      // Shared Bridge packages (extensions/claude-bridge/packages), by name from any file.
      '@kamin/bridge-contracts': fileURLToPath(new URL('../packages/contracts', import.meta.url)),
      '@kamin/bridge-ui': fileURLToPath(new URL('../packages/ui', import.meta.url)),
      '@kamin/bridge-browser-client': fileURLToPath(new URL('../packages/browser-client/src', import.meta.url)),
      '@kamin/bridge-submissions/navigation': fileURLToPath(new URL('../packages/submission-contract/navigation.ts', import.meta.url)),
      '@kamin/bridge-submissions/fixtures': fileURLToPath(new URL('../packages/submission-contract/fixtures.ts', import.meta.url)),
      '@kamin/bridge-submissions': fileURLToPath(new URL('../packages/submission-contract/index.ts', import.meta.url)),
      '@kamin/bridge-client/composer': fileURLToPath(new URL('../packages/client/composer.ts', import.meta.url)),
      '@kamin/bridge-client/protocol': fileURLToPath(new URL('../packages/client/protocol.ts', import.meta.url)),
      '@kamin/bridge-client/http': fileURLToPath(new URL('../packages/client/http.ts', import.meta.url)),
      '@kamin/bridge-client/transcript': fileURLToPath(new URL('../packages/client/transcript.ts', import.meta.url)),
      '@kamin/bridge-client/chat-view': fileURLToPath(new URL('../packages/client/chat-view.ts', import.meta.url)),
      '@kamin/bridge-client/session': fileURLToPath(new URL('../packages/client/session', import.meta.url)),
      '@kamin/bridge-client/host': fileURLToPath(new URL('../packages/client/host', import.meta.url)),
      '@kamin/bridge-client/transport': fileURLToPath(new URL('../packages/client/transport', import.meta.url)),
      '@kamin/bridge-client': fileURLToPath(new URL('../packages/client/index.ts', import.meta.url)),
    },
  },
  // The development server also reads what the packages beside the page hold.
  server: { fs: { allow: ['..'] } },
  build: {
    ...(mode === 'engine-icons-fixture' ? { rollupOptions: { input: fileURLToPath(new URL('./test/engine-icons.html', import.meta.url)) } } : {}),
    target: "es2022",
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000, // inline everything
    reportCompressedSize: false,
  },
}))
