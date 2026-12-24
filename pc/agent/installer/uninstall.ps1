# 「피클 지우기」. 설치가 만든 것만 지운다. 「피클」 폴더는 건드리지 않는다.
param([switch]$Quiet, [switch]$FromSetup)
$ErrorActionPreference = 'Stop'
# PowerShell 7 창에서 부르면 그쪽 모듈 경로를 물려받아 시스템 명령이 사라진다.
$env:PSModulePath = "$PSHOME\Modules"
$dir = Join-Path $env:LOCALAPPDATA 'Pickle'
if ($PSScriptRoot -ne $dir) { throw "설치 폴더에서만 돌아요: $dir" }
if (-not $Quiet -and (Read-Host '피클 PC 프로그램을 지울까요? 「피클」 폴더의 파일은 남아요. (y/n)') -ne 'y') { return }
Set-Location -LiteralPath $env:TEMP

function Get-Ours {
  @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$dir\", 'OrdinalIgnoreCase') })
}

# 돌고 있으면 확장을 지워 달라고 부탁하고, 부탁 파일이 치워질 때까지 잠깐 기다린다.
if (Get-Ours | Where-Object { $_.CommandLine -like '*main.js* run' }) {
  $request = Join-Path $dir 'uninstall-request'
  New-Item -ItemType File -Force -Path $request | Out-Null
  $until = (Get-Date).AddSeconds(10)
  while ((Test-Path -LiteralPath $request) -and (Get-Date) -lt $until) { Start-Sleep -Milliseconds 100 }
}
# 레지스트리는 이 폴더를 가리킬 때만 지운다.
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
$autostart = (Get-ItemProperty -Path $run -Name 'Pickle' -ErrorAction SilentlyContinue).Pickle
if ($autostart -and $autostart.IndexOf("$dir\", [StringComparison]::OrdinalIgnoreCase) -ge 0) {
  Remove-ItemProperty -Path $run -Name 'Pickle'
}
$chromeHost = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.pickle.pc'
if (Test-Path $chromeHost) {
  $manifest = (Get-Item $chromeHost).GetValue('')
  if ($manifest -and $manifest.StartsWith("$dir\", [StringComparison]::OrdinalIgnoreCase)) { Remove-Item -Path $chromeHost -Recurse }
}

# 등록을 지운 뒤에 멈춰야 크롬이 host 를 다시 띄우지 않는다. 그 사이에 뜬 것이 있으면 한 번 더 본다.
foreach ($round in 1..3) {
  foreach ($p in Get-Ours) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Wait-Process -Id $p.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
  }
}

$menu = Join-Path ([Environment]::GetFolderPath('Programs')) '피클'
foreach ($name in '피클 PC 등록', '피클 지우기') {
  $link = Join-Path $menu "$name.lnk"
  if (Test-Path -LiteralPath $link) { Remove-Item -LiteralPath $link -Force }
}
if ((Test-Path -LiteralPath $menu) -and -not (Get-ChildItem -LiteralPath $menu -Force)) { [IO.Directory]::Delete($menu) }

# `Directory.Delete` 는 안에 든 연결(junction)을 따라가지 않는다.
foreach ($name in 'app', 'extension', '크롬에 넣을 것', 'bridge', 'state') {
  $path = Join-Path $dir $name
  if (Test-Path -LiteralPath $path) { [IO.Directory]::Delete($path, $true) }
}
foreach ($name in 'node.exe', 'config.json', 'config.json.tmp', 'agent.log', 'lowered-level', 'server', 'extension-connected', 'extension-seen', 'arrange.ps1', 'login-env.ps1', 'uninstall-request', 'uninstall.ps1') {
  $path = Join-Path $dir $name
  if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Force }
}
if (-not (Get-ChildItem -LiteralPath $dir -Force)) { [IO.Directory]::Delete($dir) }
# 「앱 제거」가 아니라 시작 메뉴에서 왔으면, 설치 파일이 남긴 「앱 제거」 항목도 지운다.
$unins = Join-Path $dir 'uninstaller\unins000.exe'
if (-not $FromSetup -and (Test-Path -LiteralPath $unins)) { Start-Process -FilePath $unins -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES' }
