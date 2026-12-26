// Public evidence contains fixed reasons and measurements, never exception text.
export class CheckFailure extends Error {
  constructor(code) { super(code); this.code = code }
}
export function check(value, code) { if (!value) throw new CheckFailure(code) }

export function assertImageSource({ source, sourceDirty, imageSource }) {
  check(sourceDirty === false, 'RUNNER_SOURCE_DIRTY')
  check(/^[a-f0-9]{40}$/.test(source ?? '') && imageSource === source, 'IMAGE_SOURCE_MISMATCH')
}

export const scenarios = [
  'image-contract', 'credential-storage', 'upstream-health', 'workspace-start', 'browser-login',
  'workspace-context', 'chat', 'file-tools', 'bash', 'mcp', 'hook', 'workspace-shell',
  'close-mid-turn', 'reopen-permission', 'two-browser-tabs', 'browser-metrics', 'preview-hmr', 'attachments-settings', 'restart-persistence',
  'plugin-lsp', 'monitors', 'disconnect-shutdown',
]
// The integrated candidate includes executable/files/snapshots and the memory-only
// credential fix. Failures in those paths now signal regressions. Add only exact
// assertion codes for genuinely pending features, with a dependency and reason.
export const expected = {}
export function outcome(name, error, strict = false, expectedFailures = expected) {
  if (!error) return { name, status: 'PASS' }
  const reason = expectedFailures[name]?.[error.code]
  return { name, status: reason && !strict ? 'XFAIL' : 'FAIL',
    reason: reason ?? `Check ${error instanceof CheckFailure ? error.code : 'UNEXPECTED_ERROR'} failed; raw error omitted.` }
}
export function exitStatus(results) {
  if (results.some(r => r.status === 'FAIL')) return 1
  if (results.some(r => r.status === 'BLOCKED')) return 2
  return 0
}

// Only the live runner can attach these after its dedicated assertions finish.
// Ignore arbitrary scenario return values (including page handles and secrets).
const contracts = [
  { scenario: 'disconnect-shutdown', id: 'terminal-query-compatibility',
    test: 'acceptance/disconnect-shutdown.mjs + acceptance/terminal-probe.mjs',
    assertion: 'Real PTY receives exact ordered palette mutation/reset, OSC 10/11/12, device status, character geometry and cursor replies online and after resize with zero pages.' },
  { scenario: 'close-mid-turn', id: 'long-turn-and-reattach-metrics',
    test: 'acceptance/scenarios.mjs + acceptance/retention.mjs',
    assertion: 'Foreground Bash finishes with no pages. Five fresh pages recover the same ordered messages and visible reply within heap budgets. Timings, post-GC page heaps and detached host RSS are recorded.' },
  { scenario: 'restart-persistence', id: 'restart-files-settings-auth',
    test: 'acceptance/restart-persistence.mjs',
    assertion: 'Replacing the host preserves project bytes, a changed setting, the authenticated session without cookie renewal, the pinned conversation and its draft.' },
  { scenario: 'preview-hmr', id: 'agent-preview-hmr',
    test: 'acceptance/scenarios.mjs + acceptance/preview-hmr.mjs',
    assertion: 'Agent tool calls mount, update and remove a preview. A source edit produces HMR frames and new interactive content in the original document without remounting.' },
]

// Map only explicitly exercised routes. A scenario's PASS without its
// dedicated proof token cannot establish individual capabilities.
const tabChecks = ['api:createTab', 'invoke:tab:create', 'api:switchTab', 'send:tab:switch',
  'api:onTabSwitched', 'event:tab:switched', 'route:tab:switched']
