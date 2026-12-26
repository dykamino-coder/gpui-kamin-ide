import { defineConfig } from 'vite'
import preact from '@preact/preset-vite'
import { resolve } from 'path'

export default defineConfig({
  plugins: [preact()],
  base: '/ui/',
  build: {
    outDir: '../../dist/dashboard',
    emptyOutDir: true,
    rollupOptions: {
      input: { dashboard: resolve(__dirname, 'index.html'), api: resolve(__dirname, 'api-docs.html') },
    },
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, 'src'),
      '@kamin/bridge-contracts': resolve(__dirname, '../../../packages/contracts'),
      '@kamin/bridge-ui': resolve(__dirname, '../../../packages/ui'),
      '@kamin/bridge-submissions/navigation': resolve(__dirname, '../../../packages/submission-contract/navigation.ts'),
      '@kamin/bridge-submissions': resolve(__dirname, '../../../packages/submission-contract/index.ts'),
      '@kamin/bridge-client': resolve(__dirname, '../../../packages/client'),
    },
  },
  server: {
    port: 5174,
    proxy: {
      '/api': 'http://localhost:3456',
      '/ws': { target: 'ws://localhost:3456', ws: true },
      '/health': 'http://localhost:3456',
    },
  },
  css: {
    modules: {
      localsConvention: 'camelCaseOnly' as const,
    },
  },
})
