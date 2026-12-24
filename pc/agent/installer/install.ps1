# 피클 PC 프로그램 설치. 관리자 권한 없이 %LOCALAPPDATA%\Pickle 에 두고, 이 사용자에게만 알린다.
param([switch]$NoRegister, [switch]$NoOpen)
$ErrorActionPreference = 'Stop'
# PowerShell 7 창에서 부르면 그쪽 모듈 경로를 물려받아 `Get-FileHash` 같은 것이 사라진다.
$env:PSModulePath = "$PSHOME\Modules"
$dir = Join-Path $env:LOCALAPPDATA 'Pickle'

foreach ($line in Get-Content -LiteralPath (Join-Path $PSScriptRoot 'SHA256SUMS') -Encoding UTF8) {
  $hash, $name = $line -split '  ', 2
  if ((Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $name) -Algorithm SHA256).Hash -ne $hash) {
    throw "파일이 달라요. 설치 파일을 다시 받아 주세요: $name"
  }
}

# 다시 깔 때: 돌고 있는 것을 멈춘다. 크롬이 host 를 다시 띄우지 않게 등록을 먼저 지운다(아래 `setup` 이 다시 만든다).
$chromeHost = 'HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.pickle.pc'
if (Test-Path $chromeHost) { Remove-Item -Path $chromeHost -Recurse }
foreach ($round in 1..3) {
  foreach ($p in @(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith("$dir\", 'OrdinalIgnoreCase') })) {
    Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue
    Wait-Process -Id $p.ProcessId -Timeout 10 -ErrorAction SilentlyContinue
  }
}

New-Item -ItemType Directory -Force -Path $dir | Out-Null
foreach ($name in 'app', 'extension') {
  $old = Join-Path $dir $name
  if (Test-Path -LiteralPath $old) { [IO.Directory]::Delete($old, $true) }
}
foreach ($name in 'node.exe', 'app', 'extension', 'uninstall.ps1', 'arrange.ps1', 'login-env.ps1') {
  Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $dir -Recurse -Force
}
# 크롬에 끌어다 놓을 폴더. 이 폴더 창에는 이것 하나만 보인다. 옛 설치의 `extension` 도 위에서 새 판이 됐다.
$drag = Join-Path $dir '크롬에 넣을 것'
if (Test-Path -LiteralPath $drag) { [IO.Directory]::Delete($drag, $true) }
New-Item -ItemType Directory -Force -Path $drag | Out-Null
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'extension') -Destination (Join-Path $drag '피클 확장') -Recurse

$node = Join-Path $dir 'node.exe'
$main = Join-Path $dir 'app\main.js'
& $node $main setup
if ($LASTEXITCODE -ne 0) { throw '크롬에 알리지 못했어요.' }

# 창 없이 띄운다.
$conhost = Join-Path $env:SystemRoot 'System32\conhost.exe'
$agent = "--headless `"$node`" `"$main`" run"
$run = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run'
if (-not (Test-Path $run)) { New-Item -Path $run -Force | Out-Null }
Set-ItemProperty -Path $run -Name 'Pickle' -Value "`"$conhost`" $agent"

$menu = Join-Path ([Environment]::GetFolderPath('Programs')) '피클'
New-Item -ItemType Directory -Force -Path $menu | Out-Null
$shell = New-Object -ComObject WScript.Shell
function Add-Shortcut($name, $target, $arguments) {
  # WScript.Shell 은 시스템 코드 페이지에 없는 글자가 든 경로에는 저장하지 못한다. 메뉴 폴더 밖에 만들어 옮긴다.
  $temporary = Join-Path $env:TEMP 'pickle-new.lnk'
  $link = $shell.CreateShortcut($temporary)
  $link.TargetPath = $target
  $link.Arguments = $arguments
  $link.WorkingDirectory = $env:TEMP
  $link.Save()
  Move-Item -LiteralPath $temporary -Destination (Join-Path $menu "$name.lnk") -Force
}
Add-Shortcut '피클 PC 등록' $node "`"$main`" register"
Add-Shortcut '피클 지우기' (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe') "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $dir 'uninstall.ps1')`""

# 여기부터 띄우는 것은 로그인 때와 같은 환경을 물려받는다.
. (Join-Path $dir 'login-env.ps1')
Start-Process -FilePath $conhost -ArgumentList $agent -WorkingDirectory $dir

if (-not $NoOpen) {
  Write-Host "크롬 chrome://extensions → 개발자 모드 → 폴더 끌어다 놓기: $drag"
}
if (-not $NoRegister -and -not (Test-Path -LiteralPath (Join-Path $dir 'config.json'))) {
  & $node $main guide
}
