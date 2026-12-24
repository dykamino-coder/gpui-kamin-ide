import {
  canonical,
  coverageProblems,
  dependencyHash,
  decisionHashes,
  engines,
  isProtobufEngine,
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
  transfer: { change: Change; rows: string[]; evidence: string[] }[]
  scopedRows: number
  unscopedRows: number
  skippedBranches: string[]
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
export function mappingProblems(snapshot: Snapshot, mapping: Mapping, options: { allowOpen?: boolean } = {}): string[] {
  const problems: string[] = []
  const directionHash = decisionHashes(snapshot)
  const rows = new Map(mapping.rows.map((row) => [`${row.engine}/${row.id}`, row]))
  if (rows.size !== mapping.rows.length) problems.push('duplicate mapping rows')
  for (const row of mapping.rows) {
    if (!engines.includes(row.engine) || !snapshot.engines[row.engine].roots.includes(row.id))
      problems.push(`orphaned mapping: ${row.engine}/${row.id}`)
    if (
      Object.keys(row.targets).some((target) => !engines.includes(target as typeof row.engine) || target === row.engine)
    )
      problems.push(`invalid target: ${row.engine}/${row.id}`)
  }
  for (const engine of engines)
    for (const id of snapshot.engines[engine].roots) {
      const row = rows.get(`${engine}/${id}`)
      if (!row) {
        problems.push(`missing mapping: ${engine}/${id}`)
        continue
      }
      if ((!options.allowOpen || row.reviewedHash) && row.reviewedHash !== dependencyHash(snapshot.engines[engine], id))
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
        if (decision?.outcome === 'unknown' && !options.allowOpen)
          problems.push(`unresolved target decision: ${engine}/${id}->${target}`)
        if (decision?.outcome === 'unknown' && decision.reviewedHash)
          problems.push(`unknown target has approval: ${engine}/${id}->${target}`)
        if (
          (!options.allowOpen || decision?.outcome !== 'unknown') &&
          decision?.reviewedHash !== directionHash(engine, id, target)
        )
          problems.push(
            `${decision?.reviewedHash ? 'stale' : 'unreviewed'} target decision: ${engine}/${id}->${target}`,
          )
        if (decision?.outcome !== 'unknown' && !snapshot.bridgeSources?.length)
          problems.push(`missing Bridge source fingerprint: ${engine}/${id}->${target}`)
      }
    }
  return problems
}
export function compare(before: Snapshot, after: Snapshot, mapping: Mapping): Report {
  const changes: Change[] = []
  changes.push(
    ...changesAt(
      'bridge',
      'source',
      Object.fromEntries((before.bridgeSources ?? []).map((s) => [s.id, s])),
      Object.fromEntries((after.bridgeSources ?? []).map((s) => [s.id, s])),
    ),
  )
  const beforeDirection = decisionHashes(before),
    afterDirection = decisionHashes(after)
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
      return (
        !capture.roots.includes(row.id) ||
        dependencyHash(capture, row.id) !== (row.reviewedHash || row.basisHash) ||
        engines
          .filter((target) => target !== row.engine)
          .some(
            (target) =>
              afterDirection(row.engine, row.id, target) !==
              (row.targets[target]?.reviewedHash ||
                row.targets[target]?.basisHash ||
                beforeDirection(row.engine, row.id, target)),
          )
      )
    })
    .map((row) => `${row.engine}/${row.id}`)
  const problems = [
    ...coverageProblems(before).map((p) => `before: ${p}`),
    ...coverageProblems(after).map((p) => `after: ${p}`),
    ...mappingProblems(after, mapping),
  ]
  return {
    changes,
    transfer: changes.flatMap((change) => {
      if (!/^(field|definition|type):/.test(change.kind)) return []
      const rows = mapping.rows.filter((row) => {
        if (row.engine !== change.engine || !row.transfer?.evidence) return false
        if (change.path === row.id) return true
        return row.transfer.fields.some((field) => {
          const definitions = [before.engines[row.engine].definitions, after.engines[row.engine].definitions]
          return definitions.some((defs) => {
            const value = defs[row.id]?.fields[field]
            return value && change.path === `${row.id}/${value.number ?? field}`
          })
        })
      })
      return rows.length
        ? [{ change, rows: rows.map((r) => `${r.engine}/${r.id}`), evidence: rows.map((r) => r.transfer!.evidence) }]
        : []
    }),
    scopedRows: mapping.rows.filter((row) => row.transfer?.evidence).length,
    unscopedRows: mapping.rows.filter((row) => !row.transfer?.evidence).length,
    skippedBranches: engines.flatMap((engine) =>
      [...new Set([...before.engines[engine].boundaries, ...after.engines[engine].boundaries])]
        .filter((boundary) => boundary.startsWith('Skipped corpus branch:'))
        .map((boundary) => `${engine}: ${boundary}`),
    ),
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
                json
                  ? { name, jsonName: f.jsonName, signature: f.wireSignature ?? f.signature }
                  : (f.wireSignature ?? f.signature),
              ),
            ]),
        )
      const status = (json: boolean) =>
        !isProtobufEngine(engine)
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
  const table = (changes: Change[]) => [
    '| Engine | Change | Source / type / field |',
    '| --- | --- | --- |',
    ...changes.map((change) => `| ${change.engine} | ${change.kind} | ${change.path.replaceAll('|', '\\|')} |`),
  ]
  const count = (engine: string, suffix: string, observed = false) =>
    report.changes.filter(
      (c) =>
        c.engine === engine &&
        c.kind.endsWith(`:${suffix}`) &&
        c.kind.startsWith(observed ? 'observed-field:' : 'field:'),
    ).length
  return [
    '# Native history format comparison',
    '',
    `Full command: ${report.seconds.toFixed(3)} seconds. Verdict: ${report.problems.length || report.stale.length ? 'INSUFFICIENT / REVIEW REQUIRED (red)' : 'structural checks passed; transfer remains unverified'}.`,
    '',
    '## Review summary',
    '',
    '| Engine | Code fields added / removed / changed | Types added / removed / changed | Sample fields added / removed / changed |',
    '| --- | --- | --- | --- |',
    ...engines.map((engine) => {
      const types = (suffix: string) =>
        report.changes.filter((c) => c.engine === engine && c.kind === `type:${suffix}`).length
      const definitions = report.changes.filter((c) => c.engine === engine && c.kind === 'definition:changed').length
      return `| ${engine} | ${count(engine, 'added')} / ${count(engine, 'removed')} / ${count(engine, 'changed')} | ${types('added')} / ${types('removed')} / ${definitions} | ${count(engine, 'added', true)} / ${count(engine, 'removed', true)} / ${count(engine, 'changed', true)} |`
    }),
    '',
    `Total: ${report.changes.length} changes; ${report.stale.length} stale translation rows; ${report.problems.length} acceptance failures. Sample absence is not a code-format removal.`,
    '',
    '### Changes to audited conversation-transfer fields',
    '',
    `Scope: ${report.scopedRows} manually linked mapping rows; ${report.unscopedRows} rows not analyzed. This is partial consumer evidence, not a complete transfer audit or approval. Changes outside that scope remain unclassified. Strict consumer reachability belongs to the follow-up PR. Reachable-definition and source invalidations still apply to every dependent row below.`,
    '',
    ...table(report.transfer.map((entry) => entry.change)),
    '',
    '<details>',
    '<summary>Consumer evidence for the transfer changes above</summary>',
    '',
    ...report.transfer.map(
      ({ change, rows, evidence }) =>
        `- ${change.path}: ${rows.join(', ')} → both receivers. Evidence: ${[...new Set(evidence)].join('; ')}`,
    ),
    '',
    '</details>',
    '',
    '<details>',
    '<summary>Complete changes, source and field details, dependent translations and acceptance failures</summary>',
    '',
    ...table(report.changes),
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
    '## Skipped corpus structure (keys and values omitted)',
    '',
    ...report.skippedBranches.map((branch) => `- ${branch}`),
    '',
    '</details>',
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
    'Protobuf fields are matched by number. JSON checks include names/jsonName, type, cardinality and oneof; wire checks include number/type/cardinality/oneof. Raw descriptor changes require review even when the abbreviated field view is unchanged.',
    '',
  ].join('\n')
}
