// node test-support/stack.mjs <claude-bridge.mjs.map> < journal
// Names the source files in the stacks of a built server.
import fs from 'node:fs'
import { SourceMap } from 'node:module'
import { text } from 'node:stream/consumers'

const map = new SourceMap(JSON.parse(fs.readFileSync(process.argv[2], 'utf8')))
const journal = await text(process.stdin)
process.stdout.write(
  journal.replace(/(?:file:\/\/)?[^\s()"]*claude-bridge\.mjs:(\d+):(\d+)/g, (place, line, column) => {
    const { originalSource, originalLine, originalColumn } = map.findEntry(line - 1, column - 1)
    return originalSource ? `${originalSource}:${originalLine + 1}:${originalColumn + 1}` : place
  }),
)
