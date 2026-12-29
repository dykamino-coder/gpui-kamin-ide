$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires a disposable hosted runner' }
$out = Join-Path $env:RUNNER_TEMP 'live-cut'; $cap = Join-Path $env:RUNNER_TEMP 'live-cut-profile'; $pkg = Join-Path $env:RUNNER_TEMP 'pkg'
New-Item -ItemType Directory -Force $out, $cap | Out-Null
foreach ($n in 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'TEMP') { $v = Join-Path $cap $n; New-Item -ItemType Directory $v | Out-Null; [Environment]::SetEnvironmentVariable($n, $v, 'Process') }
$env:TMP = $env:TEMP; $env:HOME = $env:USERPROFILE
$home1 = Join-Path $env:LOCALAPPDATA 'Programs\KaminIDE-GPUI'; $exe = Join-Path $home1 'kaminide-gpui.exe'
$u = New-Object Text.UTF8Encoding $false
function Say($t) { $t | Tee-Object -Append (Join-Path $out 'env.txt') }
function Install-Version($v) {
  $setup = Join-Path $pkg "KaminIDE_${v}_x64-setup.exe"; Say "install $v $((Get-FileHash $setup).Hash)"
  $p = Start-Process $setup -ArgumentList '/S' -PassThru; if (!$p.WaitForExit(180000)) { throw 'installer timeout' }
  $end = (Get-Date).AddSeconds(150); while ((Get-Date) -lt $end) { if ((Test-Path $exe) -and (Get-Item $exe).VersionInfo.ProductVersion -eq $v -and !(Get-Process -Name 'KaminIDE_*' -ErrorAction SilentlyContinue)) { break }; Start-Sleep 1 }
  Start-Sleep 5; Get-Process kaminide-gpui -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2
  Say "now $((Get-Item $exe).VersionInfo.ProductVersion)"
}
function Get-Files { @(Get-ChildItem $home1 -Recurse -File -Force | ForEach-Object { $_.FullName.Substring($home1.Length + 1) }) }
function Get-SizeMb { [math]::Round((Get-ChildItem $home1 -Recurse -File -Force | Measure-Object Length -Sum).Sum / 1MB, 1) }
$old, $before, $after = '1.1.6', '1.1.9', '1.1.10'
Install-Version $old
[IO.File]::WriteAllText((Join-Path $home1 'my-note.txt'), 'MINE', $u); New-Item -ItemType Directory -Force (Join-Path $home1 'locales\mine') | Out-Null; [IO.File]::WriteAllText((Join-Path $home1 'locales\mine\note.txt'), 'MINE TOO', $u)
$f1 = Get-Files; Say "files $old $($f1.Count) $(Get-SizeMb) MB"
Install-Version $before
$f2 = Get-Files; Say "files $before $($f2.Count) $(Get-SizeMb) MB"
$gone = @($f1 | Where-Object { $_ -notin $f2 }); $gone | Set-Content (Join-Path $out 'gone.txt'); $f2 | Set-Content (Join-Path $out 'files-after.txt')
Copy-Item (Join-Path $home1 '.kamin-installed.json') (Join-Path $out 'installed.json') -ErrorAction SilentlyContinue
Say "gone $($gone.Count); own note kept $((Get-Content -Raw (Join-Path $home1 'my-note.txt') -ErrorAction SilentlyContinue)) / $((Get-Content -Raw (Join-Path $home1 'locales\mine\note.txt') -ErrorAction SilentlyContinue))"
Get-ChildItem $env:LOCALAPPDATA -Recurse -Directory -Filter 'replaced-files' | ForEach-Object { Say "replaced $($_.FullName): $((Get-ChildItem $_.FullName -Recurse -File).Count)" }
New-Item -ItemType Directory -Force C:\kl\src, D:\kl\dst | Out-Null
[IO.File]::WriteAllText('C:\kl\src\alpha.txt', "ALPHA`n", $u); [IO.File]::WriteAllText('D:\kl\dst\beta.txt', "BETA`n", $u)
foreach ($d in 'kaminide-gpui', 'kaminide-gpui-dev') { $q = Join-Path $env:LOCALAPPDATA "$d\data"; New-Item -ItemType Directory -Force $q | Out-Null; Copy-Item scripts/ci/live-cut/sessions.json (Join-Path $q 'sessions.json') -Force; [IO.File]::WriteAllText((Join-Path $q 'workspace.json'), '{"path":"C:\\kl\\src"}', $u) }
$env:KAMIN_PROBE_PORT = '9368'; $env:KAMIN_CEF_FORCE_SW = '1'
node scripts/ci/live-cut/upd.mjs $exe (Join-Path $pkg "KaminIDE_${after}_x64-setup.exe") $before $after C:\kl\src\alpha.txt D:\kl\dst\beta.txt $out | Tee-Object -Append (Join-Path $out 'env.txt')
$code = $LASTEXITCODE
Say "final $((Get-Item $exe).VersionInfo.ProductVersion) $(Get-SizeMb) MB; own note $((Get-Content -Raw (Join-Path $home1 'my-note.txt') -ErrorAction SilentlyContinue))"
Get-ChildItem $env:LOCALAPPDATA -Recurse -Directory -Filter 'replaced-files' | ForEach-Object { $r = @(Get-ChildItem $_.FullName -Recurse -File); Say "replaced at the end $($_.FullName): $($r.Count) files $([math]::Round(($r | Measure-Object Length -Sum).Sum / 1MB, 1)) MB"; $r | ForEach-Object { "$($_.Length) $($_.FullName)" } | Set-Content (Join-Path $out 'replaced-end.txt') }
Say "setup files left: $(@(Get-ChildItem $home1, $env:TEMP -Recurse -File -Filter '*setup*.exe' -ErrorAction SilentlyContinue | ForEach-Object { "$($_.FullName) $([math]::Round($_.Length / 1MB)) MB" }) -join '; ')"
Get-ChildItem $env:TEMP -Filter 'kaminide-*.log' | Copy-Item -Destination $out
Get-ChildItem $env:LOCALAPPDATA -Recurse -Depth 3 -Include 'host.log', 'incident.log' | ForEach-Object { Copy-Item $_.FullName (Join-Path $out $_.Name) }
Get-Process kaminide-gpui -ErrorAction SilentlyContinue | Stop-Process -Force
exit $code