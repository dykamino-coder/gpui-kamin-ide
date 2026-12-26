// Why a PowerShell command ended with exit code 1.
//
// `-Command` reports 1 whenever the last statement's status ($?) is false.
// The command runs through Invoke-Expression, which itself succeeds, so the
// script file ends with a trailer that reports that status. When the last
// statement's error is already in the output, exit code 1 explains itself.
// It does not when that statement suppressed its error (`-ErrorAction Ignore`
// writes nothing and keeps no record) or was a native program whose own code
// PowerShell replaces with 1: the agent then saw "Exit code 1" and nothing
// naming the failure. The trailer names the statement and what it reported;
// the exit code stays 1, as PowerShell itself reports it.
import { powerShellSingleQuote } from './command-runtime'

const LANGUAGE = 'System.Management.Automation.Language'

/** The trailer appended to a command of `scriptLength` characters stored at `scriptPath`. */
export function powerShellStatusTrailer(scriptPath: string, scriptLength: number): string {
  return [
    '',
    'if (-not $?) {',
    '$__kaminCode = $LASTEXITCODE',
    'try {',
    `$__kaminLast = [${LANGUAGE}.Parser]::ParseFile(${powerShellSingleQuote(scriptPath)}, [ref]$null, [ref]$null).EndBlock.Statements |`,
    `  Microsoft.PowerShell.Core\\Where-Object { $_.Extent.StartOffset -lt ${scriptLength} } | Microsoft.PowerShell.Utility\\Select-Object -Last 1`,
    `$__kaminCmd = $__kaminLast.FindAll({ param($n) $n -is [${LANGUAGE}.CommandAst] }, $true) | Microsoft.PowerShell.Utility\\Select-Object -Last 1`,
    '$__kaminName = if ($__kaminCmd) { $__kaminCmd.GetCommandName() }',
    "$__kaminText = @($__kaminLast.Extent.Text -split '\\r?\\n')[0]",
    "if ($__kaminText.Length -gt 160) { $__kaminText = $__kaminText.Substring(0, 157) + '...' }",
    '$__kaminWhy = $null',
    'if ($__kaminName -and $__kaminCode -and (Microsoft.PowerShell.Core\\Get-Command -Name $__kaminName -CommandType Application -ErrorAction Ignore)) {',
    "  $__kaminWhy = 'exited with code ' + $__kaminCode",
    "} elseif ($__kaminLast.Extent.Text -match '-(ErrorAction|EA)\\s*:?\\s*(Ignore|SilentlyContinue)\\b|2>\\s*\\$null' -or \"$ErrorActionPreference\" -in 'Ignore', 'SilentlyContinue') {",
    '  $__kaminErr = if ($Error.Count -and $__kaminName -and $Error[0].InvocationInfo.MyCommand.Name -eq $__kaminName) { $Error[0] }',
    "  $__kaminWhy = if ($__kaminErr) { 'failed with ' + $__kaminName + ': ' + $__kaminErr.Exception.Message + ' (its error output was suppressed)' }",
    "    else { 'failed; its error was suppressed, so PowerShell kept no error record' }",
    '}',
    "if ($__kaminWhy) { [Console]::Error.WriteLine('[Exit code 1: the last statement ' + [char]96 + $__kaminText + [char]96 + ' ' + $__kaminWhy + '.]') }",
    '} catch {}',
    'exit 1',
    '}',
    '',
  ].join('\n')
}