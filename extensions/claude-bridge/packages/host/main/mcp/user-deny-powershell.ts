// PowerShell names and assignments for Claude Code `permissions.deny` rules.

const POWERSHELL_ALIASES: Readonly<Record<string, string>> = {
  gci: 'Get-ChildItem',
  ls: 'Get-ChildItem',
  dir: 'Get-ChildItem',
  rm: 'Remove-Item',
  del: 'Remove-Item',
  erase: 'Remove-Item',
  ri: 'Remove-Item',
  rd: 'Remove-Item',
  rmdir: 'Remove-Item',
  cat: 'Get-Content',
  gc: 'Get-Content',
  type: 'Get-Content',
  cp: 'Copy-Item',
  copy: 'Copy-Item',
  cpi: 'Copy-Item',
  mv: 'Move-Item',
  move: 'Move-Item',
  mi: 'Move-Item',
  ren: 'Rename-Item',
  rni: 'Rename-Item',
  ni: 'New-Item',
  mkdir: 'New-Item',
  md: 'New-Item',
  sc: 'Set-Content',
  ac: 'Add-Content',
  clc: 'Clear-Content',
  tee: 'Tee-Object',
  gi: 'Get-Item',
  si: 'Set-Item',
  ii: 'Invoke-Item',
  gp: 'Get-ItemProperty',
  sp: 'Set-ItemProperty',
  iwr: 'Invoke-WebRequest',
  curl: 'Invoke-WebRequest',
  wget: 'Invoke-WebRequest',
  irm: 'Invoke-RestMethod',
  iex: 'Invoke-Expression',
  icm: 'Invoke-Command',
  saps: 'Start-Process',
  start: 'Start-Process',
  kill: 'Stop-Process',
  spps: 'Stop-Process',
  ps: 'Get-Process',
  gps: 'Get-Process',
  cd: 'Set-Location',
  chdir: 'Set-Location',
  sl: 'Set-Location',
  pwd: 'Get-Location',
  gl: 'Get-Location',
  echo: 'Write-Output',
  write: 'Write-Output',
  sls: 'Select-String',
  '%': 'ForEach-Object',
  foreach: 'ForEach-Object',
  '?': 'Where-Object',
  where: 'Where-Object',
}

/** PowerShell alias -> cmdlet (Claude Code canonicalizes common aliases before matching). */
export function canonicalPowerShellCommand(word: string): string {
  return POWERSHELL_ALIASES[word.toLowerCase()] ?? word
}

const ASSIGNMENT =
  /^\s*(?:\[[^\]]*\]\s*)*\$(?:\{[^}]*\}|[\w:]+)(?:\.\w+|\[[^\]]*\])*\s*(?:\?\?|[-+*/%])?=(?!=)\s*/

/** The command whose output is assigned: `$x = Remove-Item a` runs `Remove-Item a`.
 *  A value (`$x = 'a'`) runs nothing, so the segment is returned as written. */
export function assignedCommand(segment: string): string {
  let rest = segment
  for (let match = ASSIGNMENT.exec(rest); match; match = ASSIGNMENT.exec(rest)) rest = rest.slice(match[0].length)
  return /^['"$@([{\d+-]/.test(rest) ? segment : rest
}
