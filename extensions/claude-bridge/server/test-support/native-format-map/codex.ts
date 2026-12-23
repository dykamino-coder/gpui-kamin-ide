import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { canonical, hash, type Capture, type Definition, type Field, type Json } from './model.js'

interface Token {
  text: string
  start: number
  end: number
}
function tokens(text: string): Token[] {
  const result: Token[] = []
  const plain =
    /^(?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\(?:u\{[\da-fA-F]+\}|x[\da-fA-F]{2}|.)|[^'\\\r\n])'|'[A-Za-z_]\w*|[A-Za-z_]\w*|\d+|::|->|=>|[^\s])/
  for (let at = 0; at < text.length;) {
    if (/\s/.test(text[at]!)) {
      at++
      continue
    }
    if (text.startsWith('//', at)) {
      const end = text.indexOf('\n', at)
      at = end < 0 ? text.length : end
      continue
    }
    if (text.startsWith('/*', at)) {
      let depth = 1
      at += 2
      while (at < text.length && depth) {
        if (text.startsWith('/*', at)) {
          depth++
          at += 2
        } else if (text.startsWith('*/', at)) {
          depth--
          at += 2
        } else at++
      }
      if (depth) throw new Error('Unterminated Rust block comment')
      continue
    }
    const raw = /^(?:br|cr|r)(#*)"/.exec(text.slice(at))
    let token: string
    if (raw) {
      const terminator = `"${raw[1]}`,
        end = text.indexOf(terminator, at + raw[0].length)
      if (end < 0) throw new Error('Unterminated Rust raw string')
      token = text.slice(at, end + terminator.length)
    } else token = plain.exec(text.slice(at))?.[0] ?? ''
    if (!token) throw new Error(`Invalid Rust token at ${at}`)
    result.push({ text: token, start: at, end: at + token.length })
    at += token.length
  }
  return result
}
function closing(list: Token[], start: number): number {
  const pairs: Record<string, string> = { '{': '}', '(': ')', '[': ']', '<': '>' }
  const stack = [pairs[list[start]!.text]]
  for (let i = start + 1; i < list.length; i++) {
    const text = list[i]!.text
    if (pairs[text]) stack.push(pairs[text])
    else if (text === stack.at(-1) && !--stack.length) return i
  }
  throw new Error(`Unbalanced Rust declaration at ${list[start]?.start}`)
}
function split(list: Token[]): Token[][] {
  const result: Token[][] = []
  let start = 0
  for (let i = 0; i < list.length; i++) {
    if (['{', '(', '[', '<'].includes(list[i]!.text)) i = closing(list, i)
    else if (list[i]!.text === ',') {
      result.push(list.slice(start, i))
      start = i + 1
    }
  }
  if (start < list.length) result.push(list.slice(start))
  return result
}
function normalized(list: Token[]): string {
  return list.map((t) => t.text).join(' ')
}
function references(signature: string): string[] {
  return [...new Set(signature.match(/\b[A-Z][A-Za-z0-9_]+\b/g) ?? [])].sort()
}

/** Keep selection/truncation rules, not just the types of an unrelated API. */
export function rustWriterFunctions(text: string): Record<string, Json> {
  const list = tokens(text),
    functions: Record<string, Json> = {}
  for (let i = 0; i < list.length; i++) {
    if (list[i]!.text !== 'fn') continue
    const name = list[i + 1]?.text
    if (!name || !/^\w+$/.test(name)) continue
    let begin = i + 2
    while (begin < list.length && !['{', ';'].includes(list[begin]!.text)) begin++
    if (list[begin]?.text !== '{') continue
    // Unlike a declaration, a body can contain comparisons using < and >.
    let end = begin + 1,
      depth = 1
    for (; end < list.length; end++) {
      if (list[end]!.text === '{') depth++
      else if (list[end]!.text === '}' && !--depth) break
    }
    if (depth) throw new Error(`Unbalanced Rust writer function: ${name}`)
    const body = normalized(list.slice(i, end + 1))
    if (/RolloutItem|EventMsg|persist|serialize|write|append/i.test(body)) {
      const key = functions[name] ? `${name}@${list[i]!.start}` : name
      functions[key] = {
        sha256: hash(body),
        referencedVariants: [
          ...new Set(
            [...body.matchAll(/\b(?:RolloutItem|EventMsg|ResponseItem|TurnItem) :: (\w+)/g)].map((m) => m[1]!),
          ),
        ].sort(),
        ...(/^(?:persisted_|should_persist_)/.test(name) ? { selection: body } : {}),
      }
    }
    i = end
  }
  return functions
}

export function rustDefinitions(text: string, source: string): Definition[] {
  const list = tokens(text),
    result: Definition[] = []
  // serde_json's opaque value must not resolve to an unrelated same-named
  // declaration (e.g. config/tui_keymap::Value). Preserve its external boundary.
  const jsonValueImport = normalized(list).match(/\buse serde_json :: Value(?: as (\w+))? ;/)
  const jsonValueName = jsonValueImport ? (jsonValueImport[1] ?? 'Value') : undefined
  const refs = (signature: string): string[] =>
    references(signature.replace(/\bserde_json :: Value\b/g, 'SerdeJsonValueExternal')).map((ref) =>
      ref === 'SerdeJsonValueExternal' || ref === jsonValueName ? 'serde_json::Value' : ref,
    )
  for (let i = 0; i < list.length; i++) {
    const kind = list[i]!.text
    if (!['struct', 'enum', 'type'].includes(kind) || !/^[A-Za-z_]\w*$/.test(list[i + 1]?.text ?? '')) continue
    const name = list[i + 1]!.text
    let end = i + 2
    while (
      end < list.length &&
      !(kind === 'type' ? list[end]!.text === ';' : ['{', ';', '('].includes(list[end]!.text))
    )
      end++
    if (end === list.length) continue
    const begin = end
    if (list[end]!.text !== ';') end = closing(list, end)
    // Атрибуты serde/cfg до объявления тоже входят в подпись, включая custom serializers.
    let attributes = i
    if (list[attributes - 1]?.text === ')') {
      while (attributes > 0 && list[attributes - 1]?.text !== '(') attributes--
      if (list[attributes - 1]?.text === '(') attributes--
    }
    if (list[attributes - 1]?.text === 'pub') attributes--
    while (attributes > 0 && list[attributes - 1]!.text === ']') {
      let open = attributes - 2,
        depth = 1
      for (; open >= 0; open--) {
        if (list[open]!.text === ']') depth++
        if (list[open]!.text === '[' && !--depth) break
      }
      if (list[open - 1]?.text !== '#') break
      attributes = open - 1
    }
    const body = list.slice(begin + 1, end),
      fields: Record<string, Field> = {}
    if (kind === 'enum') {
      for (const variant of split(body)) {
        let n = 0
        while (variant[n]?.text === '#') n = closing(variant, n + 1) + 1
        const key = variant[n]?.text
        if (!key || !/^[A-Za-z_]\w*$/.test(key)) continue
        const signature = normalized(variant)
        const variantId = `${source}::${name}::${key}`
        fields[key] = { signature, refs: [variantId] }
        const nested: Record<string, Field> = {}
        const open = variant[n + 1]?.text
        if (open === '{' || open === '(') {
          split(variant.slice(n + 2, -1)).forEach((field, index) => {
            const colon = field.findIndex((t) => t.text === ':')
            const fieldName = open === '{' ? field[colon - 1]?.text : String(index)
            if (fieldName)
              nested[fieldName] = { signature: normalized(field), refs: refs(normalized(field.slice(colon + 1))) }
          })
        }
        result.push({ id: variantId, kind: 'variant', fields: nested, signature, source, evidence: 'code' })
      }
    } else if (kind === 'type')
      fields['alias'] = {
        signature: normalized(list.slice(i + 2, end)),
        refs: refs(normalized(list.slice(i + 2, end))),
      }
    else
      for (const [index, field] of split(body).entries()) {
        const colon = field.findIndex((t) => t.text === ':')
        const key = list[begin]?.text === '(' ? String(index) : field[colon - 1]?.text
        if (key)
          fields[key] = {
            signature: normalized(field),
            refs: refs(normalized(colon < 0 ? field : field.slice(colon + 1))),
            evidence: 'code',
          }
      }
    result.push({
      id: `${source}::${name}`,
      kind,
      fields,
      signature: normalized(list.slice(attributes, end + 1)),
      source,
      evidence: 'code',
    })
    i = end
  }
  return result
}
async function files(root: string): Promise<string[]> {
  const entries = await readdir(root, { withFileTypes: true })
  return (
    await Promise.all(
      entries.map((entry) =>
        entry.isDirectory()
          ? files(join(root, entry.name))
          : Promise.resolve(entry.name.endsWith('.rs') ? [join(root, entry.name)] : []),
      ),
    )
  )
    .flat()
    .sort()
}
export async function extractCodex(
  root: string,
  version: string,
  fingerprint: string,
  archive: Buffer,
): Promise<Capture> {
  // Compare every analyzed source byte with the supplied release archive, not just Cargo.version.
  const tar = gunzipSync(archive),
    archived = new Map<string, string>()
  for (let at = 0; at + 512 <= tar.length;) {
    const header = tar.subarray(at, at + 512)
    if (header.every((byte) => byte === 0)) break
    const name = header.subarray(0, 100).toString().replace(/\0.*$/s, '')
    const size = Number.parseInt(header.subarray(124, 136).toString().replace(/\0.*$/s, '').trim(), 8)
    if (!Number.isSafeInteger(size) || size < 0 || at + 512 + size > tar.length)
      throw new Error('Invalid Codex source tar entry')
    const prefix = header.subarray(345, 500).toString().replace(/\0.*$/s, '')
    const path = `${prefix ? `${prefix}/` : ''}${name}`.replace(/^[^/]+\//, '')
    if (header[156] === 0 || header[156] === 48) archived.set(path, hash(tar.subarray(at + 512, at + 512 + size)))
    at += 512 + Math.ceil(size / 512) * 512
  }
  const verified = (source: string, text: string) => {
    if (archived.get(source) !== hash(text)) throw new Error(`Codex source/archive mismatch: ${source}`)
  }
  const cargo = await readFile(join(root, 'codex-rs/Cargo.toml'), 'utf8')
  verified('codex-rs/Cargo.toml', cargo)
  // Релизные архивы используют workspace version; не принимаем случайный checkout refs.
  if (!cargo.includes(`version = "${version}"`))
    throw new Error(`Codex source version does not match installed ${version}`)
  const missingScopes: string[] = []
  const paths = (
    await Promise.all(
      ['protocol', 'history', 'rollout', 'thread-store', 'protocol-derive', 'utils/absolute-path', 'config'].map(
        async (part) => {
          try {
            return await files(join(root, `codex-rs/${part}/src`))
          } catch (error) {
            if (['protocol', 'history', 'rollout'].includes(part)) throw error
            missingScopes.push(`optional source scope absent: codex-rs/${part}/src`)
            return []
          }
        },
      ),
    )
  ).flat()
  const definitions: Record<string, Definition> = {},
    sources: Capture['sources'] = []
  const writerFunctions: Record<string, Json> = {}
  for (const path of paths) {
    if (/(_tests|[/\\]tests?(?:[/\\]|\.rs$))/.test(path)) continue
    const source = relative(root, path).replaceAll('\\', '/'),
      text = await readFile(path, 'utf8')
    verified(source, text)
    sources.push({
      id: source,
      sha256: hash(text),
      role: /history|rollout|thread-store/.test(source) ? 'writer' : 'declaration',
    })
    if (/history|rollout|thread-store/.test(source)) {
      const functions = rustWriterFunctions(text)
      if (Object.keys(functions).length) writerFunctions[source] = functions
    }
    for (const definition of rustDefinitions(text, source)) definitions[definition.id] = definition
  }
  const rollout = await readFile(join(root, 'codex-rs/core/src/rollout.rs'), 'utf8')
  verified('codex-rs/core/src/rollout.rs', rollout)
  sources.push({ id: 'codex-rs/core/src/rollout.rs', sha256: hash(rollout), role: 'writer' })
  writerFunctions['codex-rs/core/src/rollout.rs'] = rustWriterFunctions(rollout)
  const byName = new Map<string, string[]>()
  for (const id of Object.keys(definitions)) {
    const name = id.split('::').at(-1)!
    byName.set(name, [...(byName.get(name) ?? []), id])
  }
  const boundaries = new Set<string>(missingScopes)
  const primitives = new Set([
    'String',
    'Vec',
    'Option',
    'Box',
    'HashMap',
    'BTreeMap',
    'HashSet',
    'BTreeSet',
    'Map',
    'PathBuf',
    'Arc',
    'Cow',
    'Result',
    'Self',
    'T',
  ])
  for (const definition of Object.values(definitions))
    for (const field of Object.values(definition.fields)) {
      field.evidence = 'code'
      field.refs = field.refs.flatMap((ref) => {
        if (definitions[ref]) return [ref]
        const matches = byName.get(ref) ?? []
        const local = matches.filter(
          (id) => definitions[id]!.source === definition.source && definitions[id]!.kind !== 'variant',
        )
        if (local.length === 1) return local
        const declared = matches.filter((id) => definitions[id]!.kind !== 'variant')
        if (declared.length === 1) return declared
        if (!primitives.has(ref)) {
          boundaries.add(
            `${definition.id}: ${ref}: ${declared.length ? 'ambiguous imported definition' : 'external or unresolved definition'}`,
          )
          return [`unresolved::${ref}`]
        }
        return []
      })
    }
  const starts = Object.values(definitions).filter((d) =>
    /::(RolloutItem|RolloutItemWire|RolloutLine|EventMsg|ResponseItem|SessionMeta|SessionMetaLine|TurnContextItem|CompactedItem)$/.test(
      d.id,
    ),
  )
  if (!starts.some((d) => d.id.endsWith('::RolloutItem')) || !starts.some((d) => d.id.endsWith('::EventMsg')))
    throw new Error('Codex native rollout anchors missing')
  const reached: Record<string, Definition> = {}
  const visit = (id: string) => {
    const d = definitions[id]
    if (!d || reached[id]) return
    reached[id] = d
    Object.values(d.fields)
      .flatMap((f) => f.refs)
      .forEach(visit)
  }
  starts.forEach((d) => visit(d.id))
  return {
    version,
    fingerprint,
    sources,
    definitions: reached,
    roots: Object.keys(reached).sort(),
    boundaries: [...boundaries]
      .filter((b) => b.startsWith('optional source scope') || Object.keys(reached).some((id) => b.startsWith(`${id}:`)))
      .sort(),
    metadata: {
      exactRelease: `rust-v${version}`,
      archiveSha256: hash(archive),
      sourceArchiveVerification: 'all analyzed files and workspace Cargo.toml byte-matched against release archive',
      serializerAnalysis:
        'Rust declaration syntax, serde/cfg attributes and normalized writer functions; executing custom serializer behavior and cfg evaluation remain analysis boundaries',
      writerFunctions,
      schemaHash: hash(canonical(reached)),
    },
  }
}
