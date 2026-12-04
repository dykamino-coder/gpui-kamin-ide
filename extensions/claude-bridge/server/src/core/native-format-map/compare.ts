import {
  canonical,
  coverageProblems,
  dependencyHash,
  engines,
  structuralDefinition,
  type Mapping,
  type Snapshot,
} from './model.js'

export interface Change {
  engine: string
  kind: string
  path: string
  before?: string
  after?: string
}
export interface Report {
  changes: Change[]
  stale: string[]
  problems: string[]
  directions: { from: string; to: string; outcome: string }[]
  compatibility: { engine: string; newReadsOld: string; rollback: string; binary: string; json: string }[]
  seconds: number
}
function changesAt(
  engine: string,
  kind: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): Change[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].sort().flatMap((path) => {
    if (canonical(before[path]) === canonical(after[path])) return []
    return [
      {
        engine,
        kind: `${kind}:${!(path in before) ? 'added' : !(path in after) ? 'removed' : 'changed'}`,
        path,
        ...(path in before ? { before: canonical(before[path]) } : {}),
        ...(path in after ? { after: canonical(after[path]) } : {}),
      },
    ]
  })
}
// Protobuf enums may have several names for one number. Keep every alias in the
// numbered bucket instead of silently overwriting all but the last declaration.
function numberedFields(
  fields: Snapshot['engines']['antigravity']['definitions'][string]['fields'],
  project: (name: string, field: (typeof fields)[string]) => unknown,
): Record<string, unknown[]> {
  const groups: Record<string, unknown[]> = {}
  for (const [name, field] of Object.entries(fields)) (groups[field.number ?? name] ??= []).push(project(name, field))
  for (const group of Object.values(groups)) group.sort((a, b) => canonical(a).localeCompare(canonical(b)))
  return groups
}
export function mappingProblems(snapshot: Snapshot, mapping: Mapping): string[] {
  const problems: string[] = []
  const rows = new Map(mapping.rows.map((row) => [`${row.engine}/${row.id}`, row]))
  if (rows.size !== mapping.rows.length) problems.push('duplicate mapping rows')
  for (const engine of engines)
    for (const id of snapshot.engines[engine].roots) {
      const row = rows.get(`${engine}/${id}`)
      if (!row) {
        problems.push(`missing mapping: ${engine}/${id}`)
        continue
      }
      const expectedHash = dependencyHash(snapshot.engines[engine], id)
      if (row.reviewedHash !== expectedHash)
        problems.push(`${row.reviewedHash ? 'stale' : 'unreviewed'} mapping: ${engine}/${id}`)
      if (!row.bridge) problems.push(`missing Bridge decision: ${engine}/${id}`)
      for (const target of engines.filter((target) => target !== engine)) {
        const decision = row.targets[target]
        if (
          !decision?.evidence ||
          !decision.loss ||
          !['lossless', 'lossy', 'unsupported', 'unknown'].includes(decision.outcome)
        )
          problems.push(`missing target decision: ${engine}/${id}->${target}`)
        if (decision?.outcome === 'unknown') problems.push(`unresolved target decision: ${engine}/${id}->${target}`)
        if (decision?.reviewedHash !== expectedHash)
          problems.push(
            `${decision?.reviewedHash ? 'stale' : 'unreviewed'} target decision: ${engine}/${id}->${target}`,
          )
      }
    }
  return problems
}
export function compare(before: Snapshot, after: Snapshot, mapping: Mapping): Report {
  const changes: Change[] = []
  for (const engine of engines) {
    const a = before.engines[engine],
      b = after.engines[engine]
    changes.push(
      ...changesAt(
        engine,
        'client',
        { version: a.version, fingerprint: a.fingerprint },
        { version: b.version, fingerprint: b.fingerprint },
      ),
    )
    changes.push(
      ...changesAt(
        engine,
        'source',
        Object.fromEntries(a.sources.map((s) => [s.id, s])),
        Object.fromEntries(b.sources.map((s) => [s.id, s])),
      ),
    )
    for (const id of [...new Set([...Object.keys(a.definitions), ...Object.keys(b.definitions)])].sort()) {
      const x = a.definitions[id],
        y = b.definitions[id]
      const observed = x?.kind === 'observed-record' || y?.kind === 'observed-record'
      const fields = (d: typeof x | undefined) =>
        Object.fromEntries(
          Object.entries(
            numberedFields(d ? structuralDefinition(d).fields : {}, (name, field) => ({ name, ...field })),
          ).map(([number, group]) => [`${id}/${number}`, group]),
        )
      changes.push(...changesAt(engine, observed ? 'observed-field' : 'field', fields(x), fields(y)))
      if (!x || !y)
        changes.push({ engine, kind: `${observed ? 'observed-type' : 'type'}:${x ? 'removed' : 'added'}`, path: id })
      else {
        if (x.signature !== y.signature)
          changes.push({ engine, kind: 'definition:changed', path: id, before: x.signature, after: y.signature })
        changes.push(
          ...changesAt(
            engine,
            'evidence',
            {
              [id]: {
                type: x.evidence,
                fields: Object.fromEntries(Object.entries(x.fields).map(([name, f]) => [name, f.evidence])),
              },
            },
            {
              [id]: {
                type: y.evidence,
                fields: Object.fromEntries(Object.entries(y.fields).map(([name, f]) => [name, f.evidence])),
              },
            },
          ),
        )
      }
    }
    changes.push(
      ...changesAt(
        engine,
        'analysis',
        { boundaries: a.boundaries, metadata: a.metadata },
        { boundaries: b.boundaries, metadata: b.metadata },
      ),
    )
  }
  changes.push(
    ...changesAt(
      'corpus',
      'coverage',
      { observations: before.coverage.observations, any: before.coverage.any, copies: before.coverage.copies },
      { observations: after.coverage.observations, any: after.coverage.any, copies: after.coverage.copies },
    ),
  )
  const stale = mapping.rows
    .filter((row) => {
      const capture = after.engines[row.engine]
      return !capture.definitions[row.id] || dependencyHash(capture, row.id) !== (row.reviewedHash || row.basisHash)
    })
    .map((row) => `${row.engine}/${row.id}`)
  const problems = [
    ...coverageProblems(before).map((p) => `before: ${p}`),
    ...coverageProblems(after).map((p) => `after: ${p}`),
    ...mappingProblems(after, mapping),
  ]
  return {
    changes,
    stale,
    problems,
    seconds: 0,
    directions: engines.flatMap((from) =>
      engines
        .filter((to) => to !== from)
        .map((to) => ({ from, to, outcome: 'unverified: transfer/reopen acceptance belongs to the follow-up PR' })),
    ),
    compatibility: engines.map((engine) => {
      const a = before.engines[engine],
        b = after.engines[engine]
      const numbered = (capture: typeof a, json: boolean) =>
        Object.fromEntries(
          Object.values(capture.definitions)
            .filter((d) => d.kind === 'message' || d.kind === 'enum')
            .map((d) => [
              d.id,
              numberedFields(d.fields, (name, f) =>
                json ? { name, jsonName: f.jsonName } : (f.wireSignature ?? f.signature),
              ),
            ]),
        )
      const status = (json: boolean) =>
        engine !== 'antigravity'
          ? 'not a protobuf format; replay unverified'
          : canonical(numbered(a, json)) === canonical(numbered(b, json))
            ? 'no detected field-level change; descriptor options and replay still require review'
            : 'field-level change detected; compatibility requires explicit review'
      return {
        engine,
        newReadsOld: 'unverified: declarations alone do not prove replay',
        rollback: 'unverified: declarations alone do not prove replay',
        binary: status(false),
        json: status(true),
      }
    }),
  }
}
export function markdown(report: Report): string {
  return [
    '# Native history format comparison',
    '',
    `Full command: ${report.seconds.toFixed(3)} seconds. Verdict: ${report.problems.length ? 'INSUFFICIENT / REVIEW REQUIRED (red)' : 'structural checks passed; transfer remains unverified'}.`,
    '',
    '| Engine | Change | Source / type / field |',
    '| --- | --- | --- |',
    ...report.changes.map((change) => `| ${change.engine} | ${change.kind} | ${change.path.replaceAll('|', '\\|')} |`),
    '',
    '## Changed sources and field details',
    '',
    ...report.changes
      .filter((c) => c.kind.startsWith('field:') || c.kind.startsWith('source:'))
      .map(
        (c) =>
          `### ${c.engine}: ${c.path}\n\nBefore: \`${c.before ?? '(absent)'}\`\n\nAfter: \`${c.after ?? '(absent)'}\`\n`,
      ),
    '',
    '## Dependent translation rows requiring explicit review',
    '',
    ...report.stale.map(
      (id) =>
        `- ${id} → ${engines.filter((engine) => engine !== id.split('/')[0]).join(', ')} (each receiver requires a new reviewedHash and decision)`,
    ),
    '',
    '## Coverage and mapping failures',
    '',
    ...report.problems.map((p) => `- ${p}`),
    '',
    '## Transfer directions',
    '',
    ...report.directions.map((d) => `- ${d.from} → ${d.to}: ${d.outcome}`),
    '',
    '## Replay compatibility',
    '',
    ...report.compatibility.map(
      (c) =>
        `- ${c.engine}: new reads old — ${c.newReadsOld}; rollback — ${c.rollback}; binary — ${c.binary}; JSON — ${c.json}`,
    ),
    '',
    'Protobuf fields are matched by number. Field names/jsonName affect JSON; number/type/cardinality/oneof affect wire interpretation. Raw descriptor changes require review even when the abbreviated field view is unchanged.',
    '',
  ].join('\n')
}
