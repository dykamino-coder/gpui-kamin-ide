#!/usr/bin/env node
import { main } from '../src/core/native-format-map/cli.js'

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Native format extraction failed')
    process.exitCode = 2
  })
