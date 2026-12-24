# 이 창의 환경변수를 로그인 때의 것(레지스트리의 컴퓨터·사용자 값)으로 바꾼다. 여기서 띄우는 프로그램이 그것을 물려받는다:
# 개발 도구 셸에서 설치해도 그 셸의 PATH 가 PC 프로그램과 `pc_run` 으로 이어지지 않는다.
# `-Guide` 는 설치 창의 마지막 단추: 등록 창을 연다.
param([switch]$Guide)
$ErrorActionPreference = 'Stop'
Add-Type -Namespace Pickle -Name Environment -MemberDefinition @'
[DllImport("userenv.dll", SetLastError = true)] public static extern bool CreateEnvironmentBlock(out System.IntPtr block, System.IntPtr token, bool inherit);
[DllImport("userenv.dll")] public static extern bool DestroyEnvironmentBlock(System.IntPtr block);
'@
$block = [IntPtr]::Zero
if (-not [Pickle.Environment]::CreateEnvironmentBlock([ref]$block, [Security.Principal.WindowsIdentity]::GetCurrent().Token, $false)) { throw '환경변수를 읽지 못했어요.' }
$login = @{}
$at = $block
while ($true) {
  $entry = [Runtime.InteropServices.Marshal]::PtrToStringUni($at)
  if (-not $entry) { break }
  $at = [IntPtr]::Add($at, ($entry.Length + 1) * 2)
  # `=C:` 처럼 `=` 로 시작하는 것은 드라이브의 현재 폴더다.
  $split = $entry.IndexOf('=', 1)
  if (-not $entry.StartsWith('=') -and $split -gt 0) { $login[$entry.Substring(0, $split)] = $entry.Substring($split + 1) }
}
[void][Pickle.Environment]::DestroyEnvironmentBlock($block)
foreach ($name in @([Environment]::GetEnvironmentVariables('Process').Keys)) {
  if (-not $name.StartsWith('=') -and -not $login.ContainsKey($name)) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
}
foreach ($name in $login.Keys) { [Environment]::SetEnvironmentVariable($name, $login[$name], 'Process') }

if ($Guide) {
  Start-Process -FilePath (Join-Path $PSScriptRoot 'node.exe') -ArgumentList "`"$(Join-Path $PSScriptRoot 'app\main.js')`" guide" -WorkingDirectory $PSScriptRoot
}
