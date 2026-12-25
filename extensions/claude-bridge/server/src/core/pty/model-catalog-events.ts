const listeners = new Set<() => void>()

export function modelCatalogChanged(): void {
  for (const listener of listeners) listener()
}

export function onModelCatalogChanged(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
