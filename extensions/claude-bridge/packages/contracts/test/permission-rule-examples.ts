// Rules of `permissions.deny` (checked on the client) and of a hook's `if`
// (checked on the server) have the same syntax and two implementations.

export interface RuleExample {
  rule: string
  /** The command, or the path of the file. */
  value: string
  matches: boolean
  /** The answer of a hook's `if`, where it differs from a deny rule. */
  hook?: boolean
}

export const BASH_RULE_EXAMPLES: RuleExample[] = [
  { rule: 'git *', value: 'git status', matches: true },
  { rule: 'git *', value: 'git', matches: true },
  { rule: 'git *', value: 'gitk', matches: false },
  { rule: 'git:*', value: 'git push origin', matches: true },
  { rule: 'git:*', value: 'git', matches: true },
  { rule: 'git:*', value: 'gitk', matches: false },
  { rule: 'npm run:*', value: 'npm run build', matches: true },
  { rule: 'npm run:*', value: 'npm install', matches: false },
  { rule: 'rm -rf *', value: 'rm -r /tmp/a', matches: false },
  { rule: 'git status', value: 'git status', matches: true },
  { rule: 'git status', value: 'git status -s', matches: false },
  { rule: 'git * main', value: 'git push origin main', matches: true },
  { rule: 'git * main', value: 'git push origin next', matches: false },
  { rule: '* --force', value: 'git push --force', matches: true },
  { rule: 'echo a\\*b', value: "echo 'a*b'", matches: true },
  { rule: 'echo a\\*b', value: 'echo axb', matches: false },
  { rule: 'curl http://a/?b', value: 'curl http://a/?b', matches: true },
  { rule: 'curl http://a/?b', value: 'curl http://ab', matches: false },
  { rule: 'rm *', value: 'cd /tmp && rm -rf a', matches: true },
  { rule: 'rm *', value: 'ls; rm a', matches: true },
  { rule: 'rm *', value: 'ls | rm a', matches: true },
  { rule: 'rm *', value: 'ls || rm a', matches: true },
  { rule: 'rm *', value: 'ls\nrm a', matches: true },
  { rule: 'rm *', value: 'sleep 1 & rm a', matches: true },
  { rule: 'rm *', value: 'FOO=1 rm a', matches: true },
  { rule: 'rm *', value: 'if true; then rm a; fi', matches: true },
  { rule: 'rm *', value: 'ls | xargs rm -f', matches: true },
  { rule: 'rm *', value: 'echo "a; rm b"', matches: false },
  { rule: 'rm *', value: "echo 'rm b'", matches: false },
  { rule: 'rm *', value: 'echo a # rm b', matches: false },
  { rule: 'rm *', value: 'echo rm b', matches: false },
  { rule: 'rm *', value: 'echo $(rm a)', matches: true },
  { rule: 'rm *', value: '(rm a)', matches: true },
  { rule: 'cat a', value: 'cat a > b', matches: true },
  { rule: 'cat a', value: 'cat a 2>/dev/null', matches: true },
  { rule: 'cat a b', value: 'cat  a   b', matches: true },
  { rule: 'cat a', value: 'cat "a"', matches: true },
  // Substitutions, as in the table of code.claude.com/docs/en/hooks: a rule that
  // is only a command's name looks inside them.
  { rule: 'rm *', value: 'echo $(date)', matches: false },
  { rule: 'rm *', value: 'echo "$(date)"', matches: false },
  { rule: 'rm *', value: 'echo "$(rm a)"', matches: true },
  { rule: 'rm *', value: 'echo `rm a`', matches: true },
  { rule: 'rm *', value: 'echo $(echo $(rm a))', matches: true },
  { rule: 'rm *', value: 'rm $(cat list)', matches: true },
  { rule: 'rm *', value: 'echo $NAME', matches: false },
  { rule: 'rm:*', value: 'echo $(date)', matches: false },
  // A hook's `if` that says more than the name holds for a command with one.
  { rule: 'git push *', value: 'echo $(date)', matches: false, hook: true },
  { rule: 'git push *', value: 'echo $NAME', matches: false, hook: true },
  { rule: 'git push *', value: 'echo a', matches: false },
  // A deny rule also looks inside programs that run another command.
  { rule: 'rm *', value: 'sudo rm a', matches: true, hook: false },
  { rule: 'rm *', value: '/bin/rm a', matches: true, hook: false },
  { rule: 'rm *', value: 'bash -c "rm a"', matches: true, hook: false },
]

