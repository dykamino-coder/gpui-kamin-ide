// Reviewed behavioral cases, separate from registration/source inventory credit.
import { fixtureEvidence } from './fixture-evidence.mjs'

export const coreToolCases = Object.freeze({
  EnterWorktree: ['enterWorktree', 'Git checks out the fixture commit on the named worktree branch with independent file bytes'],
  ExitWorktree: ['exitWorktree', 'Removal retires only the linked checkout and retains the branch and the original modified file'],
  Write: ['writeFile', 'Written bytes match an independent filesystem read'],
  Edit: ['editFile', 'Existing files keep unrelated text and concurrent edits to distinct spans both persist', 'editExistingFile', 'withFileAccess'],
  Read: ['readFile', 'Shared reader returns seeded text and the exact image bytes and MIME type', 'readImage'],
  ListWorkspaceSkills: ['listWorkspaceSkills', 'Local skill overrides user metadata, hides its body and honors a later opt-out'],
  Glob: ['globSearch', 'Scoped pattern finds the target and excludes another extension'],
  Grep: ['grepSearch', 'Scoped search returns the matching line and excludes nonmatches'],
  PowerShell: ['powerShellExecute', 'PowerShell runs in the active project and preserves UTF-8 in both streams and a file'],
  WebFetch: ['webFetch', 'An offline HTTP fixture exercises redirects, Markdown extraction and rejection of a localhost hop'],
  Bash: ['bashExecute', 'Foreground shell reports stdout, stderr and a real file side effect', 'runForegroundCommand'],
  BashOutput: ['readBackgroundOutput', 'Background stdout and stderr are delivered once by the cursor'],
  KillShell: ['killBackgroundShell', 'The exact background process exits after shared-handler termination'],
  NotebookEdit: ['notebookEdit', 'Replace, insert and delete preserve independently checked notebook cells'],
  TodoWrite: ['todoWrite', 'Shared writer acknowledges the exact todo list'],
  TodoList: ['todoList', 'Shared reader returns the written list and its later empty replacement'],
})

for (const pair of Object.values(coreToolCases)) Object.freeze(pair)

export function coreToolEvidence() {
  return fixtureEvidence('core-tools', Object.fromEntries(Object.entries(coreToolCases).map(([tool, [handler, assertion, ...helpers]]) =>
    [tool, { ids: ['tool:' + tool, 'handler:' + handler, ...helpers.map(name => 'handler:' + name)], assertion }])))
}
