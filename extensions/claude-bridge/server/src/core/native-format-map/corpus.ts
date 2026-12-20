import { createReadStream } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { dirname, resolve } from 'node:path'
import { engines, hash, isProtobufEngine, scenarios, type Engine, type Snapshot } from './model.js'
import { wire } from './protobuf.js'

export interface CorpusFile {
  path: string
  engine: Engine
  version: string
  origin: 'native-history' | 'cli-transcript-input' | 'bridge-output' | 'unknown'
  provenance: string
  sha256: string
  scenarios: string[]
  format: 'jsonl' | 'json-array' | 'native-step-hex-array'
}
export interface CorpusManifest {
  schemaVersion: 1
  files: CorpusFile[]
}
const name = /^[A-Za-z_][A-Za-z0-9_.-]{0,100}$/
const snake = (value: string) => value.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()

/** Manifest gives origin; shape alone must never turn a CLI input into Bridge output. */
export async function addCorpus(snapshot: Snapshot, manifestPath: string): Promise<void> {
  const manifest = JSON.parse((await readFile(manifestPath, 'utf8')).replace(/^\uFEFF/, '')) as CorpusManifest
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.files)) throw new Error('Invalid corpus manifest')
  const coverage = snapshot.coverage,
    seen = new Set<string>()
  function reject(reason: string): void {
    coverage.rejected++
    coverage.reasons[reason] = (coverage.reasons[reason] ?? 0) + 1
  }
  for (const file of manifest.files) {
    coverage.files++
    if (
      !engines.includes(file.engine) ||
      !name.test(file.provenance) ||
      !['native-history', 'cli-transcript-input', 'bridge-output', 'unknown'].includes(file.origin) ||
      !['jsonl', 'json-array', 'native-step-hex-array'].includes(file.format) ||
      typeof file.version !== 'string' ||
      !/^(?:\d+\.\d+\.\d+|unknown)$/.test(file.version) ||
      !/^[\da-f]{64}$/.test(file.sha256) ||
      !Array.isArray(file.scenarios) ||
      !file.scenarios.every((s) => (scenarios as readonly string[]).includes(s))
    )
      throw new Error('Invalid corpus provenance/scenarios')
    const path = resolve(dirname(manifestPath), file.path)
    const digest = hash(await readFile(path))
    const copy = {
      sha256: digest,
      engine: file.engine,
      version: file.version,
      origin: file.origin,
      provenance: file.provenance,
      accepted: 0,
      rejected: 0,
      scenarios: [...file.scenarios],
    }
    coverage.copies.push(copy)
    if (digest !== file.sha256) {
      reject('manifest fingerprint mismatch')
      copy.rejected++
      continue
    }
    if (seen.has(digest)) {
      reject('duplicate corpus copy')
      copy.rejected++
      continue
    }
    seen.add(digest)
    let accepted = 0,
      rejected = 0
    const current = file.version === snapshot.engines[file.engine].version
    const qualified = current && file.origin === 'native-history'
    const capture = snapshot.engines[file.engine]
    const declaredNames = new Set(Object.values(capture.definitions).flatMap((d) => Object.keys(d.fields)))
    const observe = (value: unknown): void => {
      coverage.lines++
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        reject('record is not an object')
        rejected++
        return
      }
      const record = value as Record<string, unknown>
      const rawType = record['type']
      const tag =
        typeof rawType === 'string' && name.test(rawType)
          ? rawType
          : typeof rawType === 'number' && Number.isSafeInteger(rawType)
            ? `number-${rawType}`
            : 'unknown-tag'
      if (tag === 'unknown-tag') {
        reject('unknown or unsafe record tag')
        rejected++
      } else {
        coverage.accepted++
        accepted++
      }
      // Historical and unknown-origin copies remain supplemental; do not assert current writer fields.
      const prefix = `${file.engine}/${current ? 'current' : 'historical'}/${file.origin}/${tag}`
      const fields: string[] = []
      const skipped = (prefix: string): void => {
        const boundary = `Skipped corpus branch: ${prefix || '<record>'} (unknown key or depth limit; key and values omitted)`
        if (!capture.boundaries.includes(boundary)) capture.boundaries.push(boundary)
      }
      const paths = (item: unknown, prefix = '', depth = 0): void => {
        if (!item || typeof item !== 'object') return
        if (depth > 12) {
          skipped(prefix)
          return
        }
        if (Array.isArray(item)) {
          item.forEach((child) => paths(child, `${prefix}[]`, depth + 1))
          return
        }
        for (const [key, child] of Object.entries(item))
          if (name.test(key) && (!prefix || declaredNames.has(key))) {
            const path = prefix ? `${prefix}.${key}` : key
            fields.push(path)
            paths(child, path, depth + 1)
          } else skipped(prefix)
      }
      paths(record)
      coverage.observations[prefix] = [...new Set([...(coverage.observations[prefix] ?? []), ...fields])].sort()
      if (!qualified) return
      // Match native enum VARIANTS, never a same-named enum declaration (EventMsg).
      const matches = Object.values(capture.definitions).filter(
        (d) =>
          (d.kind === 'variant' && snake(d.id.split('::').at(-1) ?? '') === tag) || d.id.startsWith(`writer::${tag}::`),
      )
      if (matches.length)
        matches.forEach((d) => {
          d.evidence = 'both'
          // Only top-level fields belong to this declaration; nested paths stay in observations.
          for (const field of fields.filter((f) => !f.includes('.') && !f.includes('['))) {
            if (d.fields[field]) d.fields[field]!.evidence = 'both'
          }
        })
      {
        const id = `sample::${file.origin}::${tag}`
        const definition = capture.definitions[id] ?? {
          id,
          kind: 'observed-record',
          fields: {},
          signature: 'sample presence only; no requiredness/type inference',
          source: file.origin,
          evidence: 'sample' as const,
        }
        for (const field of fields)
          definition.fields[field] = {
            signature: 'observed; requiredness and type unknown',
            refs: [],
            evidence: 'sample',
          }
        capture.definitions[id] = definition
        if (!capture.roots.includes(id)) capture.roots.push(id)
      }
      // Only a descriptor name in a type URL is retained, never its payload or URL host.
      const inspectAny = (item: unknown): void => {
        if (!item || typeof item !== 'object') return
        if (Array.isArray(item)) {
          item.forEach(inspectAny)
          return
        }
        const object = item as Record<string, unknown>,
          url = object['@type'] ?? object['type_url']
        if (typeof url === 'string') {
          const type = url.split('/').at(-1)!
          const safe = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(type) ? type : 'unknown-type-url'
          coverage.any[safe] = capture.definitions[safe] ? 'resolved' : 'unknown'
        }
        Object.values(object).forEach(inspectAny)
      }
      inspectAny(record)
      // Native rollout payloads have their own discriminant and must be confirmed separately.
      if (
        record['payload'] &&
        typeof record['payload'] === 'object' &&
        !Array.isArray(record['payload']) &&
        'type' in record['payload']
      ) {
        const payload = record['payload'] as Record<string, unknown>
        const type = payload['type']
        if (typeof type === 'string' && name.test(type))
          for (const d of Object.values(capture.definitions)) {
            if (d.kind !== 'variant' || snake(d.id.split('::').at(-1) ?? '') !== type) continue
            d.evidence = 'both'
            for (const field of Object.keys(payload)) if (d.fields[field]) d.fields[field]!.evidence = 'both'
          }
      }
    }
    const observeProto = (value: unknown): void => {
      coverage.lines++
      const payload =
        value && typeof value === 'object' && !Array.isArray(value)
          ? (value as Record<string, unknown>)['payload']
          : undefined
      if (!isProtobufEngine(file.engine) || typeof payload !== 'string' || !/^(?:[\da-f]{2})+$/i.test(payload)) {
        reject('invalid native step hex')
        rejected++
        return
      }
      const step = (capture.metadata as Record<string, unknown>)['step']
      if (typeof step !== 'string') throw new Error('Native step descriptor missing')
      const observed: Record<string, Set<string>> = {}
      const any: Record<string, 'resolved' | 'unknown'> = {}
      const unknownEnums = new Set<string>()
      const visit = (data: Buffer, id: string, depth: number): void => {
        if (depth > 64) throw new Error('native protobuf nesting limit')
        const definition = capture.definitions[id]
        if (!definition) return
        const fields = wire(data),
          names = (observed[id] ??= new Set<string>())
        for (const item of fields) {
          const found = Object.entries(definition.fields).find(([, f]) => f.number === item.number)
          names.add(found ? `${item.number}:${found[0]}` : `${item.number}:unknown-wire-field`)
          if (!found) continue
          const field = found[1]
          for (const ref of field.refs) {
            const enumeration = capture.definitions[ref]
            if (enumeration?.kind === 'enum' && item.wire === 0) {
              const number = Number(BigInt.asIntN(32, BigInt(item.value as number | string)))
              if (!Object.values(enumeration.fields).some((f) => f.number === number)) {
                names.add(`${item.number}:unknown-enum-${number}`)
                unknownEnums.add(`${ref}/${number}`)
              }
            }
          }
          if (Buffer.isBuffer(item.value) && item.wire === 2) {
            for (const ref of field.refs)
              if (capture.definitions[ref]?.kind === 'message') visit(item.value, ref, depth + 1)
          }
        }
        if (id === 'google.protobuf.Any') {
          const url = fields.find((f) => f.number === 1)?.value
          const type = Buffer.isBuffer(url) ? url.toString('utf8').split('/').at(-1)! : ''
          const safe = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)+$/.test(type) ? type : 'unknown-type-url'
          any[safe] = capture.definitions[safe] ? 'resolved' : 'unknown'
          const body = fields.find((f) => f.number === 2)?.value
          if (Buffer.isBuffer(body) && capture.definitions[safe]) visit(body, safe, depth + 1)
        }
      }
      try {
        visit(Buffer.from(payload, 'hex'), step, 0)
      } catch {
        reject('malformed native step protobuf')
        rejected++
        return
      }
      for (const [id, fields] of Object.entries(observed)) {
        const key = `${file.engine}/${current ? 'current' : 'historical'}/${file.origin}/${id}`
        coverage.observations[key] = [...new Set([...(coverage.observations[key] ?? []), ...fields])].sort()
        if (qualified) {
          const definition = capture.definitions[id]!
          definition.evidence = 'both'
          for (const [name, field] of Object.entries(definition.fields))
            if (fields.has(`${field.number}:${name}`)) field.evidence = 'both'
        }
      }
      Object.assign(coverage.any, any)
      if (unknownEnums.size) {
        reject('unknown native enum value')
        rejected++
        return
      }
      coverage.accepted++
      accepted++
    }
    if (file.format === 'json-array' || file.format === 'native-step-hex-array') {
      let values: unknown
      try {
        values = JSON.parse(await readFile(path, 'utf8'))
      } catch {
        reject('malformed JSON array')
        rejected++
      }
      if (values !== undefined) {
        if (!Array.isArray(values)) {
          reject('JSON corpus is not an array')
          rejected++
        } else values.forEach(file.format === 'native-step-hex-array' ? observeProto : observe)
      }
    } else {
      const lines = createInterface({ input: createReadStream(path), crlfDelay: Infinity })
      for await (const line of lines) {
        if (!line.trim()) continue
        let value: unknown
        try {
          value = JSON.parse(line.replace(/^\uFEFF/, ''))
        } catch {
          coverage.lines++
          reject('malformed JSONL line')
          rejected++
          continue
        }
        observe(value)
      }
    }
    if (qualified && accepted > 0 && rejected === 0)
      coverage.scenarios[file.engine] = [...new Set([...coverage.scenarios[file.engine], ...file.scenarios])].sort()
    else if (file.scenarios.length)
      coverage.reasons['scenario copy unqualified'] = (coverage.reasons['scenario copy unqualified'] ?? 0) + 1
    copy.accepted = accepted
    copy.rejected = rejected
  }
}
