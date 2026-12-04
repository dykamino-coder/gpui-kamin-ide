import { expect, it } from "vitest"
import { URI } from "vscode-uri"
import { Location, Range } from "./classes-core.js"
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

