// One rule for the product code of Bridge: a condition or a spread may not take a
// promise for its value. `if (ready())` with an async `ready` is always true; letters
// typed into a new chat were lost that way. The root configuration leaves
// `extensions/` out, and the packages there have type projects of their own.
import { fileURLToPath } from 'node:url'

import tseslint from 'typescript-eslint'

const BRIDGE = 'extensions/claude-bridge'

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/out/**',
      '**/test/**',
      '**/test-support/**',
      '**/*.test.*',
      '**/*.test-support.*',
      '**/*.d.ts',
      '**/*.config.ts',
    ],
  },
  {
    files: [
      `${BRIDGE}/{extension,server,workspace}/src/**/*.{ts,tsx}`,
      `${BRIDGE}/webview/{src,shared}/**/*.{ts,tsx}`,
      `${BRIDGE}/packages/**/*.{ts,tsx}`,
    ],
    plugins: { '@typescript-eslint': tseslint.plugin },
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        tsconfigRootDir: fileURLToPath(new URL(BRIDGE, import.meta.url)),
        project: [
          'extension/tsconfig.json',
          'webview/tsconfig.json',
          'workspace/tsconfig.json',
          'workspace/tsconfig.runtime.json',
          'server/tsconfig.json',
          'server/src/ui/tsconfig.json',
          'packages/browser-client/tsconfig.json',
          'packages/client/tsconfig.json',
          'packages/ui/tsconfig.json',
        ],
      },
    },
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
    rules: {
      '@typescript-eslint/no-misused-promises': ['error', { checksVoidReturn: false, checksSpreads: true }],
    },
  },
]