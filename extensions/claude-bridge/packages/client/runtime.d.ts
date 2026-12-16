// The only runtime globals the library may use: present in every browser,
// Node, Deno and Bun. The library's own type check (tsconfig.json) sees these
// and nothing of Node or the DOM, so using either fails there. Consumers never
// load this file; their own runtime types apply.
declare function setTimeout(callback: () => void, ms?: number): unknown
declare function clearTimeout(handle: unknown): void
declare function setInterval(callback: () => void, ms?: number): unknown
declare function clearInterval(handle: unknown): void
declare function queueMicrotask(callback: () => void): void
declare const console: {
  error(...data: unknown[]): void
  warn(...data: unknown[]): void
  log(...data: unknown[]): void
}
declare class URL {
  constructor(url: string, base?: string)
  readonly protocol: string
}
declare class TextDecoder {
  decode(input?: ArrayBuffer | ArrayBufferView): string
}
