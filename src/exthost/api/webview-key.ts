// The same tuple is used on the Rust boundary and in every snapshot store.
const OWNER_FIELDS = 4
const PROJECT_INDEX = 3
export class ViewOwnerKey {
  constructor(readonly extensionId: string, readonly providerPath: string, readonly viewId: string, readonly projectRoot: string | null) {}
  storage(): string { return JSON.stringify([this.extensionId, this.providerPath, this.viewId, this.projectRoot]) }
  static parse(value: string): ViewOwnerKey | undefined {
    try {
      const v: unknown = JSON.parse(value)
      if (Array.isArray(v) && v.length === OWNER_FIELDS && v.slice(0, PROJECT_INDEX).every(x => typeof x === "string") && (v[PROJECT_INDEX] === null || typeof v[PROJECT_INDEX] === "string")) return new ViewOwnerKey(v[0] as string, v[1] as string, v[2] as string, v[PROJECT_INDEX] as string | null)
    } catch { /* A short routing id is not an owner key. */ }
    return undefined
  }
}
