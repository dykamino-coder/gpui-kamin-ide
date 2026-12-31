// Human-facing companion to the host tool contract. These effects describe
// what a call can do, independently of a session's permission prompts.
import { CLIENT_TOOLS, type ClientToolName } from './client-tools.js'
import { capabilitiesOf } from './engine-capabilities.js'

export const TOOL_GROUPS = {
  files: 'Files and folders',
  terminal: 'Terminal and Git',
  code: 'Code navigation',
  tasks: 'Planning and tasks',
  chat: 'Chat and notifications',
  web: 'Web and previews',
  extensions: 'Skills, tools and extensions',
}

function entry(group: keyof typeof TOOL_GROUPS, effect: string, purpose: string) {
  return { group, effect, purpose }
}

export const TOOL_GUIDE = {
  Read: entry('files', 'Read only', 'Opens a file or a range of lines to see what it contains.'),
  Glob: entry('files', 'Read only', 'Finds files by name or path, such as all images in a folder.'),
  Grep: entry('files', 'Read only', 'Searches inside files for matching words or patterns.'),
  Write: entry('files', 'Writes files', 'Creates a file or replaces its entire contents.'),
  Edit: entry('files', 'Writes files', 'Replaces a specific piece of text in a file.'),
  NotebookEdit: entry('files', 'Writes files', 'Adds, changes or deletes cells in a Jupyter notebook.'),

  Bash: entry('terminal', 'Runs commands', 'Runs a Bash command that can change files or use the network.'),
  PowerShell: entry('terminal', 'Runs commands', 'Runs a PowerShell command that can change files or use the network.'),
  BashOutput: entry('terminal', 'Read only', 'Checks the output and status of a background command.'),
  KillShell: entry('terminal', 'Stops a process', 'Stops a background command before it finishes.'),
  EnterWorktree: entry('terminal', 'Writes files · Git', 'Creates a separate working folder and branch for changes.'),
  ExitWorktree: entry('terminal', 'Removes files · Git', 'Removes that working folder while keeping its Git branch.'),

  LspDiagnostics: entry('code', 'Read only', 'Lists errors and warnings the language server finds in a file.'),
  LspHover: entry('code', 'Read only', 'Shows the type or documentation for a name in the code.'),
  LspDefinition: entry('code', 'Read only', 'Finds where a function, variable or type is defined.'),
  LspReferences: entry('code', 'Read only', 'Finds the places that use a particular name in the code.'),

  TodoList: entry('tasks', 'Read only', 'Shows the tasks in this chat and their progress.'),
  TodoWrite: entry('tasks', 'Changes tasks', 'Replaces the task list and updates which steps are complete.'),
  EnterPlanMode: entry('tasks', 'Asks you', 'Asks to switch to read-only planning before making changes.'),
  ExitPlanMode: entry('tasks', 'Asks you', 'Shows the plan for your approval before work begins.'),

  AskUserQuestion: entry('chat', 'Asks you', 'Pauses the task to ask you a question in chat.'),
  PushNotification: entry('chat', 'Sends a notification', 'Sends you a message in the app or on your desktop.'),
  ShowWidget: entry('chat', 'Displays content', 'Shows a chart, diagram or comparison inside a reply.'),

  WebFetch: entry('web', 'Uses the network', 'Requests a web page and reads the response.'),
  preview_mount: entry('web', 'Runs code', 'Loads a trusted app from the workspace beside your chat.'),
  preview_update: entry('web', 'Changes the preview', 'Sends new settings or data to the open preview.'),
  preview_unmount: entry('web', 'Closes the preview', 'Removes an app from the preview panel.'),

  ListWorkspaceSkills: entry('extensions', 'Read only', 'Lists skills the agent can use in this workspace.'),
  BridgeExtensions: entry('extensions', 'May start connectors', 'Lists or checks extensions and searches your marketplaces.'),
  ManageBridgeExtension: entry('extensions', 'Asks you · Changes extensions', 'Asks before installing, removing or changing an extension.'),
  ToolSearch: entry('extensions', 'Read only', 'Finds tools through the engine’s own search when it supports one.'),
} satisfies Record<ClientToolName, ReturnType<typeof entry>>

/** Engine support, before the host declaration and session policy restrict it. */
export function offeredByBridge(tool: ClientToolName, engine: string): boolean {
  const facts = capabilitiesOf(engine)
  if (!facts) return false
  const route = CLIENT_TOOLS[tool].route
  switch (route) {
    case 'bridge':
    case 'replacement': return true
    case 'native-search': return false
    case 'plan':
    case 'skills': return facts.gatewayExtras.includes(route)
  }
}
