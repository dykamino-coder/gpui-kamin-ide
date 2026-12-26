// Register readers once at resource creation. Only /health evaluates them;
// terminal chunks and timer ticks neither allocate nor enumerate resources.
const readers = new Map<string, () => number>()

export function runtimeCounter(name: string, read: () => number): void {
  readers.set(name, read)
}

export function runtimeCounterValues(): Record<string, number> {
  return Object.fromEntries([...readers].map(([name, read]) => [name, read()]))
}