const engineChecks = [...tabChecks, 'api:changeModel', 'send:change-model', 'api:onSessionRestarted', 'event:session-restarted']
const permissionProofs = ['permission-mode-replay', 'codex-plan-replay']
const capabilities = [
  { scenario: 'plugin-lsp', proof: 'lsp-document-tools-style', test: 'acceptance/plugin-checks.mjs',
    ids: ['api:listOutputStyles', 'invoke:output-styles:list'],
    assertion: 'The installed plugin exposes its output style with the expected name, description and source.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers', test: 'acceptance/shared-state.mjs',
    ids: ['api:listAgents', 'invoke:agents:list', 'api:createSkill', 'invoke:skills:create',
      'api:readSkill', 'invoke:skills:read', 'api:listSkills', 'invoke:skills:list', 'api:deleteSkill', 'invoke:skills:delete'],
    assertion: 'A project agent exposes the expected tools and model. Two pages see a new UTF-8 skill and its deletion, verified against the actual project file.' },
  { scenario: 'plugin-lsp', proof: 'lsp-document-tools-style', test: 'acceptance/live-plugins.mjs + acceptance/plugin-checks.mjs',
    ids: ['api:listLspServers', 'invoke:lsp:list', 'api:restartLspServers', 'invoke:lsp:restart',
      'tool:LspHover', 'handler:lspHover', 'tool:LspDefinition', 'handler:lspDefinition',
      'tool:LspReferences', 'handler:lspReferences', 'tool:LspDiagnostics', 'handler:lspDiagnostics'],
    assertion: 'The model returns three unseen document values through hover. The peer records open, change on the same process and open on a new process after restart. The same turn returns the correct definition, references including declaration and current diagnostic.' },
  { scenario: 'monitors', proof: 'monitor-tab-lifecycle', test: 'acceptance/live-plugins.mjs + acceptance/plugin-checks.mjs',
    ids: ['api:listMonitors', 'invoke:monitors:list', 'api:getMonitorLog', 'invoke:monitors:get-log',
      'api:onMonitorStarted', 'event:monitor:started', 'api:onMonitorError', 'event:monitor:error',
      'api:onMonitorOutput', 'event:monitor:output', 'api:onMonitorStatus', 'event:monitor:status',
      'api:onMonitorStopped', 'event:monitor:stopped', 'api:onTabCreated', 'event:tab:created',
      'api:closeTab', 'send:tab:close', 'api:onTabClosed', 'event:tab:closed'],
    assertion: 'The created tab reports an invalid monitor and runs its valid sibling. Output sequences and exit match the log. The model receives the marker. Closing removes the tab, monitor and log with one stop and close notification.' },
  { scenario: 'workspace-context', proof: 'engine-effort-roundtrip', test: 'acceptance/switches.mjs + acceptance/effort.mjs',
    ids: [...engineChecks, 'api:requestEngineModels', 'send:engine:models', 'api:onEngineModels', 'event:engine-models',
      'api:changeEffort', 'send:change-effort'],
    assertion: 'Verify tab and engine round trips with recall. For both engines, use the live catalogue to change and restore effort. Match restart events, tab settings, editable input and the original answer with no duplicate IDs.' },
  { scenario: 'restart-persistence', proof: 'restart-todos', test: 'acceptance/live-todos.mjs',
    ids: ['tool:TodoWrite', 'tool:TodoList', 'api:onMcpActivity', 'event:mcp-activity',
      'api:onJsonlEntries', 'event:jsonl-entries'],
    assertion: 'Two independent pages show the same real TodoWrite with matching client events. A fresh host restores the list and TodoList returns its marker without rewriting it.' },
  { scenario: 'workspace-context', proof: 'tab-roundtrip', test: 'acceptance/switches.mjs',
    ids: tabChecks,
    assertion: 'Two real tabs restore their ordered histories, isolated drafts and model label at normal and throttled CPU speed.' },
  { scenario: 'workspace-context', proof: 'engine-roundtrip', test: 'acceptance/switches.mjs',
    ids: engineChecks,
    assertion: 'After both tab cycles, switch engines twice in one chat. Verify host, selector, reply model and recall of the preceding random marker without tools.' },
  { scenario: 'attachments-settings', proof: 'attachments-images-and-clipboard', test: 'acceptance/attachments-settings.mjs',
    ids: ['api:openFileDialog', 'invoke:open-file-dialog', 'api:transferFolder', 'invoke:attachment:folder',
      'api:saveDroppedFile', 'invoke:save-dropped-file', 'api:getConfig', 'invoke:get-config',
      'api:setConfig', 'invoke:set-config'],
    assertion: 'Pick a file and a folder, drop a file and another folder together, remove the sources and verify four host paths, bytes and a changed setting after page replacement.' },
  { scenario: 'attachments-settings', proof: 'attachments-images-and-clipboard', test: 'acceptance/browser-transfers.mjs',
    ids: ['api:saveClipboardImage', 'invoke:save-clipboard-image', 'api:openImageDialog', 'invoke:open-image-dialog',
      'api:readUploadImage', 'invoke:attachment:image'],
    assertion: 'Paste WebP into a mixed draft. Reopen it, compare the original bytes, zoom in and fit the modal. Verify clipboard image storage and picker MIME type.' },
  { scenario: 'attachments-settings', proof: 'attachments-images-and-clipboard', test: 'acceptance/browser-transfers.mjs',
    ids: ['api:writeClipboard', 'invoke:write-clipboard', 'api:readClipboard', 'invoke:read-clipboard',
      'api:saveTextAs', 'invoke:save-text-as'],
    assertion: 'Copy and paste Unicode through the browser, cancel another read and verify the name and UTF-8 bytes of the downloaded file.' },
  { scenario: 'bash', proof: 'task-shell-view', test: 'acceptance/scenarios.mjs + acceptance/live-shells.mjs',
    ids: ['tool:Bash', 'handler:bashExecute', 'tool:PowerShell', 'handler:powerShellExecute',
      'api:commandAction', 'send:commands:action', 'api:onCommandsSnapshot', 'event:commands:snapshot',
      'api:onCommandOutput', 'event:commands:output'],
    assertion: 'Verify Bash file bytes, PowerShell task output and cancellation of a different process. Match both task UUIDs in the view, read retained output and clear both.' },
  { scenario: 'bash', proof: 'client-shell-view', test: 'acceptance/scenarios.mjs + acceptance/live-shells.mjs',
    ids: ['tool:Bash', 'handler:bashExecute', 'tool:PowerShell', 'handler:powerShellExecute',
      'tool:BashOutput', 'handler:readBackgroundOutput', 'tool:KillShell', 'handler:killBackgroundShell',
      'api:commandAction', 'send:commands:action', 'api:onCommandsSnapshot', 'event:commands:snapshot',
      'api:onCommandOutput', 'event:commands:output'],
    assertion: 'Verify a Bash file, an unseen PowerShell marker read via its client handle, and a distinct stopped process. List both handles, read the retained marker and clear both from the attached task view.' },
  { scenario: 'preview-hmr', proof: 'agent-preview-hmr', test: 'acceptance/preview-hmr.mjs',
    ids: ['tool:preview_mount', 'tool:preview_update', 'tool:preview_unmount'],
    assertion: 'Three model tool calls and their results match a mounted preview, changed props without remount and unmount.' },
  { scenario: 'file-tools', proof: 'file-roundtrip', test: 'acceptance/scenarios.mjs',
    ids: ['api:readFileAsBase64', 'invoke:fs:read-base64',
      'tool:Write', 'handler:writeFile', 'tool:Read', 'handler:readFile', 'tool:Edit', 'handler:editFile',
      'tool:Glob', 'handler:globSearch', 'tool:Grep', 'handler:grepSearch'],
    assertion: 'Matched calls read both versions, find the edited file by name and content, and agree with disk and base64.' },
  { scenario: 'mcp', proof: 'mcp-call-and-lifecycle', test: 'acceptance/scenarios.mjs + acceptance/live-mcp.mjs',
    ids: ['api:addMcpServer', 'invoke:mcp:add-server', 'api:getMcpServers', 'invoke:mcp:get-servers',
      'api:testMcpServer', 'invoke:mcp:test-server', 'api:getMcpResources', 'invoke:mcp:get-resources',
      'api:getMcpPrompts', 'invoke:mcp:get-prompts', 'api:readMcpResource', 'invoke:mcp:read-resource',
      'api:getMcpPrompt', 'invoke:mcp:get-prompt', 'api:getMcpTestLog', 'invoke:mcp:get-test-log',
      'api:onMcpTestLog', 'event:mcp:test-log', 'api:clearMcpTestLog', 'invoke:mcp:clear-test-log',
      'api:onMcpTestLogCleared', 'event:mcp:test-log-cleared', 'api:updateMcpServer', 'invoke:mcp:update-server',
      'api:toggleMcpServer', 'invoke:mcp:toggle-server', 'api:removeMcpServer', 'invoke:mcp:remove-server',
      'api:onMcpServersChanged', 'event:mcp-servers-changed'],
    assertion: 'The stdio server records a real model call. Verify resource and prompt content, test logs and clear events, rename, disabled reads, reconnect and removal by ID.' },
  { scenario: 'hook', proof: 'hook-local-lifecycle', test: 'acceptance/live-hook.mjs',
    ids: ['api:hooksSave', 'invoke:hooks:save', 'api:hooksList', 'invoke:hooks:list',
      'api:hooksGetLog', 'invoke:hooks:get-log', 'api:hooksListAll', 'invoke:hooks:list-all',
      'api:hooksActive', 'invoke:hooks:active', 'api:hooksTest', 'invoke:hooks:test',
      'api:hooksDelete', 'invoke:hooks:delete'],
    assertion: 'Check literal local argv, saved and merged settings, real Bash marker, active hook and audit IDs in the same session, then deletion.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers', test: 'acceptance/peer-services.mjs',
    ids: ['api:getConnectionState', 'invoke:get-connection-state', 'api:getTabModel', 'invoke:get-tab-model',
      'api:getCwd', 'invoke:get-cwd', 'api:isVscodeAvailable', 'invoke:vscode:is-available', 'api:getVersion', 'invoke:get-version'],
    assertion: 'Both pages identify the connected session, agree on model and version, report /workspace and no desktop editor, and return no model for a missing tab.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers', test: 'acceptance/peer-services.mjs',
    ids: ['api:openToolUsage', 'send:toolusage:open', 'api:onToolUsageOpen', 'event:toolusage-open',
      'api:getToolUsageEntries', 'invoke:toolusage:entries'],
    assertion: 'Both pages receive Bash selection once and retrieve paired Bash calls and results. An unknown chat returns no history.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers', test: 'acceptance/peer-services.mjs',
    ids: ['api:getNotifications', 'invoke:notifications:get', 'api:setNotifications', 'send:notifications:set'],
    assertion: 'One page toggles background notices. The other reads the change and restores the original setting for the first.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers-and-agents', test: 'acceptance/live-agents.mjs',
    ids: ['api:selectSubagent', 'send:jsonl:subagent-select', 'api:onJsonlSubagentEntries', 'event:jsonl-subagent-entries'],
    assertion: 'Claude and Antigravity delegate separate file reads. Each child reader shows its own UUID after four tab changes and keeps the completed filter.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers', test: 'acceptance/scenarios.mjs',
    ids: ['api:restoreTabsState', 'invoke:tabs:restore-state', 'api:getActiveTab', 'invoke:tab:get-active',
      'api:listTabSnapshot', 'invoke:tab:list-snapshot'],
    assertion: 'Restored tab state follows pin and unpin, with the same active ID present once in a revisioned snapshot.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers', test: 'acceptance/shared-state.mjs',
    ids: ['api:invoke', 'invoke:*', 'invoke:workspace:draft:get', 'invoke:workspace:draft:update', 'event:workspace:draft:state'],
    assertion: 'Both composers and host reads show the winning draft and its restoration. Stale edits are rejected at the winning revision and the peer receives exactly the two committed revisions.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers', test: 'acceptance/shared-state.mjs',
    ids: ['invoke:workspace:shell:get', 'invoke:workspace:shell:update', 'route:workspace:shell:update', 'event:workspace:shell:state'],
    assertion: 'Independent resizes commit consecutive revisions on the peer. Both pages read both widths unchanged after the invalid resize is rejected.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers', test: 'acceptance/file-services.mjs',
    ids: ['api:pathExists', 'invoke:fs:path-exists', 'invoke:file-tree:create-dir', 'api:fileTreeListDir', 'invoke:file-tree:list-dir',
      'api:fileTreeRename', 'invoke:file-tree:rename', 'api:fileViewerRead', 'invoke:file-viewer:read',
      'api:fileViewerWrite', 'invoke:file-viewer:write', 'api:fileViewerReadBinary', 'invoke:file-viewer:read-binary'],
    assertion: 'Check directory creation twice, UTF-8 and binary bytes, both paths after rename and directory metadata. A stale write from another page fails without changing external bytes.' },
  { scenario: 'workspace-shell', proof: 'workspace-peers', test: 'acceptance/file-services.mjs',
    ids: ['api:fileTreeWatch', 'send:file-tree:watch', 'api:onFileTreeChange', 'event:file-tree:change',
      'api:fileViewerWatch', 'send:file-viewer:watch', 'api:onFileViewerExternalChange', 'event:file-viewer:external-change',
      'forward:workspace/src/file-watches.ts#channel', 'api:fileTreeUnwatch', 'send:file-tree:unwatch',
      'api:fileViewerUnwatch', 'send:file-viewer:unwatch'],
    assertion: 'Two pages receive the external file and directory changes. After one unsubscribes only the remaining view reports subsequent changes.' },
  ...permissionProofs.map(proof => ({ scenario: 'reopen-permission', proof, test: 'acceptance/permission.mjs',
    ids: ['api:onPermissionRequest', 'event:permission-request', 'api:onPermissionResolved', 'event:permission-resolved',
      'api:respondPermission', 'send:permission-response', 'api:listTabs', 'invoke:tab:list',
      'api:changePermissionMode', 'send:change-permission-mode',
      ...(proof === 'codex-plan-replay' ? ['api:changeCodexCollaboration', 'send:codex:change-collaboration'] : [])],
    assertion: 'A stale session cannot switch modes. Plan and manual approvals agree with the engine after settling. Bash remains blocked through two page closures and Allow resolves the original request once.' })),
  { scenario: 'two-browser-tabs', proof: 'two-page-submission-retry', test: 'acceptance/delivery.mjs',
    ids: ['api:submitText', 'send:pty-submit-text', 'route:pty-submit-text', 'api:onSubmission',
      'event:session:submission', 'route:session:submission', 'api:submissionDraft', 'invoke:submission:draft'],
    assertion: 'Two pages submit the same identity, observe the queued text, retrieve its draft, receive settlement and agree on one ordered turn.' },
  { scenario: 'disconnect-shutdown', proof: 'terminal-query-compatibility', test: 'acceptance/disconnect-shutdown.mjs',
    ids: ['api:shellsList', 'invoke:shells:list', 'api:onPtyData', 'event:pty:data', 'route:pty:data',
      'api:disconnectTab', 'send:tab:disconnect', 'route:tab:disconnect', 'api:ptyKill', 'send:pty:kill', 'route:pty:kill',
      'api:ptySpawn', 'invoke:pty:spawn', 'route:pty:spawn', 'api:ptyWrite', 'send:pty:write', 'route:pty:write',
      'api:ptyResize', 'send:pty:resize', 'api:onPtyExit', 'event:pty:exit'],
    assertion: 'Discover sh and receive formatted output. The resized offline shell reattaches with its ID and exits once on disconnect. Killing its replacement sends one forced exit before a third spawn.' },
]

