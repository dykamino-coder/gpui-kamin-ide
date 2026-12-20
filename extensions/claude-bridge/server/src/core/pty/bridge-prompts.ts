// Bridge's own instructions for the prompt commands it offers to an engine
// without them (shared/bridge-prompt-commands.ts). Written for Bridge; they
// copy no other product's prompt. `$ARGUMENTS` is what the user typed after
// the command, substituted like a user command's arguments.

const PROMPTS: Readonly<Record<string, string>> = {
  init: [
    'Study this repository and write an AGENTS.md at its root that helps a coding agent work in it.',
    'If an AGENTS.md or CLAUDE.md already exists, improve it instead of starting over, and keep what is still true.',
    'Read the build files, the README, the CI configuration and the main source folders first; do not guess.',
    'Cover, briefly and concretely: how to build, test, lint and run (exact commands, including how to run one test);',
    'the architecture that is not obvious from a single file (main modules, how data flows, where the boundaries are);',
    'project conventions a newcomer would get wrong. Leave out generic advice and lists of every file.',
    'Additional instructions from the user: $ARGUMENTS',
  ].join('\n'),
  review: [
    'Review a pull request. If no pull request is named below, list the open ones with `gh pr list` and ask which one.',
    'Otherwise read it with `gh pr view` and `gh pr diff`, then report: what it changes, whether it is correct,',
    'bugs and risks with file and line, missing tests, and concrete suggestions. Lead with the most serious findings.',
    'Pull request and instructions: $ARGUMENTS',
  ].join('\n'),
  'security-review': [
    'Do a security review of the changes on the current branch that are not yet in its base branch',
    '(`git diff` against the merge base, plus uncommitted changes).',
    'Look for vulnerabilities these changes introduce: injection, missing authorization or authentication checks,',
    'unsafe deserialization, path traversal, secrets in code, unsafe use of cryptography, SSRF, and data exposure.',
    'Report only findings you can tie to a changed line, each with severity, file and line, how it can be exploited',
    'and how to fix it. Say so plainly when you find nothing; do not report style issues or theoretical risks.',
    'Additional instructions: $ARGUMENTS',
  ].join('\n'),
  'pr-comments': [
    'Show the review comments of a GitHub pull request. Use the pull request named below, or the one of the current',
    'branch (`gh pr view --json number`). Fetch both review comments on the diff and conversation comments with `gh api`.',
    'For each comment give the author, the file and line when there is one, the diff context and the text, grouped by',
    'thread. Do not change any code. Pull request: $ARGUMENTS',
  ].join('\n'),
  commit: [
    'Create a git commit of the current changes. Read `git status`, `git diff` and the recent `git log` style first.',
    'Stage only the files that belong to this change (never secrets or build output), write a message that says why,',
    'in the style of the repository, and commit. Do not push. Additional instructions: $ARGUMENTS',
  ].join('\n'),
  'commit-push-pr': [
    'Commit the current changes, push them and open a pull request. If the current branch is the default branch,',
    'create a new branch first. Commit as for a normal commit (only the files of this change, a message that says why),',
    'push with upstream tracking, then open the pull request with `gh pr create` with a title and a description of',
    'what changed and how it was tested. Report the pull request link. Additional instructions: $ARGUMENTS',
  ].join('\n'),
}

/** Bridge's instructions for a prompt command, or undefined for another name. */
export function bridgePromptText(name: string): string | undefined {
  return Object.hasOwn(PROMPTS, name) ? PROMPTS[name] : undefined
}

/** Every prompt text Bridge has (tests: each declared command has one). */
export function bridgePromptNames(): string[] {
  return Object.keys(PROMPTS)
}
