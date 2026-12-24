# 크롬 창을 왼쪽에, 끌어다 놓을 폴더 창을 오른쪽에 연다(명세 08 §4). 창 배치는 되는 만큼만 한다.
param([Parameter(Mandatory)][string]$Folder, [string]$Chrome)
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace Pickle -Name Window -MemberDefinition @'
[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr window, int command);
[DllImport("user32.dll")] public static extern bool MoveWindow(IntPtr window, int x, int y, int width, int height, bool repaint);
[DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
'@
$area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
$half = [int]($area.Width / 2)

# 조건이 될 때까지 잠깐(5초) 본다.
function Wait-Window($find) {
  foreach ($i in 1..50) {
    $found = & $find
    if ($found) { return $found }
    Start-Sleep -Milliseconds 100
  }
}

if ($Chrome) {
  Start-Process -FilePath $Chrome -ArgumentList '--new-window'
  $window = Wait-Window {
    $front = [Pickle.Window]::GetForegroundWindow()
    $id = 0
    [void][Pickle.Window]::GetWindowThreadProcessId($front, [ref]$id)
    if ((Get-Process -Id $id).ProcessName -eq 'chrome') { $front }
  }
  if ($window) {
    [void][Pickle.Window]::ShowWindow($window, 9)
    [void][Pickle.Window]::MoveWindow($window, $area.Left, $area.Top, $half, $area.Height, $true)
  }
}

Start-Process -FilePath explorer.exe -ArgumentList "`"$Folder`""
$shell = New-Object -ComObject Shell.Application
$explorer = Wait-Window { $shell.Windows() | Where-Object { $_.Document.Folder.Self.Path -eq $Folder } | Select-Object -First 1 }
if ($explorer) {
  $explorer.Left = $area.Left + $half
  $explorer.Top = $area.Top
  $explorer.Width = $half
  $explorer.Height = [int]($area.Height / 2)
}
