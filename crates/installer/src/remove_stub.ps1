# The process starts before the image is unmapped. Never remove a replacement.
$ErrorActionPreference = 'Stop'
$path = $env:KAMIN_REMOVE_STUB
$root = [IO.Path]::GetDirectoryName($path)
function Trace-Removal([string]$Stage) {
    try { [IO.File]::AppendAllText($env:KAMIN_REMOVE_LOG, 'stub cleanup: ' + $Stage + [Environment]::NewLine) } catch {}
}
Trace-Removal 'started'
$until = [DateTime]::UtcNow.AddSeconds(45)
do {
    Start-Sleep -Milliseconds 500
    try {
        if ($env:KAMIN_CHECK_INVENTORY -eq 'true' -and [IO.File]::Exists([IO.Path]::Combine($root, '.kamin-installed.json'))) {
            Trace-Removal 'inventory present'
            exit 1
        }
        if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) {
            Trace-Removal 'link'
            exit 1
        }
        $file = [IO.File]::Open($path, 'Open', 'Read', 'Read, Delete')
        try {
            $sha = [Security.Cryptography.SHA256]::Create()
            try { $hash = [BitConverter]::ToString($sha.ComputeHash($file)).Replace('-', '') }
            finally { $sha.Dispose() }
            if ($hash -ne $env:KAMIN_STUB_SHA) {
                Trace-Removal 'digest changed'
                exit 1
            }
            [IO.File]::Delete($path)
        } finally { $file.Dispose() }
        Trace-Removal 'deleted'
        if ($env:KAMIN_REMOVE_ROOT -eq 'true') {
            try { [IO.Directory]::Delete($root, $false) }
            catch { Trace-Removal 'directory retained' }
        }
        exit 0
    } catch {
        Trace-Removal ($_.Exception.GetBaseException().GetType().Name + ' at ' + $_.InvocationInfo.ScriptLineNumber)
    }
} while ([DateTime]::UtcNow -lt $until)
Trace-Removal 'timeout'
exit 1
