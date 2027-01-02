// Review legacy control sites by file and signature. New sites are rejected by design-tokens.test.mjs.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = new URL('../../', import.meta.url)
const bridge = 'extensions/claude-bridge/'
const roots = [...['ui', 'state', 'overlay'].map(dir => 'crates/shell/src/' + dir),
  ...['webview/src', 'packages/ui', 'packages/browser-client', 'workspace/src', 'server/src/ui'].map(dir => bridge + dir)]
const skip = /^(?:node_modules|dist|assets-generated|tests?|__tests__|fixtures|coverage|target|generated|vendor|\.git)$/
function* sources(dir) {
  for (const item of readdirSync(new URL(dir, root), { withFileTypes: true })) {
    if (skip.test(item.name)) continue
    const path = dir + '/' + item.name
    if (item.isDirectory()) yield* sources(path)
    else if (/\.(rs|css|tsx?|html|jsx?)$/.test(path) && !/(?:\.test\.|\.spec\.|_tests?\.rs|\/tests\.rs|\.generated\.)/.test(path)) {
      yield path
    }
  }
}

/** The opening tags of elements that take a click and nothing from the keyboard.
 *  A backdrop or a row whose list has the keys is allowed by the list of debts. */
function* mouseOnly(code) {
  for (const start of code.matchAll(/<(div|span|li|tr|td|a|label|section)(?=[\s>])/g)) {
    let depth = 0, end = start.index, quote = ''
    for (; end < code.length; end++) {
      const at = code[end]
      if (quote) { if (at === quote) quote = '' }
      else if (/["'\x60]/.test(at)) quote = at
      else if (at === '{') depth++
      else if (at === '}') depth--
      else if (at === '>' && !depth) break
    }
    const tag = code.slice(start.index, end)
    if (/\sonClick=/.test(tag) && !/\sonKeyDown=/.test(tag)) yield { value: 'mouse-only ' + start[1], index: start.index }
  }
}

export function violations(path, source) {
  const rust = path.endsWith('.rs')
  const patterns = rust ? {
    colour: /\b(?:rgba?|(?:Color::)?hex(?:_a)?)\(\s*0x[\da-f_]+/gi,
    duration: /\b(?:from_millis|from_secs(?:_f32|_f64)?|step_for_view|repaint_at)\(\s*\d[\d_.]*/g,
    control: /\.(?:on_click|on_mouse_down|cursor_pointer)\(/g,
  } : {
    colour: /#[a-f\d]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(\s*[.\d]/gi,
    duration: /(?<![\w.])(?:\d*\.)?\d+(?:ms|s)\b|\b(?:duration|animationDuration|transitionDuration)\s*:\s*\d+/g,
    control: /<(?:button|input|textarea|select|option|dialog|progress|meter)\b|(?<!\[)\brole\s*(?:=\s*\{?|:)\s*["'](?:button|switch|checkbox|tab|menuitem)["']/g,
  }
  const result = []
  const lines = source.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).split(/\r?\n/)
  for (const [i, line] of lines.entries()) {
    if (rust && /^#\[cfg\(test\)\]\s*$/.test(line) && /^mod tests\b/.test(lines[i + 1])) break
    if (/^\s*\/\//.test(line)) continue
    for (const [kind, pattern] of Object.entries(patterns)) {
      if (kind === "control" && path.endsWith(".css")) continue
      // Outside ui a time is a wait for the host or the disk, not a movement on the screen.
      if (kind === 'duration' && /^crates\/shell\/src\/(?!ui\/)/.test(path)) continue
      for (const hit of line.matchAll(pattern)) result.push({ kind, value: hit[0], line: i + 1 })
    }
  }
  // A movable background belongs to Strip. Inspect the actual selector,
  // not a close button, scrollbar or dropdown inside a tab.
  if (path.endsWith('.css')) {
    const css = lines.join('\n')
    for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/(?:^|;)\s*background(?:-color)?\s*:\s*(?!\s*(?:none|transparent)\b)\S/i.test(match[2])) continue
      const cell = /(?:^|[\s>])\.[\w-]*(?:tab|chip|segment|filter|pill)(?:Active|Selected|Chosen|[.:](?:selected|active|chosen|hover)|\[aria-(?:pressed|selected)=["']?true["']?\])\s*(?=,|$)/im
      if (cell.test(match[1])) {
        const line = css.slice(0, match.index + match[1].search(/\S/)).split('\n').length
        result.push({ kind: 'control', value: 'self-painted strip', line })
      }
    }
  }
  // DOM builders bypass JSX. Check whole expressions so a wrapped call cannot hide a control.
  if (/\.[jt]sx?$/.test(path)) {
    const code = lines.map(line => /^\s*\/\//.test(line) ? '' : line).join('\n')
    const nodes = /\bcreateElement(?:<[^>]+>)?\s*\(\s*(['"\x60])(button|input|textarea|select|option|dialog|progress|meter)\1|\bsetAttribute\s*\(\s*['"]role['"]\s*,\s*['"](button|switch|checkbox|tab|menuitem)['"]/g
    for (const hit of code.matchAll(nodes)) {
      const value = hit[2] ? 'DOM ' + hit[2] : 'DOM role=' + hit[3]
      result.push({ kind: 'control', value, line: code.slice(0, hit.index).split('\n').length })
    }
    if (path.endsWith('.tsx')) for (const { value, index } of mouseOnly(code)) {
      result.push({ kind: 'control', value, line: code.slice(0, index).split('\n').length })
    }
  }
  return result
}

export function audit() {
  const rows = {}
  const pages = [...roots.flatMap(dir => [...sources(dir)]), bridge + 'webview/browser.html']
  for (const path of pages) {
    if (path === bridge + 'packages/ui/design.css') continue
    const found = violations(path, readFileSync(new URL(path, root), 'utf8'))
    if (found.length) rows[path] = found
  }
  return rows
}

// Each debt entry lists the signatures and repetitions in one existing file.
export function debt(rows) {
  const byDir = {}
  for (const [path, hits] of Object.entries(rows)) {
    const folder = path.slice(0, path.lastIndexOf('/'))
    const counts = {}
    for (const { kind, value } of hits) {
      const key = kind + ' ' + value
      counts[key] = (counts[key] || 0) + 1
    }
    ;(byDir[folder] ??= {})[path.slice(folder.length + 1)] = counts
  }
  return byDir
}

const text = byDir => '{\n' + Object.entries(byDir).map(([dir, files]) =>
  '  ' + JSON.stringify(dir) + ': ' + JSON.stringify(files)).join(',\n') + '\n}\n'

/** What is allowed and still there: a place that is gone cannot be taken again. */
export function prune(allowed, found) {
  const kept = (old, now) => typeof old === 'number' ? Math.min(old, now)
    : Object.fromEntries(Object.keys(old).filter(key => now[key]).map(key => [key, kept(old[key], now[key])]))
  return kept(allowed, found)
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const rows = audit()
  if (process.argv.includes('--prune')) {
    const list = new URL('design-debt.json', import.meta.url)
    writeFileSync(list, text(prune(JSON.parse(readFileSync(list, 'utf8')), debt(rows))))
  } else if (process.argv.includes('--sites')) console.log(JSON.stringify(rows))
  else console.log(text(debt(rows)).trimEnd())
}
