import { extractAgyBinaryExtras } from './agy-binary.js'
import { canonical, hash, type Capture, type Definition, type Field, type Json } from './model.js'

interface Wire {
  number: number
  wire: number
  value: number | string | Buffer
  end: number
}
function varint(data: Buffer, offset: number): [number, number] {
  let value = 0
  for (let shift = 0; shift < 70 && offset < data.length; shift += 7) {
    const byte = data[offset++]!
    value += (byte & 127) * 2 ** shift
    if (!(byte & 128)) return [value, offset]
  }
  throw new Error('invalid protobuf varint')
}
export function wire(data: Buffer, partial = false): Wire[] {
  const result: Wire[] = []
  let offset = 0
  while (offset < data.length) {
    try {
      let tag: number
      ;[tag, offset] = varint(data, offset)
      const number = Math.floor(tag / 8),
        kind = tag % 8
      if (number < 1 || number > 536870911) throw new Error('invalid protobuf field')
      let value: number | string | Buffer
      if (kind === 0) {
        const begin = offset
        ;[value, offset] = varint(data, offset)
        if (!Number.isSafeInteger(value)) {
          let exact = 0n
          for (let i = begin; i < offset; i++) exact |= BigInt(data[i]! & 127) << BigInt((i - begin) * 7)
          value = exact.toString()
        }
      } else {
        let size: number
        if (kind === 2) [size, offset] = varint(data, offset)
        else if (kind === 1 || kind === 5) size = kind === 1 ? 8 : 4
        else throw new Error('unsupported protobuf wire kind')
        if (offset + size > data.length) throw new Error('truncated protobuf field')
        value = data.subarray(offset, offset + size)
        offset += size
      }
      result.push({ number, wire: kind, value, end: offset })
    } catch (error) {
      if (!partial) throw error
      break
    }
  }
  return result
}
const repeated = (items: Wire[], number: number) => items.filter((item) => item.number === number)
const string = (items: Wire[], number: number) => {
  const value = items.find((item) => item.number === number)?.value
  return Buffer.isBuffer(value) ? value.toString('utf8') : undefined
}
const scalar = (items: Wire[], number: number) => items.find((item) => item.number === number)?.value
function identifier(items: Wire[], number = 1): string {
  const value = string(items, number)
  if (!value || !/^\w+$/.test(value)) throw new Error('invalid descriptor identifier')
  return value
}
// Every byte is retained, including options, reserved ranges, extensions and unknown fields.
function raw(items: Wire[]): Json {
  return items.map((item) => ({
    number: item.number,
    wire: item.wire,
    value: Buffer.isBuffer(item.value) ? item.value.toString('base64') : item.value,
  }))
}
export function extractProtobuf(data: Buffer, version: string, fingerprint: string): Capture {
  const paths = new Set<string>()
  let dot = -1
  while ((dot = data.indexOf('.proto', dot + 1)) >= 0)
    for (let back = 1; back <= 240 && dot >= back; back++) {
      const at = dot - back
      if (data[at] !== 10) continue
      try {
        const [length, begin] = varint(data, at + 1)
        if (begin + length !== dot + 6) continue
        const path = data.subarray(begin, begin + length).toString('ascii')
        if (/^[\w./-]+\.proto$/.test(path)) paths.add(path)
      } catch {
        /* A byte sequence outside a descriptor is not a descriptor. */
      }
    }
  const definitions: Record<string, Definition> = {},
    descriptors: Record<string, Json> = {},
    errors: string[] = []
  const sources: Capture['sources'] = []
  const duplicateDefinitions = new Set<string>()
  function define(definition: Definition): void {
    const existing = definitions[definition.id]
    if (!existing) definitions[definition.id] = definition
    else if (existing.signature !== definition.signature) duplicateDefinitions.add(definition.id)
  }
  function enumeration(buffer: Buffer, prefix: string, source: string): void {
    const items = wire(buffer),
      id = `${prefix}${identifier(items)}`,
      fields: Record<string, Field> = {}
    for (const item of repeated(items, 2)) {
      const value = wire(item.value as Buffer),
        name = identifier(value),
        encodedNumber = scalar(value, 2)
      if (typeof encodedNumber !== 'number' && typeof encodedNumber !== 'string') throw new Error('enum number missing')
      const number = Number(BigInt.asIntN(32, BigInt(encodedNumber)))
      fields[name] = {
        number,
        signature: canonical(raw(value)),
        wireSignature: canonical(raw(value.filter((v) => v.number !== 1))),
        refs: [],
        evidence: 'code',
      }
    }
    define({ id, kind: 'enum', fields, signature: canonical(raw(items)), source, evidence: 'code' })
  }
  function message(buffer: Buffer, prefix: string, source: string): void {
    const items = wire(buffer),
      id = `${prefix}${identifier(items)}`,
      fields: Record<string, Field> = {}
    for (const item of repeated(items, 2)) {
      const value = wire(item.value as Buffer),
        name = identifier(value),
        number = scalar(value, 3),
        ref = string(value, 6)
      if (typeof number !== 'number' || number < 1) throw new Error('field number missing')
      fields[name] = {
        number,
        signature: canonical(raw(value)),
        wireSignature: canonical(raw(value.filter((v) => ![1, 10].includes(v.number)))),
        refs: ref ? [ref.replace(/^\./, '')] : [],
        evidence: 'code',
        ...(string(value, 10) ? { jsonName: string(value, 10)! } : {}),
      }
    }
    define({ id, kind: 'message', fields, signature: canonical(raw(items)), source, evidence: 'code' })
    for (const child of repeated(items, 3)) message(child.value as Buffer, `${id}.`, source)
    for (const child of repeated(items, 4)) enumeration(child.value as Buffer, `${id}.`, source)
  }
  for (const path of [...paths].sort()) {
    const name = Buffer.from(path)
    let at = -1
    while ((at = data.indexOf(name, at + 1)) >= 0) {
      // Descriptor filename length is a varint, not a single byte.
      let begin = -1
      for (let back = 2; back <= 4 && at >= back; back++) {
        const p = at - back
        if (data[p] !== 10) continue
        try {
          const [length, offset] = varint(data, p + 1)
          if (length === name.length && offset === at) begin = p
        } catch {
          /* not a header */
        }
      }
      if (begin < 0) continue
      try {
        const top: Wire[] = []
        for (const item of wire(data.subarray(begin, begin + 2000000), true)) {
          if (
            ![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15].includes(item.number) ||
            (top.length && item.number < top.at(-1)!.number) ||
            (![3, 4, 5, 6, 7, 10, 11].includes(item.number) && top.some((p) => p.number === item.number)) ||
            (![10, 11, 14].includes(item.number) && item.wire !== 2)
          )
            break
          top.push(item)
        }
        const pkg = string(top, 2)
        if (string(top, 1) !== path || !pkg || !/^\w[\w.]*$/.test(pkg)) continue
        // Validate transactionally: a malformed candidate cannot erase valid definitions.
        const previous = { ...definitions }
        try {
          for (const item of repeated(top, 4)) message(item.value as Buffer, `${pkg}.`, path)
          for (const item of repeated(top, 5)) enumeration(item.value as Buffer, `${pkg}.`, path)
        } catch (error) {
          for (const id of Object.keys(definitions)) delete definitions[id]
          Object.assign(definitions, previous)
          throw error
        }
        const digest = hash(canonical(raw(top))),
          id = `${path}#${digest.slice(0, 16)}`
        descriptors[id] = {
          path,
          raw: raw(top),
          encoded: data.subarray(begin, begin + (top.at(-1)?.end ?? 0)).toString('base64'),
        }
        if (!sources.some((s) => s.id === id)) sources.push({ id, sha256: digest, role: 'descriptor' })
      } catch (error) {
        errors.push(`${path}: ${error instanceof Error ? error.message : 'invalid candidate'}`)
      }
    }
  }
  const anchors = Object.keys(definitions)
    .filter((id) => id.endsWith('.Trajectory'))
    .flatMap((trajectory) =>
      Object.values(definitions[trajectory]!.fields)
        .flatMap((f) => f.refs)
        .filter((ref) => ref.endsWith('.Step'))
        .flatMap((step) =>
          Object.values(definitions[step]?.fields ?? {})
            .flatMap((f) => f.refs)
            .filter((ref) => ref.endsWith('.CortexStepType'))
            .map((stepEnum) => ({ trajectory, step, stepEnum })),
        ),
    )
  if (anchors.length !== 1)
    throw new Error(`Antigravity trajectory/step/enum descriptor anchors missing or ambiguous: ${anchors.length}`)
  const { trajectory, step, stepEnum } = anchors[0]!
  const reached: Record<string, Definition> = {},
    boundaries = new Set<string>()
  function visit(id: string): void {
    const definition = definitions[id]
    if (!definition) {
      boundaries.add(`unresolved descriptor: ${id}`)
      return
    }
    if (reached[id]) return
    reached[id] = definition
    Object.values(definition.fields)
      .flatMap((f) => f.refs)
      .forEach(visit)
  }
  ;[trajectory, step, stepEnum].forEach(visit)
  // Each native step discriminator needs its own translation decision, even
  // when its payload declaration is shared with another enum value.
  for (const [name, field] of Object.entries(reached[stepEnum]!.fields)) {
    const id = `${stepEnum}::${name}`
    reached[id] = {
      id,
      kind: 'step-variant',
      fields: {},
      signature: field.signature,
      source: reached[stepEnum]!.source,
      evidence: 'code',
    }
  }
  if (reached['google.protobuf.Any'])
    boundaries.add(
      'google.protobuf.Any: dynamic type_url requires corpus resolution; static closure does not establish payload coverage',
    )
  boundaries.add(
    'FileDescriptorProto boundaries are inferred from ordered embedded wire fields; unknown future top-level descriptor fields require extractor review. Complete selected candidate bytes are retained.',
  )
  errors.forEach((e) => boundaries.add(`rejected descriptor candidate: ${e}`))
  const extras = extractAgyBinaryExtras(data)
  for (const [id, def] of Object.entries(extras.definitions)) reached[id] = def
  const relevant = new Set(Object.values(reached).map((d) => d.source))
  for (const id of duplicateDefinitions)
    if (reached[id])
      boundaries.add(`different embedded descriptor copies: ${id}; first copy selected; all copies retained`)
  const selected = Object.fromEntries(Object.entries(descriptors).filter(([id]) => relevant.has(id.split('#')[0]!)))
  const allSources = [
    ...sources.filter((s) => relevant.has(s.id.split('#')[0]!)),
    ...extras.sources,
  ].sort((a, b) => a.id.localeCompare(b.id))
  return {
    version,
    fingerprint,
    sources: allSources,
    definitions: reached,
    roots: Object.keys(reached).sort(),
    boundaries: [...boundaries].sort(),
    metadata: {
      descriptors: selected,
      step,
      stepEnum,
      trajectory,
      ...(Object.keys(extras.sqliteSchema).length ? { sqliteSchema: extras.sqliteSchema } : {}),
      completeness: 'embedded descriptors + ELF transcript structs + SQLite DDL; dynamic Any is separate',
      unknownWireFieldsRetained: true,
    },
  }
}
