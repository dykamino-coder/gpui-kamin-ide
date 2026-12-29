# Run exclusively on a fresh hosted Windows runner. Never invoke on a developer machine.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or
    $env:RUNNER_OS -ne 'Windows' -or !$env:RUNNER_TEMP) { throw 'Requires a disposable GitHub-hosted Windows runner' }
$package = Get-Item -LiteralPath $Installer
if ($package.Name -notmatch '^KaminIDE_(\d+\.\d+\.\d+)_x64-setup\.exe$') { throw 'Unexpected setup name' }
$version = $Matches[1]
$expected = 'E25EFDA23E6AFDEC60AFACC55BAD034F4F4E9CB7FD14025043446BB0AD6E6D92'
$run = Join-Path $env:RUNNER_TEMP ('installer-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $run | Out-Null
$root = Join-Path $env:LOCALAPPDATA 'Programs\KaminIDE-GPUI'
$reg = 'HKCU:\Software\KaminIDE-GPUI'
$arp = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\KaminIDE-GPUI'
$menu = @('Directory\shell','Directory\Background\shell') | ForEach-Object {
    "HKCU:\Software\Classes\$_\OpenWithKaminIDE"
}
# The program was called KaminIDE before: an update renames the shortcuts of that setup.
$links, $oldLinks = @('KaminADE.lnk','KaminIDE.lnk') | ForEach-Object {
    $name = $_
    , @('Desktop','Programs' | ForEach-Object { Join-Path ([Environment]::GetFolderPath($_)) $name })
}
foreach ($item in (@($root,$reg,$arp) + $menu + $links + $oldLinks)) {
    if (Test-Path -LiteralPath $item) { throw "Unexpected prior installation: $item" }
}
$exe = Join-Path $root 'kaminide-gpui.exe'
$stub = Join-Path $root 'kaminide-setup.exe'
$list = Join-Path $root '.kamin-installed.json'
$log = Join-Path $run 'kaminide-install.log'
$env:TEMP = $run
$env:TMP = $run
$w = New-Object -ComObject WScript.Shell

function Wait-ForCondition([scriptblock]$Condition, [string]$Reason) {
    $until = [DateTime]::UtcNow.AddMinutes(4)
    do {
        if (& $Condition) { return }
        Start-Sleep -Milliseconds 500
    } while ([DateTime]::UtcNow -lt $until)
    throw "Timeout: $Reason"
}

function Invoke-Setup([string]$File, [string[]]$Flags) {
    Write-Output "Running $([IO.Path]::GetFileName($File)) $Flags"
    $offset = if (Test-Path -LiteralPath $log) { @(Get-Content -LiteralPath $log).Count } else { 0 }
    $elapsed = [Diagnostics.Stopwatch]::StartNew()
    $proc = Start-Process -FilePath $File -ArgumentList $Flags -WorkingDirectory $run -PassThru
    if (!$proc.WaitForExit(240000) -or $proc.ExitCode -ne 0) { throw "Setup failed: $Flags" }
    if ($Flags -contains '/uninstall') {
        try { Wait-ForCondition { !(Test-Path -LiteralPath $stub) } 'detached uninstaller' }
        finally {
            Get-Content -LiteralPath $log | Select-Object -Skip $offset |
                Where-Object { $_ -like 'stub cleanup:*' } | Select-Object -Last 8 | Write-Output
        }
        return
    }
    # A successful launcher may have delegated the actual install to a breakaway process.
    Wait-ForCondition {
        if (!(Test-Path -LiteralPath $log)) { return $false }
        $fresh = @(Get-Content -LiteralPath $log | Select-Object -Skip $offset)
        if ($fresh -match 'install FAILED') { throw 'Detached installation failed' }
        if ($Flags -contains '/update') { return !!($fresh -match 'relaunch attempt .*alive=true') }
        return !!($fresh -match 'install done')
    } 'completion of setup'
    Get-Content -LiteralPath $log | Select-Object -Skip $offset |
        Where-Object { $_ -match 'optional setup step failed' } | Write-Output
    Write-Output "Setup finished in $($elapsed.ElapsedMilliseconds) ms"
}

function Test-Installed([string]$Want, [string[]]$Named = $links, [string[]]$Gone = $oldLinks) {
    if ((Get-ItemPropertyValue $reg InstallDir) -ne $root) { throw 'InstallDir mismatch' }
    $v = (Get-Item -LiteralPath $exe).VersionInfo
    $actual = "$($v.FileMajorPart).$($v.FileMinorPart).$($v.FileBuildPart)"
    if ($actual -ne $Want -or (Get-Content (Join-Path $root 'version.txt') -Raw).Trim() -ne $Want) {
        throw "Unexpected exe version: $actual, expected $Want"
    }
    if ((Get-ItemPropertyValue $arp DisplayVersion) -ne $Want -or
        (Get-ItemPropertyValue $arp UninstallString) -ne ('"' + $stub + '" /uninstall')) { throw 'Uninstall registration' }
    foreach ($path in $Gone) {
        if (Test-Path -LiteralPath $path) { throw "Unexpected shortcut: $(Split-Path -Leaf $path)" }
    }
    foreach ($path in $Named) {
        $folder = Split-Path -Leaf (Split-Path -Parent $path)
        if (!(Test-Path -LiteralPath $path)) { throw "Missing shortcut in $folder" }
        if ($w.CreateShortcut($path).TargetPath -ne $exe) { throw "Wrong shortcut target in $folder" }
    }
    foreach ($key in $menu) {
        if ((Get-Item "$key\command").GetValue('') -ne ('"' + $exe + '" "%V"')) { throw 'Explorer command mismatch' }
    }
}

function Read-Inventory {
    if ((Get-FileHash -LiteralPath $list).Hash -ne (Get-ItemPropertyValue $reg Inventory)) { throw 'Unbound inventory' }
    $data = Get-Content -LiteralPath $list -Raw | ConvertFrom-Json -AsHashtable
    if ($data.installing -or $data.root -ne "\\?\$root") { throw 'Incorrect installation identity or state' }
    foreach ($file in @($exe,$stub)) {
        if ($data.files[([IO.Path]::GetFileName($file))] -ne (Get-FileHash -LiteralPath $file).Hash) { throw 'Invalid executable digest' }
    }
    return $data
}

function Next-Preserved([string]$Name) {
    $n = 1
    $rel = "replaced-files\$version\$Name"
    while (Test-Path -LiteralPath (Join-Path $root $rel)) {
        $n++
        $rel = "replaced-files\$version-$n\$Name"
    }
    return $rel
}

function Test-ForeignFiles {
    foreach ($rel in $foreign.Keys) {
        if (!(Test-Path -LiteralPath (Join-Path $root $rel))) { throw "Missing foreign file: $rel" }
        if ([IO.File]::ReadAllText((Join-Path $root $rel)) -cne $foreign[$rel]) { throw "Foreign file changed: $rel" }
    }
}

function Remove-TestInstall {
    $inventory = Read-Inventory
    Invoke-Setup $stub @('/uninstall','/S')
    foreach ($item in (@($reg,$arp,$list) + $menu + $links + $oldLinks)) {
        if (Test-Path -LiteralPath $item) { throw "Registration or receipt survived: $item" }
    }
    foreach ($name in $inventory.files.Keys) {
        if (Test-Path -LiteralPath (Join-Path $root $name)) { throw "Shipped file survived: $name" }
    }
}

$baseline = 'KaminIDE_1.1.7_x64-setup.exe'
gh release download kaminide-v1.1.7 --repo dykamino-coder/gpui-kamin-ide --pattern $baseline --dir $run
if ($LASTEXITCODE) { throw 'Release download failed' }
Remove-Item Env:GH_TOKEN -ErrorAction SilentlyContinue
$old = Join-Path $run $baseline
if ((Get-FileHash -LiteralPath $old).Hash -ne $expected) { throw 'Baseline checksum mismatch' }
Invoke-Setup $old @('/S')
Test-Installed '1.1.7' $oldLinks $links
# The inventory itself is a new managed name absent in 1.1.7.
if (Test-Path -LiteralPath $list) { throw 'Baseline already contains inventory' }
$foreign = @{ 'my notes.txt' = 'document'; 'other\keep.txt' = 'unrelated'; (Next-Preserved '.kamin-installed.json') = 'prior occupant'  }
New-Item -ItemType Directory -Path (Join-Path $root 'other') | Out-Null
foreach ($rel in $foreign.Keys) {
    $to = if ($rel.StartsWith('replaced-files')) { $list } else { Join-Path $root $rel }
    [IO.File]::WriteAllText($to, $foreign[$rel])
}
$download = Join-Path $root $package.Name
[IO.File]::Copy($package.FullName, $download, $false)
Invoke-Setup $download @('/update')
Test-Installed $version
Test-ForeignFiles
$first = Read-Inventory
# A matching backup name or old installer name is not proof that setup produced it.
foreach ($name in @('.kamin-old-ABC123','.kamin-old-123-4','KaminIDE_0.0.1_x64-setup.exe')) {
    $foreign[$name] = 'private copy'
    [IO.File]::WriteAllText((Join-Path $root $name), $foreign[$name])
}
# A new resource that first appears after an existing receipt must also be preserved.
$resource = 'version.txt'
if (!$first.files.Contains($resource)) { throw 'No version marker' }
$first.files.Remove($resource)
[IO.File]::WriteAllText($list, ($first | ConvertTo-Json -Depth 8 -Compress))
# Get-FileHash returns uppercase hex, unlike setup. Both must bind the same inventory.
Set-ItemProperty -Path $reg -Name Inventory -Value (Get-FileHash $list).Hash
$null = Read-Inventory
[IO.File]::WriteAllText((Join-Path $root $resource), 'mine')
$foreign[(Next-Preserved $resource)] = 'mine'
Invoke-Setup $package.FullName @('/S')
Test-Installed $version
Test-ForeignFiles
$null = Read-Inventory
if (Test-Path -LiteralPath $download) { throw 'Legacy download survived the second install' }
# Recreate both an old interrupted inventory (empty digest) and the new plan.
# The user creates these names between intent and publication. Neither ships now.
$intent = Read-Inventory
# Simulate a dropped optional DLL and a repair of a still-shipped marker.
$dll = 'libEGL.dll'
if ($intent.files.Contains($dll)) { $dll = 'previous-optional.dll' }
$dllPath = Join-Path $root $dll
[IO.File]::WriteAllText($dllPath, 'previous package')
$intent.files[$dll] = (Get-FileHash $dllPath).Hash
[IO.File]::WriteAllText($dllPath, 'private build')
$foreign[(Next-Preserved $dll)] = 'private build'
[IO.File]::WriteAllText((Join-Path $root $resource), 'personal version')
$foreign[(Next-Preserved $resource)] = 'personal version'
$intent.installing = $true
$absent = 'snapshot_blob.bin'
if ($intent.files.Contains($absent)) { $absent = 'optional-snapshot.bin' }
$intent.files[$absent] = ''
$intent['planned'] = @('not-yet-published.bin')
[IO.File]::WriteAllText($list, ($intent | ConvertTo-Json -Depth 8 -Compress))
Set-ItemProperty -Path $reg -Name Inventory -Value (Get-FileHash $list).Hash
foreach ($name in @($absent,'not-yet-published.bin')) {
    $foreign[$name] = 'not shipped'
    [IO.File]::WriteAllText((Join-Path $root $name), $foreign[$name])
}
Invoke-Setup $package.FullName @('/S')
Test-Installed $version
Test-ForeignFiles
$recovered = Read-Inventory
if (Test-Path -LiteralPath $dllPath) { throw 'Changed retired DLL still on load path' }
Write-Output 'Private DLL and changed version marker archived'
foreach ($name in $foreign.Keys) {
    if ($recovered.files.Contains($name)) { throw "Inventory adopted a foreign file: $name" }
}
Write-Output 'Unpublished names and unrecorded backups survived recovery'

# A stale registration and a damaged receipt must not authorize replacement.
[IO.File]::Move($exe, (Join-Path $run 'prior-app.exe'))
[IO.File]::WriteAllText((Join-Path $root $resource), 'mine after damage')
$foreign[(Next-Preserved $resource)] = 'mine after damage'
[IO.File]::WriteAllText($list, 'damaged')
Invoke-Setup $package.FullName @('/S')
Test-Installed $version
Test-ForeignFiles
[IO.File]::WriteAllText((Join-Path $root $resource), 'keep on uninstall')
$foreign[(Next-Preserved $resource)] = 'keep on uninstall'
Remove-TestInstall
Test-ForeignFiles
if (!(Select-String -LiteralPath $log -SimpleMatch 'Kept after uninstall: replaced-files' -Quiet)) {
    throw 'Uninstaller omitted recovery directory'
}
# Keep the entire mixed tree for diagnostics instead of deleting its contents.
Move-Item -LiteralPath $root -Destination (Join-Path $run 'retained')
Invoke-Setup $package.FullName @('/S')
Test-Installed $version
Remove-TestInstall
Wait-ForCondition { !(Test-Path -LiteralPath $root) } 'clean installation root'
# An occupied default with a namesake EXE but no InstallDir is not an upgrade.
$outer = $root
[IO.Directory]::CreateDirectory($outer) | Out-Null
$namesake = $exe
[IO.File]::WriteAllText($namesake, 'unregistered application')
[IO.File]::WriteAllText((Join-Path $outer 'version.txt'), 'own version')
$root = Join-Path $outer 'KaminIDE'
$exe = Join-Path $root 'kaminide-gpui.exe'
$stub = Join-Path $root 'kaminide-setup.exe'
$list = Join-Path $root '.kamin-installed.json'
Invoke-Setup $package.FullName @('/S')
Test-Installed $version
Remove-TestInstall
Wait-ForCondition { !(Test-Path -LiteralPath $root) } 'nested installation root'
if ([IO.File]::ReadAllText($namesake) -cne 'unregistered application' -or
    [IO.File]::ReadAllText((Join-Path $outer 'version.txt')) -cne 'own version') {
    throw 'Unregistered namesake or document changed'
}
Write-Output 'Unregistered namesake preserved outside nested installation'
Write-Output 'Installer lifecycle passed'
