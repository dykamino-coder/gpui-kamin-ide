import esbuild from "esbuild"
import { extensionBuildOptions } from "./build-options.mjs"

await esbuild.build(extensionBuildOptions)

console.log(`[claude-bridge] bundled → ${extensionBuildOptions.outfile}`)
