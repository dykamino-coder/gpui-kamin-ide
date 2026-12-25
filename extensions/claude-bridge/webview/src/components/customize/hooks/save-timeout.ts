/** The webview↔host invoke transport answers by frame id and has no deadline
 *  of its own, so a dropped reply leaves the promise pending forever. Observed
 *  on the Windows approval gate: the host logged `{ok:true}` for
 *  `hooks:set-plugin-approval` while the review stayed on `Saving…` — and it
 *  is a full-screen overlay, so the wedge also locks the chat behind it. Bound
 *  the wait, surface it, and let the user retry (the write is idempotent). */
const SAVE_TIMEOUT_MS = 15_000

export function withSaveTimeout<T>(pending: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Bridge did not answer in 15s. Approvals may not be saved — try again.')),
      SAVE_TIMEOUT_MS,
    )
    void pending.then(resolve, reject).finally(() => { clearTimeout(timer) })
  })
}
