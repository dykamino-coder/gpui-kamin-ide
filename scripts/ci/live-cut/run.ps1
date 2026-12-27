$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'Requires a disposable hosted runner' }
$out = Join-Path $env:RUNNER_TEMP 'live-cut'; $cap = Join-Path $env:RUNNER_TEMP 'live-cut-profile'
New-Item -ItemType Directory -Force $out, $cap | Out-Null
$setup = (Get-ChildItem (Join-Path $env:RUNNER_TEMP 'pkg') -Recurse -Filter '*_x64-setup.exe' | Select-Object -First 1).FullName
"installer $((Get-FileHash $setup).Hash)" | Tee-Object (Join-Path $out 'env.txt')
foreach ($n in 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE', 'TEMP') { $v = Join-Path $cap $n; New-Item -ItemType Directory $v | Out-Null; [Environment]::SetEnvironmentVariable($n, $v, 'Process') }
$env:TMP = $env:TEMP; $env:HOME = $env:USERPROFILE
$p = Start-Process $setup -ArgumentList '/S' -PassThru; if (!$p.WaitForExit(180000)) { throw 'installer timeout' }
$exe = Join-Path $env:LOCALAPPDATA 'Programs\KaminIDE-GPUI\kaminide-gpui.exe'
$end = (Get-Date).AddSeconds(100); while (!(Test-Path $exe) -and (Get-Date) -lt $end) { Start-Sleep 1 }; Start-Sleep 5
Get-Process kaminide-gpui -ErrorAction SilentlyContinue | Stop-Process -Force
New-Item -ItemType Directory -Force C:\kl\src\tree\inner, C:\kl\src\tree\empty, C:\kl\src\target, C:\kl\src\big, D:\kl\dst\hold | Out-Null
$u = New-Object Text.UTF8Encoding $false
[IO.File]::WriteAllText('C:\kl\src\marked.txt', 'MARKED', $u); Set-Content C:\kl\src\marked.txt -Stream Zone.Identifier -Value '[ZoneTransfer]', 'ZoneId=3'
[IO.File]::WriteAllText('C:\kl\src\plain.txt', 'PLAIN', $u); [IO.File]::WriteAllText('C:\kl\src\tree\one.txt', 'ONE', $u); [IO.File]::WriteAllText('C:\kl\src\tree\inner\two.txt', 'TWO', $u); [IO.File]::WriteAllText('C:\kl\src\target\t.txt', 'T', $u)
New-Item -ItemType Junction -Path C:\kl\src\tree\jn -Target C:\kl\src\target | Out-Null
$b = New-Object byte[] 20480; 0..5999 | ForEach-Object { [IO.File]::WriteAllBytes("C:\kl\src\big\f$_.bin", $b) }
"volumes: $((Get-Volume | Where-Object DriveLetter | ForEach-Object { "$($_.DriveLetter) $($_.FileSystem) $($_.DriveType)" }) -join '; ')" | Tee-Object -Append (Join-Path $out 'env.txt')
foreach ($d in 'kaminide-gpui', 'kaminide-gpui-dev') { $q = Join-Path $env:LOCALAPPDATA "$d\data"; New-Item -ItemType Directory -Force $q | Out-Null; Copy-Item scripts/ci/live-cut/sessions.json (Join-Path $q 'sessions.json') -Force; [IO.File]::WriteAllText((Join-Path $q 'workspace.json'), '{"path":"C:\\kl\\src"}', $u) }
$env:KAMIN_PROBE_PORT = '9368'; $env:KAMIN_CEF_FORCE_SW = '1'
$app = Start-Process $exe -ArgumentList '--do-not-de-elevate' -PassThru
$end = (Get-Date).AddSeconds(90); while (!(Get-NetTCPConnection -LocalPort 9368 -State Listen -ErrorAction SilentlyContinue) -and (Get-Date) -lt $end) { Start-Sleep 2 }
Start-Sleep 12
node scripts/probe.mjs '{\"cmd\":\"resize\",\"w\":1920,\"h\":1000}'
node scripts/ci/live-cut/live-cut.mjs C:\kl\src D:\kl\dst ed-a1 ed-b1 $out | Tee-Object -Append (Join-Path $out 'env.txt')
$code = $LASTEXITCODE
Get-ChildItem $env:LOCALAPPDATA -Recurse -Depth 3 -Include 'host.log', 'incident.log' | ForEach-Object { Copy-Item $_.FullName (Join-Path $out $_.Name) }
exit $code