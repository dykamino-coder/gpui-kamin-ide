import { clientVersion, inspectClient, type Config } from './inspect-client.js'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { addCorpus } from './corpus.js'
import { compare, mappingProblems, markdown } from './compare.js'
import { runMarkers } from './markers.js'
import { auditAllDecisionTables, summarizeDecisionTable } from './field-decisions.js'
import { generateAllDecisionTables, loadDecisionOverrides, writeDecisionTables } from './generate-decisions.js'
import {
  coverageProblems,
  dependencyHash,
  decisionHashes,
  emptyCoverage,
  engines,
  hash,
  type Mapping,
  type Snapshot,
  type Source,
} from './model.js'

export type { Config } from './inspect-client.js'
const json = async <T>(path: string): Promise<T> =>
  JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, '')) as T
const save = async (path: string, value: unknown) => writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8')

export function identityProblems(a: Snapshot, b: Snapshot): string[] {
  return engines.flatMap((engine) =>
    ['version', 'fingerprint']
      .filter(
        (key) =>
          a.engines[engine][key as 'version' | 'fingerprint'] !== b.engines[engine][key as 'version' | 'fingerprint'],
      )
      .map((key) => `${engine}: client ${key} differs from pinned snapshot`),
  )
}
/** Hash production core/shared code; including extra files deliberately over-invalidates. */
export async function bridgeSources(): Promise<Source[]> {
  const source = fileURLToPath(new URL('../../', import.meta.url))
  const sources: Source[] = []
  const visit = async (relative: string): Promise<void> => {
    for (const entry of await readdir(join(source, relative), { withFileTypes: true })) {
      const id = `${relative}/${entry.name}`
      if (entry.isDirectory()) {
        if (!['native-format-map', 'fixtures'].includes(entry.name)) await visit(id)
      } else if (entry.name.endsWith('.ts') && !entry.name.includes('.test.'))
        sources.push({
          id,
          role: 'writer',
          sha256: hash((await readFile(join(source, id), 'utf8')).replaceAll('\r\n', '\n')),
        })
    }
  }
  await visit('core')
  await visit('shared')
  return sources.sort((a, b) => a.id.localeCompare(b.id))
}
export async function capture(config: Config): Promise<Snapshot> {
  // A native client can be hundreds of MB. Release its bytes before reading the next.
  const snapshot: Snapshot = {
    schemaVersion: 1,
    extractorVersion: 1,
    image: config.image,
    bridgeSources: await bridgeSources(),
    coverage: emptyCoverage(),
    engines: {
      claude: await inspectClient(config, 'claude'),
      codex: await inspectClient(config, 'codex'),
      antigravity: await inspectClient(config, 'antigravity'),
    },
  }
  if (config.corpus) await addCorpus(snapshot, config.corpus)
  return snapshot
}
export function mappingTemplate(snapshot: Snapshot): Mapping {
  const directionHash = decisionHashes(snapshot)
  return {
    schemaVersion: 1,
    rows: engines.flatMap((engine) =>
      snapshot.engines[engine].roots.map((id) => ({
        engine,
        id,
        basisHash: dependencyHash(snapshot.engines[engine], id),
        reviewedHash: '',
        bridge: 'Unreviewed: no field-level native → Bridge preservation decision.',
        targets: Object.fromEntries(
          engines
            .filter((target) => target !== engine)
            .map((target) => [
              target,
              {
                outcome: 'unknown',
                loss: 'Not established. Source declarations do not prove transfer or target replay.',
                evidence: `See snapshot ${engine}/${id}, its reachable definitions and analysis boundaries. Transfer acceptance is pending.`,
                reviewedHash: '',
                basisHash: directionHash(engine, id, target),
              },
            ]),
        ),
      })),
    ),
  }
}
export async function main(argv: string[]): Promise<number> {
  const started = performance.now(),
    command = argv.shift(),
    positional: string[] = [],
    options = new Map<string, string>()
  while (argv.length) {
    const value = argv.shift()!
    if (value === '--verify') {
      options.set(value, 'true')
    } else if (value.startsWith('--')) {
      const argument = argv.shift()
      if (!argument || argument.startsWith('--')) throw new Error(`Missing value for ${value}`)
      options.set(value, argument)
    } else positional.push(value)
  }
  const allowed: Record<string, string[]> = {
    inspect: ['--engine', '--config', '--out'],
    check: ['--config', '--check', '--mapping'],
    snapshot: ['--config', '--out', '--check', '--mapping', '--mapping-out'],
    diff: ['--capture-before', '--capture-after', '--before-out', '--after-out', '--mapping', '--out', '--json'],
    markers: ['--config', '--out', '--journals'],
    decisions: ['--snapshot', '--overrides', '--out-dir', '--verify'],
  }
  for (const name of options.keys())
    if (!allowed[command ?? '']?.includes(name)) throw new Error(`Unknown option: ${name}`)
  if (command === 'diff' && options.has('--capture-before') !== options.has('--capture-after'))
    throw new Error('Both capture configurations are required')
  const required = (name: string) => {
    const value = options.get(name)
    if (!value) throw new Error(`Required: ${name}`)
    return value
  }
  const markers = fileURLToPath(new URL('./data/markers.json', import.meta.url))
  if (command === 'markers') {
    const config = await json<Config>(required('--config'))
    const problems = await runMarkers(config, markers, options.get('--out'), options.get('--journals'))
    console.log(JSON.stringify({ seconds: (performance.now() - started) / 1000, problems }))
    return problems.length ? 1 : 0
  }
  if (command === 'inspect') {
    const name = required('--engine')
    const engine = engines.find((id) => id === name)
    if (!engine) throw new Error('Unknown engine: ' + name)
    const out = required('--out')
    const result = await inspectClient(await json<Config>(required('--config')), engine)
    await save(out, result)
    const { version, roots, boundaries } = result
    console.log(JSON.stringify({ engine, version, types: roots.length, boundaries: boundaries.length }))
    return 0
  }
  if (command === 'check') {
    // Explicit diagnostic task, independent of the production Docker build.
    const config = await json<Config>(required('--config')),
      pinned = await json<Snapshot>(required('--check'))
    const problems: string[] = []
    for (const engine of engines) {
      const client = config.clients[engine]
      if (clientVersion(config, engine) !== pinned.engines[engine].version)
        problems.push(`${engine}: client version differs`)
      if (hash(await readFile(client.binary)) !== pinned.engines[engine].fingerprint)
        problems.push(`${engine}: client fingerprint differs`)
    }
    problems.push(...(await runMarkers(config, markers)))
    if (options.has('--mapping'))
      problems.push(
        ...mappingProblems(
          { ...pinned, bridgeSources: await bridgeSources() },
          await json<Mapping>(required('--mapping')),
        ),
      )
    console.log(JSON.stringify({ seconds: (performance.now() - started) / 1000, problems }))
    return problems.length ? 1 : 0
  }
  if (command === 'snapshot') {
    const snapshot = await capture(await json<Config>(required('--config')))
    await save(required('--out'), snapshot)
    if (options.has('--mapping-out')) await save(required('--mapping-out'), mappingTemplate(snapshot))
    const problems = options.has('--check') ? identityProblems(await json<Snapshot>(required('--check')), snapshot) : []
    if (options.has('--mapping'))
      problems.push(...mappingProblems(snapshot, await json<Mapping>(required('--mapping'))))
    problems.push(...coverageProblems(snapshot))
    console.log(
      JSON.stringify({
        seconds: (performance.now() - started) / 1000,
        counts: Object.fromEntries(
          engines.map((e) => [
            e,
            {
              types: snapshot.engines[e].roots.length,
              fields: Object.values(snapshot.engines[e].definitions).reduce(
                (n, d) => n + Object.keys(d.fields).length,
                0,
              ),
              boundaries: snapshot.engines[e].boundaries.length,
            },
          ]),
        ),
        problems,
      }),
    )
    return problems.length ? 1 : 0
  }
  if (command === 'diff') {
    // --capture-before/after includes extraction, hashing, corpus and report in one measured command.
    const before = options.has('--capture-before')
      ? await capture(await json<Config>(required('--capture-before')))
      : await json<Snapshot>(positional[0] ?? '')
    const after = options.has('--capture-after')
      ? await capture(await json<Config>(required('--capture-after')))
      : await json<Snapshot>(positional[1] ?? '')
    if (options.has('--before-out')) await save(required('--before-out'), before)
    if (options.has('--after-out')) await save(required('--after-out'), after)
    const report = compare(before, after, await json<Mapping>(required('--mapping')))
    report.seconds = (performance.now() - started) / 1000
    await writeFile(required('--out'), markdown(report), 'utf8')
    if (options.has('--json')) await save(required('--json'), report)
    console.log(
      JSON.stringify({
        seconds: report.seconds,
        changes: report.changes.length,
        staleRows: report.stale.length,
        problems: report.problems.length,
      }),
    )
    return report.problems.length || report.stale.length ? 1 : 0
  }
  if (command === 'decisions') {
    const here = fileURLToPath(new URL('./', import.meta.url))
    const bridgeRoot = resolve(here, '../../../..')
    const snapshotPath = options.get('--snapshot') ?? join(here, 'data/managed-cli.json')
    const overridesPath = options.get('--overrides') ?? join(here, 'data/decision-overrides.json')
    const outDir = options.get('--out-dir') ?? join(here, 'data/decisions')
    const snapshot = await json<Snapshot>(snapshotPath)
    const overrides = loadDecisionOverrides(overridesPath)
    const tables = options.has('--verify')
      ? generateAllDecisionTables(snapshot, overrides)
      : writeDecisionTables(snapshot, overrides, outDir)
    const problems = auditAllDecisionTables(snapshot, tables, { repoRoot: bridgeRoot })
    if (options.has('--verify')) {
      for (const engine of engines) {
        const expected = `${JSON.stringify(tables[engine], null, 2)}\n`
        const actual = await readFile(join(outDir, `${engine}.json`), 'utf8')
        if (actual !== expected) problems.push(`${engine}: decision table out of date with generator/overrides`)
      }
    }
    const summary = Object.fromEntries(engines.map((e) => [e, summarizeDecisionTable(tables[e])]))
    console.log(JSON.stringify({ seconds: (performance.now() - started) / 1000, summary, problems }))
    return problems.length ? 1 : 0
  }
  throw new Error(
    'Usage: native-format-map inspect --engine ENGINE --config capture.json --out client.json; snapshot --config capture.json --out snapshot.json [--check baseline.json] [--mapping mapping.json] [--mapping-out candidate.json]; diff A.json B.json --mapping mapping.json --out diff.md [--json diff.json] [--capture-before config.json --capture-after config.json]; check --config image.json --check baseline.json [--mapping mapping.json]; markers --config image.json [--out data/markers.json] [--journals DIR]; decisions [--snapshot data/managed-cli.json] [--overrides data/decision-overrides.json] [--out-dir data/decisions] [--verify]',
  )
}
