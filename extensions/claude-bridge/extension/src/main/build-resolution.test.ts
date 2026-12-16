import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, type BuildOptions } from 'esbuild'
import { expect, it } from 'vitest'

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

it('preserves shared package module context through named and relative imports', async () => {
  const configUrl = new URL('../../build-options.mjs', import.meta.url).href
  const { extensionBuildOptions } = await import(configUrl) as { extensionBuildOptions: BuildOptions }
  const bundle = async (specifier: string) => {
    const result = await build({
      ...extensionBuildOptions,
      entryPoints: undefined,
      stdin: {
        contents: `export { TranscriptFile } from '${specifier}'`,
        resolveDir: dir,
        sourcefile: 'fixture.ts',
        loader: 'ts',
      },
      write: false,
      logLevel: 'silent',
    })
    return result.outputFiles![0].text
  }

  const direct = await bundle('../packages/client/host/transcript-file.ts')
  expect(direct).toContain('__toESM(require("node:path"), 1)')
  expect(await bundle('@kamin/bridge-client/host/transcript-file')).toBe(direct)
})