function verifiedCapabilities(results) {
  return capabilities.flatMap(({ scenario, proof, test, ids, assertion }) =>
    results.some(r => r.name === scenario && r.status === 'PASS' && (r.proof === proof ||
      (r.proof === 'workspace-peers-and-agents' && proof === 'workspace-peers')))
      ? ids.map(id => ({ id: 'capability:' + id, status: 'PASS', test, assertion })) : [])
}

export function recordContract(result, proof) {
  if (result.status === 'PASS' && capabilities.some(c => c.scenario === result.name && c.proof === proof))
    result.proof = proof
  if (result.status === 'PASS' && result.name === 'close-mid-turn' && proof === 'detached-queue-and-reattach') {
    result.proof = proof
    result.contract = 'long-turn-and-reattach-metrics'
    return
  }
  const contract = proof === 'restart-todos' ? 'restart-files-settings-auth' : proof
  if (result.status === 'PASS' && contracts.some(c => c.scenario === result.name && c.id === contract))
    result.contract = contract
}

function verifiedContracts(results) {
  const proofs = contracts.filter(c => results.some(r => r.name === c.scenario && r.status === 'PASS' && r.contract === c.id))
    .map(({ id, test, assertion }) => ({ id: 'contract:' + id, status: 'PASS', test, assertion }))
  if (proofs.some(p => p.id === 'contract:long-turn-and-reattach-metrics') &&
      results.some(r => r.name === 'reopen-permission' && r.status === 'PASS' && permissionProofs.includes(r.proof))) {
    proofs.push({ id: 'contract:zero-page-tools-and-prompts', status: 'PASS',
      test: 'acceptance/scenarios.mjs + acceptance/permission.mjs',
      assertion: 'Bash finishes while detached. A separate blocked command survives two page closures with the same request ID and input, then appends its unique marker once after approval.' })
  }
  if (results.some(r => r.name === 'close-mid-turn' && r.status === 'PASS' && r.proof === 'detached-queue-and-reattach') &&
      results.some(r => r.name === 'two-browser-tabs' && r.status === 'PASS' && r.proof === 'two-page-submission-retry')) {
    proofs.push({ id: 'contract:host-message-queue', status: 'PASS',
      test: 'acceptance/delivery.mjs + acceptance/retention.mjs',
      assertion: 'A queued follow-up settles in the host journal with zero pages. Five reopens show both turns once, stable IDs and no pending queue. Two pages retrying one ID receive one answer.' })
  }
  return proofs
}

