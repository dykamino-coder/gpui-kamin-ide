// The browser host and the KaminIDE extension run one client-server library:
// BridgeHost and the state it composes. A state module that gets a second
// owner (constructed, redefined or switched off by an embedder) is a twin that
// has to be changed in two places again. This scan names each module's one
// owner file and fails on any other.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const ROOT = fileURLToPath(new URL('../..', import.meta.url))
const SOURCES = ['extension/src', 'workspace/src', 'webview/src', 'webview/shared', 'packages/browser-client/src', 'packages']

/** What may appear only in its owner file. */
const OWNERS: Array<{ what: string; pattern: RegExp; owners: string[]; hostsOnly?: boolean; under?: string[] }> = [
  { what: 'the delivery ledger', pattern: /\bnew WorkspacePresentation\(|\bclass WorkspacePresentation\b/,
    owners: ['packages/host/main/native-submissions.ts', 'packages/host/presentation.ts'] },
  { what: 'the host ledger of every embedder', pattern: /\bnew NativeSubmissions\(|\bregisterDraftsIPC\(/,
    owners: ['packages/host/message-ledgers.ts', 'packages/host/main/ipc/drafts.ts'] },
  { what: 'the question ledger', pattern: /\bnew QuestionLedger\(|\bclass QuestionLedger\b/,
    owners: ['packages/host/presentation.ts', 'packages/client/session/question-ledger.ts'] },
  { what: 'the draft store', pattern: /\bnew WorkspaceDrafts\(|\bclass WorkspaceDrafts\b/,
    owners: ['packages/host/main/ipc/drafts.ts', 'packages/host/draft-state.ts'] },
  { what: 'refusal to draft', pattern: /\bnew WorkspaceRefusalRestores\(|\bclass WorkspaceRefusalRestores\b/,
    owners: ['packages/host/main/ipc/drafts.ts', 'packages/host/refusal-restores.ts'] },
  { what: 'the submission window', pattern: /\bnew SubmissionWindow\(|\bclass SubmissionWindow\b/,
    owners: ['packages/host/submission-journal.ts', 'packages/host/submission-window.ts'] },
  { what: 'the per-view delivery queue', pattern: /\bnew ViewOutbox\(|\bclass ViewOutbox\b/,
    owners: ['packages/host/view-transport.ts', 'packages/host/view-outbox.ts'] },
  { what: 'resync after a refused delivery', pattern: /\bnew ResyncTracker\b|\bclass ResyncTracker\b/,
    owners: ['packages/host/view-feed.ts', 'packages/host/resync-tracker.ts'] },
  { what: 'invoke replies held for a hidden view', pattern: /\bnew DeferredReplies\b|\bclass DeferredReplies\b/,
    owners: ['packages/host/page-invokes.ts', 'packages/host/deferred-replies.ts'] },
  { what: 'a catch-up chain of its own beside the view queue', pattern: /setImmediate\(resolve\)\)\.then/,
    owners: [] },
  // Page-driven channels (tab:create, session:resume) open what a page asks
  // for; everything a host remembered reopens through one opener.
  // (The page's own bridge API has methods of the same names; hosts only.)
  { what: 'a remembered chat reopened beside the session opener', pattern: /\.(resumeSession|createTab)\(/,
    // The ledger opens a new background chat for a returned message that needs its own agent and model.
    owners: ['extension/src/session-record.ts', 'packages/host/main/ipc/sessions.ts', 'packages/host/message-ledgers.ts'], hostsOnly: true },
  { what: 'a composer draft check beside the library one', pattern: /\b(function|const) draftOf\b/,
    owners: ['packages/client/composer/draft.ts'] },
  // How a submission ends and how it meets its draft again is one rule for
  // the page and both hosts; so is the ledger that applies a return once.
  { what: 'a submission ending or a draft return beside the library one',
    pattern: /\b(function|const) (endSubmission|isFinal|obsoleteSubmission|reconcileReturn|withReturned|returnInto)\b|\bclass ReturnOnce\b/,
    owners: ['packages/submission-contract/submission-lifecycle.ts'] },
  { what: 'a once-ledger of returns beside the library one', pattern: /\bnew ReturnOnce\(/,
    owners: ['packages/host/refusal-restores.ts', 'webview/src/lib/draft-owner.ts'] },
  // Both clients classify inline images through the same draft contract.
  { what: 'an attachment preview check beside the draft contract', pattern: /startsWith\(['"]data:image\//,
    owners: ['packages/client/composer/draft.ts'] },
  // A view that missed frames is caught up by one composer, whatever the host.
  { what: 'a catch-up composed beside the library one',
    pattern: /\bcatchUpSink\(|\bsend\(['"]workspace:snapshot-(start|end)['"]|\bentryFrames\(|replayJsonlToRenderer\(\{\s*to\b/,
    owners: ['packages/host/catch-up.ts', 'packages/host/page-host.ts', 'packages/host/view-outbox.ts'] },
  // A reopened chat runs on its remembered model and effort, read one way.
  { what: 'a remembered model or effort read beside the session record',
    pattern: /\bbridge(Model|Effort)\b|\?\s*\{\s*(model|effort):\s*tab\.(model|effort)\s*\}/,
    owners: ['extension/src/sessions-bridge.ts', 'extension/src/native-session-record.ts'] },
  // Disconnect resets every session's receipts in the library, on both hosts.
  { what: 'a delivery reset beside the library disconnect', pattern: /\.forgetSessions\(|forgetDeliverySessions(\?\.)?\(/,
    owners: ['packages/host/bridge-host.ts', 'packages/host/main/ipc/sessions.ts', 'packages/host/main/native-submissions.ts',
      'packages/host/presentation.ts'] },
  // Every frame to a KaminIDE view goes through that view's ordered queue.
  // (The browser host's page transport posts on its own socket.)
  { what: 'a frame posted to a view beside its ordered queue', pattern: /\.postMessage\(/,
    owners: ['packages/host/view-transport.ts'], under: ['extension/src/', 'packages/host/'] },
  { what: 'an embedder switching a host ledger off', pattern: /\bembedder(Drafts|Presentation)\b/, owners: [] },
]

function sources(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) { if (entry.name !== 'node_modules') out.push(...sources(rel)) }
    else if (/\.tsx?$/.test(entry.name) && !/\.(test|spec|test-support)\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) out.push(rel)
  }
  return out
}

it('every library state module has one owner on both hosts', () => {
  const files = SOURCES.filter(dir => fs.existsSync(path.join(ROOT, dir))).flatMap(sources)
  expect(files.length).toBeGreaterThan(100)
  const twins: string[] = []
  for (const file of files) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8')
    const host = file.startsWith('extension/src/') || file.startsWith('workspace/src/') || file.startsWith('packages/host/')
    for (const rule of OWNERS) {
      if (rule.hostsOnly && !host) continue
      if (rule.under && !rule.under.some(prefix => file.startsWith(prefix))) continue
      if (rule.pattern.test(text) && !rule.owners.includes(file)) twins.push(`${rule.what}: ${file}`)
    }
  }
  expect(twins).toEqual([])
})
