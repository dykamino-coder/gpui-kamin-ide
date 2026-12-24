// The matches of one entry's text, with a few snippets. Nothing here imports
// another project file: the regex worker runs it as it is on disk.

const SNIPPETS_PER_ENTRY = 3
const MAX_COUNTED = 1000

export interface Found {
  count: number
  snippets: string[]
}

function snippet(text: string, at: number, len: number, context: number): string {
  const from = Math.max(0, at - context)
  const to = Math.min(text.length, at + len + context)
  return (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ') + (to < text.length ? '…' : '')
}

export function findSnippets(re: RegExp, text: string, context: number): Found {
  re.lastIndex = 0
  const snippets: string[] = []
  let count = 0
  for (let m = re.exec(text); m && count < MAX_COUNTED; m = re.exec(text)) {
    count++
    if (snippets.length < SNIPPETS_PER_ENTRY) snippets.push(snippet(text, m.index, m[0].length, context))
    if (m[0].length === 0) re.lastIndex++
  }
  return { count, snippets }
}
