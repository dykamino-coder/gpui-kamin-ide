// One loaded installation owns its API capabilities and intermediate resources.
// Revocation applies to captured methods too, including an activate still awaiting.
export class ModuleGeneration {
  private live = true
  private readonly resources = new Set<{ dispose: () => unknown }>()
  private readonly wrapped = new WeakMap<object, object>()
  private readonly originals = new WeakMap<object, object>()

  assertLive(): void {
    if (!this.live) throw new Error("Extension installation has been unloaded")
  }

  own<T>(value: T): T {
    if (value && (typeof value === "object" || typeof value === "function")) {
      const disposable = value as { dispose?: unknown }
      if (typeof disposable.dispose === "function") {
        this.resources.add(value as unknown as { dispose: () => unknown })
      }
    }
    return value
  }

  api<T>(value: T): T {
    if (!value || (typeof value !== "object" && typeof value !== "function")) return value
    const object = value as object
    const prior = this.wrapped.get(object)
    if (prior) return prior as T
    const generation = this
    const unwrap = (v: unknown): unknown => v && (typeof v === "object" || typeof v === "function")
      ? generation.originals.get(v as object) ?? v : v
    const result = (v: unknown): unknown => {
      if (v && typeof (v as { then?: unknown }).then === "function") return Promise.resolve(v).then(next => {
        if (!generation.live) {
          generation.own(next)
          generation.disposeResources()
          generation.assertLive()
        }
        return generation.api(generation.own(next))
      })
      return generation.api(generation.own(v))
    }
    // A neutral target avoids Proxy invariants on frozen API members and class
    // prototypes. The real object's receiver is preserved for private fields.
    const target = typeof value === "function" ? function () {}.bind(undefined)
      : Array.isArray(value) ? [] : {}
    const proxy = new Proxy(target, {
      get(_target, key) {
        generation.assertLive()
        return generation.api(Reflect.get(object, key, object))
      },
      set(_target, key, next) {
        generation.assertLive()
        return Reflect.set(object, key, unwrap(next), object)
      },
      has(_target, key) { generation.assertLive(); return Reflect.has(object, key) },
      ownKeys() { generation.assertLive(); return Reflect.ownKeys(object) },
      getOwnPropertyDescriptor(_target, key) {
        generation.assertLive()
        if (Array.isArray(value) && key === "length") return Reflect.getOwnPropertyDescriptor(target, key)
        const descriptor = Reflect.getOwnPropertyDescriptor(object, key)
        return descriptor && { configurable: true, enumerable: descriptor.enumerable ?? false,
          writable: true, value: generation.api(Reflect.get(object, key, object)) }
      },
      getPrototypeOf() { generation.assertLive(); return Reflect.getPrototypeOf(object) },
      apply(_target, receiver, args) {
        generation.assertLive()
        return result(Reflect.apply(object as (...a: unknown[]) => unknown, unwrap(receiver), args.map(unwrap)))
      },
      construct(_target, args) {
        generation.assertLive()
        return result(Reflect.construct(object as new (...a: unknown[]) => object, args.map(unwrap))) as object
      },
    })
    this.wrapped.set(object, proxy)
    this.originals.set(proxy, object)
    return proxy as T
  }

  revoke(): void {
    this.live = false
    this.disposeResources()
  }

  private disposeResources(): void {
    const resources = [...this.resources]
    this.resources.clear()
    for (const resource of resources.reverse()) {
      try { resource.dispose() } catch (error) { console.warn("Extension resource disposal failed", error) }
    }
  }
}
