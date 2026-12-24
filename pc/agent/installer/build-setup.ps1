# 설치 파일을 만든다(윈도우, Node 22, 먼저 `pnpm --filter "@pickle/pc-agent..." build`): build-setup.ps1 <출력 폴더>
param([Parameter(Mandatory)][string]$Out, [string]$Version = '0')
$ErrorActionPreference = 'Stop'
$payload = Join-Path $Out 'payload'
node (Join-Path $PSScriptRoot 'pack.mjs') $payload
if ($LASTEXITCODE -ne 0) { throw '묶지 못했다' }
$iscc = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
if (-not (Test-Path -LiteralPath $iscc)) {
  choco install innosetup --no-progress -y
  if ($LASTEXITCODE -ne 0) { throw 'Inno Setup 을 깔지 못했다' }
}
& $iscc /Q "/DPayload=$payload" "/DOut=$Out" "/DVersion=$Version" (Join-Path $PSScriptRoot 'setup.iss')
if ($LASTEXITCODE -ne 0) { throw '설치 파일을 만들지 못했다' }
