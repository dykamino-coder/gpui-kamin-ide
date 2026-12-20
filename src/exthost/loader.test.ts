import { describe, expect, it } from "vitest"
import { makeLoader } from "./loader-fixture.js"
import { Registry } from "./registry.js"

describe("ExtensionLoader activation", () => {
  it("activates builtins, then disables/re-enables one at runtime", async () => {
    const registry = new Registry()
    const loader = makeLoader(registry)
    try {
      const descriptors = loader.prepareAll()
      await loader.activateStartup()
      expect(descriptors.length).toBeGreaterThan(0)
      const hello = descriptors.find(d => d.id.endsWith("hello-world"))
      expect(hello?.active).toBe(true)
      expect(hello?.activationError).toBeUndefined()
      expect(registry.hasCommand("hello-world.sayHello")).toBe(true)
      const id = hello?.id ?? ""
      await loader.setExtensionEnabled(id, false)
      expect(registry.hasCommand("hello-world.sayHello")).toBe(false)
      expect(loader.list().find(d => d.id === id)?.enabled).toBe(false)
      await loader.setExtensionEnabled(id, true)
      expect(registry.hasCommand("hello-world.sayHello")).toBe(true)
      expect(loader.list().find(d => d.id === id)?.enabled).toBe(true)
    } finally { await loader.unloadAll() }
  })
})
