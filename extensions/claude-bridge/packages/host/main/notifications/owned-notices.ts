// Owned notices: a notice about a chat belongs to that chat and lives no
// longer than its owner. The owner is a path — `tab/<id>` for everything a tab
// shows, with the condition below it (`tab/<id>/resume`,
// `tab/<id>/question/<request>`). Closing a path closes its notices and every
// nested one, so closing the tab takes all of them, and the end of one
// condition takes only its own. The notice stays on screen while the user is
// on another tab: only the owner ends it. Needs `kaminide.window` 2.2.0; on an
// older host there is no owned host and closing is a no-op.

export type NoticeSeverity = "info" | "warning" | "error"

export interface OwnedNoticeHost {
  show(message: string, options: { severity?: NoticeSeverity; owner: string; durationMs?: number }, ...items: string[]): Promise<string | undefined>
  close(owner: string): void
}

let ownedHost: OwnedNoticeHost | null = null

export function configureOwnedNotices(host: OwnedNoticeHost | null): void {
  ownedHost = host
}

export function getOwnedNoticeHost(): OwnedNoticeHost | null {
  return ownedHost
}

const segment = (value: string): string => encodeURIComponent(value) || "_"

/** The owner of everything chat tab `tabId` shows. */
export function tabNoticeOwner(tabId: string): string {
  return `tab/${segment(tabId)}`
}

/** `kind` nested under the tab's owner: ends with its condition or the tab. */
export function tabConditionOwner(tabId: string, ...kind: string[]): string {
  return [tabNoticeOwner(tabId), ...kind.map(segment)].join("/")
}

/** The owner is gone (tab closed, condition over): its notices go with it. */
export function closeOwnedNotices(owner: string): void {
  ownedHost?.close(owner)
}