export const POWERSHELL_RULE_EXAMPLES: RuleExample[] = [
  { rule: 'git *', value: 'git status', matches: true },
  { rule: 'git:*', value: 'GIT status', matches: true },
  { rule: 'Remove-Item *', value: 'remove-item a', matches: true },
  { rule: 'Remove-Item *', value: 'Remove-ItemProperty a', matches: false },
  { rule: 'Remove-Item *', value: 'Get-Location; Remove-Item a', matches: true },
  { rule: 'Remove-Item *', value: 'Get-Location\nRemove-Item a', matches: true },
  { rule: 'Remove-Item *', value: 'Get-ChildItem | Remove-Item', matches: true },
  { rule: 'Remove-Item *', value: '& Remove-Item a', matches: true },
  { rule: 'Remove-Item *', value: 'if ($true) { Remove-Item a }', matches: true },
  { rule: 'Remove-Item *', value: "Write-Output 'a; Remove-Item b'", matches: false },
  { rule: 'Remove-Item *', value: 'Write-Output a # Remove-Item b', matches: false },
  { rule: 'Remove-Item *', value: 'Write-Output (Remove-Item a)', matches: true },
  { rule: 'Remove-Item *', value: '$x = Remove-Item a', matches: true },
  { rule: 'Write-Output a', value: 'Write-Output a > b', matches: true },
  { rule: 'Write-Output a', value: "Write-Output 'a'", matches: true },
  { rule: 'Remove-Item *', value: '[string] $x = Remove-Item a', matches: true },
  { rule: 'Remove-Item *', value: '$x = $y = Remove-Item a', matches: true },
  { rule: 'a', value: "$x = 'a'", matches: false },
  // A deny rule also covers the aliases of a cmdlet.
  { rule: 'Remove-Item *', value: 'rm a', matches: true, hook: false },
]

/** The session works in `/work`, the home directory is `/home/me`. */
export const PATH_RULE_EXAMPLES: RuleExample[] = [
  { rule: 'secret.txt', value: '/work/secret.txt', matches: true },
  { rule: 'secret.txt', value: '/work/a/b/secret.txt', matches: true },
  { rule: 'secret.txt', value: '/other/secret.txt', matches: false },
  { rule: './.env', value: '/work/.env', matches: true },
  { rule: './.env', value: '/work/a/.env', matches: false },
  { rule: '/.env', value: '/work/.env', matches: true },
  { rule: '/.env', value: '/work/a/.env', matches: false },
  { rule: 'src/**', value: '/work/src/a/b.ts', matches: true },
  { rule: 'src/**', value: '/work/srcs/b.ts', matches: false },
  { rule: 'src/**', value: '/work/src/../other/b.ts', matches: false },
  // A deny rule covers a directory name at any depth.
  { rule: 'src/**', value: '/work/a/src/b.ts', matches: true, hook: false },
  { rule: 'src/*.ts', value: '/work/src/a.ts', matches: true },
  { rule: 'src/*.ts', value: '/work/src/a/b.ts', matches: false },
  { rule: '**/restricted.txt', value: '/work/a/b/restricted.txt', matches: true },
  { rule: '*.pem', value: '/work/keys/a.pem', matches: true },
  // A hook's `if` also compares a rule with a leading `*` with the whole path;
  // a deny rule for every folder is `//**/*.pem`. Both as CLI 2.1.177 answers.
  { rule: '*.pem', value: '/other/a.pem', matches: false, hook: true },
  { rule: '~/private/*', value: '/home/me/private/key', matches: true },
  { rule: '~/private/*', value: '/work/private/key', matches: false },
  { rule: '//etc/**', value: '/etc/ssh/config', matches: true },
  { rule: '//etc/**', value: '/work/etc/config', matches: false },
  { rule: '/etc/**', value: '/etc/ssh/config', matches: false },
  { rule: 'file?.txt', value: '/work/file1.txt', matches: true },
  { rule: 'file[12].txt', value: '/work/file3.txt', matches: false },
  { rule: 'build', value: '/work/build/out.js', matches: true },
  { rule: 'build/', value: '/work/build/out.js', matches: true },
  { rule: 'a.txt', value: 'a.txt', matches: true },
]
