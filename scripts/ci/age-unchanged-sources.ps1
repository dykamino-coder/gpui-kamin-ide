# Cargo decides whether a path package is fresh by comparing the modification
# time of its source files with the time of the cached build. A fresh checkout
# gives every file the current time, so every workspace and vendored package
# is rebuilt after the build cache is restored, even when nothing changed.
#
# The restored cache was built from the commit named at the end of its key.
# Every tracked file whose content is the same in that commit and in the
# checked-out tree gets a fixed old modification time, so Cargo sees it as
# unchanged. A file that differs keeps its checkout time, which is later than
# the cached build, so its package and everything that depends on it rebuild.
# When the commit cannot be identified nothing is touched and Cargo rebuilds
# as before.
param(
    [Parameter(Mandatory = $true)][AllowEmptyString()][string]$CacheKey
)

$ErrorActionPreference = 'Stop'

function Skip([string]$reason) {
    Write-Host "Source times left as checked out: $reason"
    exit 0
}

if ($CacheKey -notmatch '-([0-9a-f]{40})$') { Skip "the cache key '$CacheKey' names no commit" }
$cacheCommit = $Matches[1]

git cat-file -e "$cacheCommit^{commit}" 2>$null
if ($LASTEXITCODE -ne 0) { Skip "commit $cacheCommit is not in this checkout" }

$changed = [System.Collections.Generic.HashSet[string]]::new([System.StringComparer]::Ordinal)
$diff = git -c core.quotepath=false diff --name-only --no-renames -z $cacheCommit HEAD
if ($LASTEXITCODE -ne 0) { Skip "git diff against $cacheCommit failed" }
foreach ($path in (($diff -join "`n") -split "`0")) {
    if ($path) { [void]$changed.Add($path) }
}

# Attribute files change how unchanged blobs are written to disk.
foreach ($path in $changed) {
    if ((Split-Path -Leaf $path) -eq '.gitattributes') { Skip "$path differs from the cached build" }
}

$tracked = git -c core.quotepath=false ls-files -z
if ($LASTEXITCODE -ne 0) { Skip 'git ls-files failed' }

$old = [datetime]::new(2000, 1, 1, 0, 0, 0, [System.DateTimeKind]::Utc)
$root = (Get-Location).Path
$aged = 0
foreach ($path in (($tracked -join "`n") -split "`0")) {
    if (-not $path -or $changed.Contains($path)) { continue }
    $full = Join-Path $root $path
    if ([System.IO.File]::Exists($full)) {
        [System.IO.File]::SetLastWriteTimeUtc($full, $old)
        $aged++
    }
}

Write-Host "Cached build commit: $cacheCommit"
Write-Host "Files that differ and keep their checkout time: $($changed.Count)"
Write-Host "Files marked unchanged: $aged"
