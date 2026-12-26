import { expect, it } from "vitest"
import { URI } from "vscode-uri"
import { registerLspCommands } from "../lsp-commands.js"
import { Registry } from "../registry.js"
import { CancellationTokenSource, Location, Range } from "./classes-core.js"
import { LanguageFeatures } from "./language-features.js"
import { TextDocument } from "./text-document.js"

function docFor(content: string, languageId: string) {
  return (uri: string) => new TextDocument(URI.file(uri), () => ({ uri, languageId, version: 1, content }))
}

it('preserves active native provider failures across hover, definition and references with healthy recovery', async () => {
  const lf = new LanguageFeatures()
  const document = docFor('x', 'ts')
  const features = [
    {
      name: 'Hover', query: () => lf.provideHover('/a.ts', 'ts', 0, 0),
      register: (provideHover: () => unknown) => lf.registerHoverProvider('ts', { provideHover }, document),
      recovered: { contents: ['recovered'] },
    },
    {
      name: 'Definition', query: () => lf.provideDefinition('/a.ts', 'ts', 0, 0),
      register: (provideDefinition: () => unknown) => lf.registerDefinitionProvider('ts', { provideDefinition }, document),
      recovered: [new Location(URI.file('/a.ts'), new Range(0, 0, 0, 1))],
    },
    {
      name: 'References', query: () => lf.provideReferences('/a.ts', 'ts', 0, 0, true),
      register: (provideReferences: () => unknown) => lf.registerReferenceProvider('ts', { provideReferences }, document),
      recovered: [new Location(URI.file('/a.ts'), new Range(0, 0, 0, 1))],
    },
  ]
  for (const feature of features) {
    expect(await feature.query()).toEqual([])
    feature.register(() => { throw new Error(`native ${feature.name} failed`) })
    feature.register(() => [])
    await expect(feature.query()).rejects.toThrow(`native ${feature.name} failed`)
    feature.register(() => feature.recovered)
    expect(await feature.query()).toHaveLength(1)
  }
})

it("tells an unserved language from a provider that found nothing", async () => {
  const registry = new Registry()
  const features = new LanguageFeatures()
  registerLspCommands(registry, features, { documents: { get: uri => uri === "/a.ts" ? { languageId: "ts" } as never : undefined } })
  const has = (uri: string, kind: string) => registry.executeCommand("_kaminide.hasLanguageProvider", { fsPath: uri }, kind)
  const document = docFor("x", "ts")
  for (const [kind, add] of [
    ["hover", () => features.registerHoverProvider("ts", { provideHover: () => null }, document)],
    ["definition", () => features.registerDefinitionProvider("ts", { provideDefinition: () => null }, document)],
    ["references", () => features.registerReferenceProvider("ts", { provideReferences: () => null }, document)],
  ] as const) {
    expect(await has("/a.ts", kind)).toBe(false)
    const registration = add()
    expect(await has("/a.ts", kind)).toBe(true)
    expect(await has("/a.unknown", kind)).toBe(false)
    registration.dispose()
    expect(await has("/a.ts", kind)).toBe(false)
  }
  await expect(has("/a.ts", "rename")).rejects.toThrow(/Unknown language provider kind/)
})

it.each(["Hover", "Definition", "Reference"])("cancels a running %s provider without calling the next one", async name => {
  const registry = new Registry()
  const features = new LanguageFeatures()
  registerLspCommands(registry, features, { documents: { get: () => undefined } })
  const task = new AbortController()
  let calls = 0
  let cancelled = 0
  const run = (raw: unknown) => {
    const token = raw as CancellationTokenSource["token"]
    calls++
    token.onCancellationRequested(() => { cancelled++ })
    task.abort()
    return []
  }
  const doc = docFor("x", "ts")
  for (let i = 0; i < 2; i++) {
    features.registerHoverProvider("*", { provideHover: (_, __, token) => run(token) }, doc)
    features.registerDefinitionProvider("*", { provideDefinition: (_, __, token) => run(token) }, doc)
    features.registerReferenceProvider("*", { provideReferences: (_, __, ___, token) => run(token) }, doc)
  }
  const ask = () => registry.executeCommand(`vscode.execute${name}Provider`, "/a.ts", { line: 0, character: 0 }, task.signal)
  await expect(ask()).rejects.toThrow(/abort|cancel/i)
  expect(cancelled).toBe(1)
  await expect(ask()).rejects.toThrow(/abort|cancel/i)
  expect(calls).toBe(1)
})

it("delivers cancellation once and respects unsubscribed and disposed listeners", () => {
  const source = new CancellationTokenSource()
  const seen: boolean[] = []
  source.token.onCancellationRequested(() => seen.push(false)).dispose()
  source.token.onCancellationRequested(() => seen.push(source.token.isCancellationRequested))
  source.cancel()
  source.cancel()
  const disposed = new CancellationTokenSource()
  disposed.token.onCancellationRequested(() => seen.push(false))
  disposed.dispose()
  disposed.cancel()
  expect(seen).toEqual([true])
})
