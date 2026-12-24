import { descriptor } from '../agy-descriptor.js'
import { describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeClaude } from './claude.js'
import { rustDefinitions, rustWriterFunctions } from './codex.js'
import { extractProtobuf, wire } from './protobuf.js'
import { addCorpus } from './corpus.js'
import { compare, mappingProblems, markdown } from './compare.js'
import { identityProblems, main, mappingTemplate } from './cli.js'
import { ANTIGRAVITY_STEP_TYPES } from '../../src/core/pty/antigravity-steps.js'
import {
  dependencyHash,
  decisionHashes,
  emptyCoverage,
  engines,
  hash,
  scenarios,
  type Capture,
  type Mapping,
  type Snapshot,
} from './model.js'

function fixture(): Snapshot {
  const capture = (): Capture => ({
    version: '1.0.0',
    fingerprint: 'a',
    sources: [],
    definitions: {
      Record: {
        id: 'Record',
        kind: 'record',
        fields: { nested: { signature: 'Nested', refs: ['Nested'] } },
        signature: 'record',
        source: 'fixture',
        evidence: 'code',
      },
      Nested: { id: 'Nested', kind: 'object', fields: {}, signature: 'nested', source: 'fixture', evidence: 'code' },
    },
    roots: ['Record'],
    boundaries: [],
    metadata: {},
  })
  const snapshot: Snapshot = {
    schemaVersion: 1,
    extractorVersion: 1,
    image: 'fixture',
    bridgeSources: [{ id: 'conversation/converter.ts', role: 'writer', sha256: 'original' }],
    coverage: emptyCoverage(),
    engines: { claude: capture(), codex: capture(), antigravity: capture() },
  }
  for (const engine of engines) snapshot.coverage.scenarios[engine] = [...scenarios]
  return snapshot
}
function reviewed(snapshot: Snapshot): Mapping {
  const mapping = mappingTemplate(snapshot)
  const directionHash = decisionHashes(snapshot)
  for (const row of mapping.rows) {
    row.reviewedHash = dependencyHash(snapshot.engines[row.engine], row.id)
    row.bridge = 'fixture decision'
    for (const target of engines.filter((e) => e !== row.engine))
      row.targets[target] = {
        outcome: 'unsupported',
        loss: 'fixture unsupported record',
        evidence: 'fixture evidence',
        reviewedHash: directionHash(row.engine, row.id, target),
      }
  }
  return mapping
}
describe('native format extraction and acceptance boundaries', () => {
  it('keeps diagnostic data and checks out of the production image build', async () => {
    const dockerfile = await readFile(new URL('../../Dockerfile', import.meta.url), 'utf8')
    const ignore = await readFile(new URL('../../.dockerignore', import.meta.url), 'utf8')
    const pkg = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'))
    expect(dockerfile).not.toContain('native-format-map')
    expect(ignore).not.toMatch(/^!.*native-format-map/m)
    // The runtime stage takes the server's code from these folders only, and this one is not in them.
    const shipped = [...dockerfile.matchAll(/^COPY --from=builder \S+ (.+) \S+$/gm)].flatMap((m) => m[1]!.split(' '))
    expect(shipped).toContain('/app/dist')
    expect(shipped.filter((path) => path === '/app' || path.startsWith('/app/test-support'))).toEqual([])
    expect(import.meta.url).toContain('/server/test-support/native-format-map/')
    expect(pkg.scripts['native-format-map:check']).toContain(' check ')
  })
  it('pins a translation candidate for every current root without claiming acceptance', async () => {
    const snapshot = JSON.parse(await readFile(new URL('./data/managed-cli.json', import.meta.url), 'utf8')) as Snapshot
    const mapping = JSON.parse(await readFile(new URL('./data/mapping.json', import.meta.url), 'utf8')) as Mapping
    // Check the pinned data's coverage directly. Full closure hashing belongs to
    // the CLI gate; repeating it for thousands of rows caused contention timeouts.
    const ids = new Set(mapping.rows.map((row) => `${row.engine}/${row.id}`))
    expect(ids.size).toBe(mapping.rows.length)
    for (const engine of engines)
      for (const id of snapshot.engines[engine].roots) expect(ids.has(`${engine}/${id}`)).toBe(true)
    expect(mappingProblems(snapshot, mapping, { allowOpen: true })).toEqual([])
    for (const engine of engines) {
      expect(snapshot.engines[engine].fingerprint).toMatch(/^[a-f\d]{64}$/)
      expect(snapshot.engines[engine].roots.length).toBeGreaterThan(0)
    }
  })

  it('covers every installed Antigravity step enum, including sentinel and config', async () => {
    const snapshot = JSON.parse(await readFile(new URL('./data/managed-cli.json', import.meta.url), 'utf8')) as Snapshot
    const stepEnum = snapshot.engines.antigravity.definitions['exa.cortex_pb.CortexStepType']!
    const native = Object.keys(stepEnum.fields).map((name) => name.replace(/^CORTEX_STEP_TYPE_/, ''))
    expect(native).toHaveLength(119)
    expect([...ANTIGRAVITY_STEP_TYPES].sort()).toEqual(native.sort())
  })

  it('generates open templates while accepting a first confirmed decision in a supplied table', () => {
    const snapshot = fixture()
    const template = mappingTemplate(snapshot)
    expect(template.rows.every((row) => !row.reviewedHash)).toBe(true)
    expect(
      template.rows.every((row) => Object.values(row.targets).every((target) => target.outcome === 'unknown')),
    ).toBe(true)
    template.rows[0] = reviewed(snapshot).rows[0]!
    expect(mappingProblems(snapshot, template, { allowOpen: true })).toEqual([])
  })

  it('invalidates an approved direction when only its recipient or Bridge conversion changes', () => {
    const before = fixture(),
      after = structuredClone(before),
      mapping = reviewed(before)
    after.engines.antigravity.definitions.Nested!.fields.added = { signature: 'String', refs: [] }
    expect(compare(before, after, mapping).problems).toContain('stale target decision: claude/Record->antigravity')
    expect(compare(before, after, mapping).stale).toContain('claude/Record')
    const bridgeOnly = structuredClone(before)
    bridgeOnly.bridgeSources = [{ id: 'conversation/converter.ts', role: 'writer', sha256: 'changed' }]
    expect(mappingProblems(bridgeOnly, mapping)).toContain('stale target decision: claude/Record->codex')
  })

  it.each(['type', 'cardinality'])('flags protobuf JSON changes to %s without a rename', (change) => {
    const before = fixture(),
      after = fixture()
    before.engines.antigravity = extractProtobuf(descriptor(), '1.0.0', 'a')
    after.engines.antigravity = extractProtobuf(
      descriptor('step', 1, change === 'type' ? 12 : 11, change === 'cardinality' ? 1 : 3),
      '1.0.0',
      'a',
    )
    expect(
      compare(before, after, reviewed(before)).compatibility.find((c) => c.engine === 'antigravity')?.json,
    ).toContain('change detected')
  })

  it('returns red for an orphaned stale mapping even with otherwise usable coverage', async () => {
    const before = fixture(),
      after = structuredClone(before),
      mapping = reviewed(before)
    delete after.engines.claude.definitions.Record
    after.engines.claude.roots = []
    const report = compare(before, after, mapping)
    expect(report.stale).toContain('claude/Record')
    expect(markdown(report)).toContain('REVIEW REQUIRED (red)')
    const directory = await mkdtemp(join(tmpdir(), 'fmtmap1-test-'))
    for (const [name, data] of Object.entries({ before, after, mapping }))
      await writeFile(join(directory, `${name}.json`), JSON.stringify(data))
    expect(
      await main([
        'diff',
        join(directory, 'before.json'),
        join(directory, 'after.json'),
        '--mapping',
        join(directory, 'mapping.json'),
        '--out',
        join(directory, 'diff.md'),
      ]),
    ).toBe(1)
  })

  it('reports skipped fresh keys inside known Claude content without publishing private keys or values', async () => {
    const snapshot = fixture()
    snapshot.engines.claude.definitions.Record!.fields.content = { signature: 'array', refs: [] }
    const directory = await mkdtemp(join(tmpdir(), 'fmtmap1-test-'))
    const content = JSON.stringify({ type: 'user', message: { content: [{ freshPrivateKey: 'PRIVATE_SENTINEL' }] } })
    await writeFile(join(directory, 'native.jsonl'), content)
    await writeFile(
      join(directory, 'manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        files: [
          {
            path: 'native.jsonl',
            engine: 'claude',
            version: '1.0.0',
            origin: 'native-history',
            provenance: 'fixture-native',
            sha256: hash(content),
            scenarios: ['message'],
            format: 'jsonl',
          },
        ],
      }),
    )
    await addCorpus(snapshot, join(directory, 'manifest.json'))
    const output = markdown(compare(snapshot, snapshot, reviewed(snapshot)))
    expect(output).toContain('Skipped corpus branch: message.content[]')
    expect(output).not.toContain('freshPrivateKey')
    expect(output).not.toContain('PRIVATE_SENTINEL')
  })

  it('summarizes code separately from observations and only promotes audited transfer fields', () => {
    const before = fixture(),
      after = structuredClone(before),
      mapping = reviewed(before)
    mapping.rows[0]!.transfer = { fields: ['nested'], evidence: 'fixture consumer reads nested' }
    after.engines.claude.definitions.Record!.fields.nested!.signature = 'changed'
    after.engines.codex.definitions.Record!.fields.extra = { signature: 'unclassified', refs: [] }
    const report = compare(before, after, mapping)
    expect(report.transfer.map((entry) => entry.change.path)).toEqual(['Record/nested'])
    expect(report.stale).toContain('claude/Record')
    const output = markdown(report)
    expect(output.indexOf('Record/nested')).toBeLessThan(output.indexOf('<details>'))
    expect(output.indexOf('Record/extra')).toBeGreaterThan(output.indexOf('<details>'))
    expect(output).toContain('partial consumer evidence')
  })

  it('walks backwards through builders/spreads and keeps resume evidence separate', () => {
    const capture = analyzeClaude(
      `
      function appendEntryToExistingFile(transcript, entry) { appendFile(transcript, JSON.stringify(entry) + "\\n"); }
      const extra = { parentUuid: null };
      function build() { return {type: 'user', ...extra, message: { role: 'user' }}; }
      appendEntryToExistingFile('transcript', build());
      const decoy = { type: 'not_written', secret: 'fixture' };
      const resume = {user:'transcript', assistant:'transcript'};
      function reopen(line) { const value = JSON.parse(line); return value.message.content; }
    `,
      '1.0.0',
      'fixture',
    )
    expect(capture.roots.some((id) => id.startsWith('writer::user::'))).toBe(true)
    expect(Object.values(capture.definitions).some((d) => d.fields['parentUuid'])).toBe(true)
    expect(capture.roots.some((id) => id.includes('not_written'))).toBe(false)
    expect(capture.definitions['reader::user']?.fields).toEqual({})
    expect(capture.definitions['reader-paths::reopen']?.fields['value.message.content']).toBeDefined()
  })

  it('retains rollout/EventMsg serde attributes, tuple variants, aliases and nested refs', () => {
    const definitions = rustDefinitions(
      `
      #[serde(tag = "type", content = "payload", rename_all = "snake_case")]
      pub enum RolloutItem { EventMsg(EventMsg), ResponseItem { item: ResponseItem } }
      pub enum EventMsg { ToolError { call_id: String, detail: Option<Detail> } }
      pub struct Detail { #[serde(default)] pub message: String }
      pub(crate) type ResponseItem = Vec<Detail>;
    `,
      'protocol.rs',
    )
    expect(definitions.find((d) => d.id === 'protocol.rs::RolloutItem')?.signature).toContain('rename_all')
    expect(definitions.find((d) => d.id.endsWith('::RolloutItem::EventMsg'))?.fields['0']?.refs).toContain('EventMsg')
    expect(definitions.find((d) => d.id.endsWith('::EventMsg::ToolError'))?.fields['detail']?.refs).toContain('Detail')
    expect(
      definitions.find((d) => d.kind === 'type' && d.id.endsWith('::ResponseItem'))?.fields['alias']?.signature,
    ).toContain('Vec < Detail >')
    const rules = rustWriterFunctions(
      'fn persisted_event_msg(e: EventMsg) { if size < 10 { match e { EventMsg::ToolError { .. } => Some(e), _ => None } } }',
    )
    expect(rules['persisted_event_msg']).toMatchObject({ referencedVariants: ['ToolError'] })
    expect(JSON.stringify(rules)).toContain('size < 10')
    const literals = rustWriterFunctions(
      `fn write_pending_with_recovery<'a>(s: &'a str) { let a = '}'; let b = b'{'; let c = r###"}"###; /* nested /* } */ comment */ append(s); }`,
    )
    expect(literals['write_pending_with_recovery']).toMatchObject({ referencedVariants: [] })
    expect(JSON.stringify(literals)).not.toContain('append(s)')
    const continued = rustWriterFunctions(String.raw`fn write_pending() {
      warn!("retry: \
             {operation}");
      append();
    }`)
    expect(continued['write_pending']).toMatchObject({ referencedVariants: [] })
  })

  it('keeps serde_json Value external instead of resolving an unrelated local declaration', () => {
    const definitions = rustDefinitions(
      `use serde_json::Value;
       pub struct Event { pub payload: Value, pub qualified: serde_json::Value }
       pub enum Value { Unrelated(String) }`,
      'protocol.rs',
    )
    const event = definitions.find((d) => d.id === 'protocol.rs::Event')!
    expect(event.fields['payload']?.refs).toEqual(['serde_json::Value'])
    expect(event.fields['qualified']?.refs).toEqual(['serde_json::Value'])
    const alias = rustDefinitions('use serde_json::Value as JsonValue; pub type Payload = Vec<JsonValue>;', 'alias.rs')
    expect(alias[0]?.fields['alias']?.refs).toContain('serde_json::Value')
  })

  it('inspects one binary without requiring the other clients and preserves duplicate descriptor copies', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'agy-inspect-'))
    try {
      const [binary, config, out] = [join(dir, 'agy'), join(dir, 'client.json'), join(dir, 'result.json')] as const
      const data = Buffer.concat([descriptor(), Buffer.alloc(8), descriptor('second')])
      await writeFile(binary, data)
      const client = { binary, command: process.execPath }
      await writeFile(config, JSON.stringify({ clients: { antigravity: client } }))
      const inspect = (id: string) => main(['inspect', '--config', config, '--out', out, '--engine', id])
      await expect(inspect('unknown')).rejects.toThrow('Unknown engine')
      await expect(inspect('claude')).rejects.toThrow('Missing binary')
      expect(await inspect('antigravity')).toBe(0)
      const result = JSON.parse(await readFile(out, 'utf8')) as Capture
      expect(result.version).toBe(process.versions.node)
      expect(result.fingerprint).toBe(hash(data))
      expect(result.boundaries).toContain(
        'different embedded descriptor copies: fixture.Trajectory; first copy selected; all copies retained',
      )
      expect(JSON.stringify(result.metadata)).toContain(descriptor('second').toString('base64'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps complete descriptor bytes, optional/reserved metadata and matches wire fields by number', () => {
    const a = extractProtobuf(descriptor(), '1.0.0', 'a')
    const b = extractProtobuf(descriptor('renamed'), '1.0.0', 'b')
    expect(a.definitions['fixture.Trajectory']?.fields['step']?.number).toBe(1)
    expect(a.definitions['fixture.Trajectory']?.fields['step']?.signature).toContain('17')
    const raw = JSON.stringify(a.metadata)
    expect(raw).toContain(descriptor().toString('base64'))
    const before = fixture(),
      after = fixture()
    before.engines.antigravity = a
    after.engines.antigravity = b
    const report = compare(before, after, reviewed(before))
    expect(report.changes.some((c) => c.kind === 'field:changed' && c.path === 'fixture.Trajectory/1')).toBe(true)
    expect(report.compatibility.find((c) => c.engine === 'antigravity')?.binary).toContain('no detected')
    expect(report.compatibility.find((c) => c.engine === 'antigravity')?.json).toContain('change detected')
    expect(wire(Buffer.from([8, 1]))[0]?.value).toBe(1)
    expect(() => wire(Buffer.from([18, 255]))).toThrow()
  })

  it('invalidates both receivers for a nested field or writer policy change', () => {
    const before = fixture(),
      after = structuredClone(before),
      mapping = reviewed(before)
    after.engines.codex.definitions['Nested']!.fields['new_field'] = { signature: 'String', refs: [] }
    const report = compare(before, after, mapping)
    expect(report.stale).toContain('codex/Record')
    expect(report.problems).toContain('stale target decision: codex/Record->claude')
    expect(report.problems).toContain('stale target decision: codex/Record->antigravity')
    after.engines.codex = structuredClone(before.engines.codex)
    after.engines.codex.sources.push({ id: 'rollout-policy.rs', role: 'writer', sha256: 'changed' })
    expect(mappingProblems(after, mapping)).toContain('stale mapping: codex/Record')
  })

  it('separates sample confirmation from structural changes and review hashes', () => {
    const before = fixture(),
      after = structuredClone(before)
    after.engines.codex.definitions['Record']!.evidence = 'both'
    after.engines.codex.definitions['Record']!.fields['nested']!.evidence = 'both'
    const report = compare(before, after, reviewed(before))
    expect(report.changes.map((c) => c.kind)).toEqual(['evidence:changed'])
    expect(report.stale).toEqual([])
    expect(report.problems).toEqual([])
  })

  it('fails missing rows, same-version binary replacement, and empty diffs with unusable coverage', () => {
    const before = fixture(),
      after = structuredClone(before)
    expect(mappingProblems(before, { schemaVersion: 1, rows: [] })).toContain('missing mapping: claude/Record')
    after.engines.codex.fingerprint = 'repacked'
    expect(identityProblems(before, after)).toContain('codex: client fingerprint differs from pinned snapshot')
    before.coverage = emptyCoverage()
    after.engines.codex.fingerprint = 'a'
    after.coverage = emptyCoverage()
    const report = compare(before, after, reviewed(before))
    expect(report.changes).toEqual([])
    expect(report.problems).toHaveLength(42)
  })

  it('counts a broken line without dropping valid records, and excludes historical/CLI copies from scenario coverage', async () => {
    const directory = await mkdtemp(join(process.env['FMTMAP_TEST_TMP'] ?? tmpdir(), 'fmtmap1-test-'))
    const content =
      '{"type":"user","message":{"content":"PRIVATE_SENTINEL","privateDictionaryKey":"PRIVATE_VALUE"}}\nBROKEN\n{"type":"assistant"}\n'
    await writeFile(join(directory, 'native.jsonl'), content)
    const manifest = {
      schemaVersion: 1,
      files: [
        {
          path: 'native.jsonl',
          engine: 'claude',
          version: '1.0.0',
          origin: 'native-history',
          provenance: 'fixture-native',
          sha256: hash(content),
          scenarios: ['message'],
          format: 'jsonl',
        },
      ],
    }
    const path = join(directory, 'manifest.json')
    await writeFile(path, JSON.stringify(manifest))
    const snapshot = fixture()
    snapshot.coverage = emptyCoverage()
    await addCorpus(snapshot, path)
    expect(snapshot.coverage.accepted).toBe(2)
    expect(snapshot.coverage.rejected).toBe(1)
    expect(snapshot.coverage.scenarios.claude).toEqual([])
    expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_')
    expect(JSON.stringify(snapshot)).not.toContain('privateDictionaryKey')
    manifest.files[0]!.origin = 'cli-transcript-input'
    manifest.files[0]!.version = '0.9.0'
    await writeFile(path, JSON.stringify(manifest))
    const historical = fixture()
    historical.coverage = emptyCoverage()
    await addCorpus(historical, path)
    expect(historical.coverage.copies[0]?.origin).toBe('cli-transcript-input')
    expect(historical.coverage.scenarios.claude).toEqual([])
  })
})
