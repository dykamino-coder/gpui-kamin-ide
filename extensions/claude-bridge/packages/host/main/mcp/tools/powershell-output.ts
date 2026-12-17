// Set both the native console and PowerShell pipelines to UTF-8 without a BOM.
// PowerShell 7 may inherit a colour terminal, while 5.1 has no PSStyle.
export const POWERSHELL_ENCODING =
  '[Console]::OutputEncoding = $OutputEncoding = [Text.UTF8Encoding]::new($false); ' +
  "if ($null -ne $PSStyle) { $PSStyle.OutputRendering = 'PlainText' }; "

/**
 * Creates `$__kaminOut`, one buffered writer for stdout and stderr, unless it
 * exists already: a pre-started shell (warm-shell.ts) runs this while it
 * waits, so a command does not pay for it.
 *
 * Errors share the writer, so stdout and stderr keep their order in one
 * stream, as in the native shell tools. Every way out of the process,
 * including [Environment]::Exit() and the host's report of an uncaught error,
 * raises ProcessExit; its handler is a compiled delegate, so it runs without
 * a PowerShell runspace, and flushes what is still buffered.
 */
export const POWERSHELL_OUTPUT_SETUP =
  'if ($null -eq $__kaminOut) { ' +
  POWERSHELL_ENCODING +
  '$__kaminOut = [System.IO.TextWriter]::Synchronized([System.IO.StreamWriter]::new([Console]::OpenStandardOutput(), [Console]::OutputEncoding, 65536)); ' +
  '[Console]::SetOut($__kaminOut); [Console]::SetError($__kaminOut); ' +
  '$__kaminX = [System.Linq.Expressions.Expression]; ' +
  "[AppDomain]::CurrentDomain.add_ProcessExit($__kaminX::Lambda([EventHandler], $__kaminX::Call($__kaminX::Constant($__kaminOut), [System.IO.TextWriter].GetMethod('Flush', [Type[]]@())), " +
  '[System.Linq.Expressions.ParameterExpression[]]@($__kaminX::Parameter([object]), $__kaminX::Parameter([EventArgs]))).Compile()); ' +
  'Remove-Variable __kaminX; ' +
  '$__kaminFlushed = [System.Diagnostics.Stopwatch]::StartNew(); $__kaminIdle = [System.Diagnostics.Stopwatch]::StartNew(); ' +
  // Exit interrupts a normal pipeline before Out-String emits pending table rows.
  // Finalize the formatter independently even on exit or an uncaught exception.
  '$__kaminFormat = { ' +
  'Microsoft.PowerShell.Utility\\Out-String -Stream | Microsoft.PowerShell.Core\\ForEach-Object { $__kaminOut.WriteLine($_); ' +
  'if ($__kaminIdle.ElapsedMilliseconds -ge 2 -or $__kaminFlushed.ElapsedMilliseconds -ge 50) { $__kaminOut.Flush(); $__kaminFlushed.Restart() }; ' +
  '$__kaminIdle.Restart() } }.GetSteppablePipeline(); $__kaminFormat.Begin($true); ' +
  '}; '

/**
 * PowerShell writes every output line to a redirected stdout with its own
 * flush: `1..100000` took 70 s or more where formatting it takes about 2 s.
 * The runner gives stdout one buffered writer (host output such as Write-Host
 * goes through it too, so the order is kept) and pipes the command's output
 * through a single `Out-String -Stream`, so tables keep one header. It flushes
 * at the first line after a pause, every 50 ms while output streams, at the
 * end, and when PowerShell exits, so live output stays live. The command runs
 * through Invoke-Expression in the global scope as before, so `exit`,
 * `$LASTEXITCODE` and the final-status exit code are unchanged.
 */
// Only the fixed loader goes on argv. The user's command stays in its private file.
export function bufferedOutputRunner(loader: string, setup = POWERSHELL_OUTPUT_SETUP): string {
  return (
    setup +
    `try { ${loader} | ` +
    'Microsoft.PowerShell.Core\\ForEach-Object { $__kaminFormat.Process($_) } } ' +
    'finally { try { $__kaminFormat.End() } finally { $__kaminOut.Flush() } }'
  )
}
