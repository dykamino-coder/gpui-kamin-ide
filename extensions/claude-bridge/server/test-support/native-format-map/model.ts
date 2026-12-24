import { createHash } from 'node:crypto'

export const engines = ['claude', 'codex', 'antigravity'] as const
export type Engine = (typeof engines)[number]
/** The enum naming each native step of an engine whose journal is protobuf
 *  (hex `payload` per step); null: the engine's native format is not protobuf. */
export const protobufStepEnum: Readonly<Record<Engine, string | null>> = {
  claude: null,
  codex: null,
  antigravity: 'exa.cortex_pb.CortexStepType',
}
export function isProtobufEngine(engine: string): boolean {
  return (engines as readonly string[]).includes(engine) && protobufStepEnum[engine as Engine] !== null
}
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export interface Field {
  signature: string
  refs: string[]
  number?: number
  jsonName?: string
  wireSignature?: string
  evidence?: 'code' | 'sample' | 'both'
}
export interface Definition {
  id: string
  kind: string
  fields: Record<string, Field>
  signature: string
  source: string
  evidence: 'code' | 'sample' | 'both'
}
export interface Source {
  id: string
  sha256: string
  role: 'writer' | 'reader' | 'declaration' | 'descriptor'
}
export interface Capture {
  version: string
  fingerprint: string
  sources: Source[]
  definitions: Record<string, Definition>
  roots: string[]
  boundaries: string[]
  metadata: Json
}
export const scenarios = [
  'message',
  'tool-result',
  'tool-error',
  'image',
  'compression',
  'unfinished-call',
  'reopen',
] as const
export interface Coverage {
  files: number
  lines: number
  accepted: number
  rejected: number
  reasons: Record<string, number>
  scenarios: Record<Engine, string[]>
  observations: Record<string, string[]>
  any: Record<string, 'resolved' | 'unknown'>
  copies: {
    sha256: string
    engine: Engine
    version: string
    origin: string
    provenance: string
    accepted: number
    rejected: number
    scenarios: string[]
  }[]
}
export interface Snapshot {
  schemaVersion: 1
  extractorVersion: 1
  image: string
  /** LF-normalized production Bridge conversion sources, independently of client versions. */
  bridgeSources?: Source[]
  engines: Record<Engine, Capture>
  coverage: Coverage
}
export type Outcome = 'lossless' | 'lossy' | 'unsupported' | 'unknown'
export interface MappingRow {
  id: string
  engine: Engine
  /** Captured dependencies for an unreviewed candidate; never an approval. */
  basisHash?: string
  reviewedHash: string
  bridge: string
  /** Audited consumer fields for report triage; does not approve a translation. */
  transfer?: { fields: string[]; evidence: string }
  targets: Partial<
    Record<Engine, { outcome: Outcome; loss: string; evidence: string; reviewedHash: string; basisHash?: string }>
  >
}
export interface Mapping {
  schemaVersion: 1
  rows: MappingRow[]
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}
export function hash(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex')
}
function withoutEvidence<T extends { evidence?: unknown }>(value: T): Omit<T, 'evidence'> {
  const rest: Omit<T, 'evidence'> & { evidence?: unknown } = { ...value }
  delete rest.evidence
  return rest
}
/** Sample confirmation is evidence, not a change to a client's declaration. */
export function structuralDefinition(definition: Definition): Omit<Definition, 'evidence'> {
  const fields = Object.entries(definition.fields).map(([name, field]) => [name, withoutEvidence(field)] as const)
  return { ...withoutEvidence(definition), fields: Object.fromEntries(fields) }
}
export function dependencyHash(capture: Capture, root: string): string {
  const reached: Record<string, Omit<Definition, 'evidence'> | string> = {}
  const visit = (id: string) => {
    if (id in reached) return
    const definition = capture.definitions[id]
    reached[id] = definition ? structuralDefinition(definition) : 'UNRESOLVED'
    if (definition) for (const field of Object.values(definition.fields)) field.refs.forEach(visit)
  }
  visit(root)
  // Serializer implementations/macros and file-level descriptor options can change
  // behavior without changing declarations. Conservatively invalidate all rows.
  return hash(canonical({ reached, rules: capture.sources }))
}
export function emptyCoverage(): Coverage {
  return {
    files: 0,
    lines: 0,
    accepted: 0,
    rejected: 0,
    reasons: {},
    scenarios: { claude: [], codex: [], antigravity: [] },
    observations: {},
    any: {},
    copies: [],
  }
}

/** A recipient's complete declaration set is conservative until target reachability is audited. */
export function decisionHashes(snapshot: Snapshot): (engine: Engine, root: string, target: Engine) => string {
  const recipients = Object.fromEntries(
    engines.map((engine) => [
      engine,
      hash(
        canonical({
          definitions: Object.fromEntries(
            Object.entries(snapshot.engines[engine].definitions).map(([id, definition]) => [
              id,
              structuralDefinition(definition),
            ]),
          ),
          sources: snapshot.engines[engine].sources,
        }),
      ),
    ]),
  )
  const bridge = hash(canonical(snapshot.bridgeSources ?? []))
  const sources = new Map<string, string>()
  return (engine, root, target) => {
    const key = `${engine}/${root}`
    if (!sources.has(key)) sources.set(key, dependencyHash(snapshot.engines[engine], root))
    return hash(canonical({ source: sources.get(key), recipient: recipients[target], bridge }))
  }
}
export function coverageProblems(snapshot: Snapshot): string[] {
  return engines
    .flatMap((engine) =>
      scenarios
        .filter((scenario) => !snapshot.coverage.scenarios[engine].includes(scenario))
        .map((scenario) => `${engine}: missing scenario ${scenario}`),
    )
    .concat(snapshot.coverage.rejected ? [`rejected corpus records: ${snapshot.coverage.rejected}`] : [])
    .concat(
      Object.entries(snapshot.coverage.any)
        .filter(([, status]) => status === 'unknown')
        .map(([type]) => `unresolved Any: ${type}`),
    )
}