// Partial execution evidence only. Never infer per-capability behavior or the
// remaining completion contracts from a broad passing live scenario.
export function completionReceipt(report) {
  return {
    schemaVersion: 1, source: report.source, sourceDirty: report.sourceDirty,
    imageSource: report.imageSource, imageId: report.imageId, platform: 'linux',
    browserVersion: report.metrics.browser, exitCode: report.exitCode, cleanup: report.cleanup,
    checks: report.results.filter(result => scenarios.includes(result.name)).map(result => ({
      id: `live:${result.name}`, status: result.status,
      test: 'acceptance/run.mjs + acceptance/scenarios.mjs',
      assertion: `Executed composed scenario: ${result.name}`,
    })).concat(verifiedContracts(report.results), verifiedCapabilities(report.results)),
  }
}
export function markdown(report) {
  return [
    '# Bridge workspace live acceptance', '',
    `Run: ${report.started}; runner source: ${report.source}${report.sourceDirty ? ' (dirty)' : ''}; image: ${report.imageId ?? 'unavailable'}; image source: ${report.imageSource ?? 'unspecified'}.`, '',
    'Headless Chromium; isolated client HOME/project; no server volume access. A private layout screenshot is retained outside the checkout; raw logs, transcripts, credentials and traces are not retained.', '',
    '| Scenario | Result | Reason |', '| --- | --- | --- |',
    ...report.results.map(r => `| ${r.name} | ${r.status} | ${r.reason ?? ''} |`),
    '| IDE editor open/reveal/openInVscode | NOT-APPLICABLE | KaminIDE host feature, not Bridge |', '',
    `Measurements: ${JSON.stringify(report.metrics)}.`, '',
    'XFAIL means the named assertion ran and hit a known missing feature. BLOCKED means it did not run. A PASS here requires an executed assertion. Exit 1: failure; exit 2: blocked; exit 0: no failures/blocked (XFAIL remains incomplete acceptance).', '',
  ].join('\n')
}
