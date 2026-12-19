#!/usr/bin/env node
import { main } from '../src/core/agent-tree-compare/cli.js'

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code
  })
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Agent tree comparison failed')
    process.exitCode = 2
  })
