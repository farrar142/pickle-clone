# 화면 조작(명세 10)의 조각 1: 지정한 프로그램의 창에서 요소가 보이는지, 창 하나를 찍을 수 있는지 조사한다.
# Windows PowerShell 5.1, 관리자 권한 없음, 1분 안. 누르거나 적거나 창을 옮기거나 깔지 않는다.
# 요소의 이름·값, 창 제목, 그림은 화면에도 파일에도 내지 않는다. 수와 비율, 밝기 통계만 낸다.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File screen-survey.ps1 -Programs notepad,KakaoTalk,Hwp
param([Parameter(Mandatory = $true)][string[]]$Programs)

$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object Text.UTF8Encoding $false } catch { }

# `-File` 로 부르면 a,b,c 가 한 글로 온다.
$names = @($Programs | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() -replace '\.exe$', '' } | Where-Object { $_ })
if ($names.Count -eq 0 -or @($names | Where-Object { $_ -notmatch '^[\p{L}\p{N}_.\- ]{1,64}$' }).Count -gt 0) {
  Write-Output '-Programs 에는 실행 파일 이름만 적습니다. 예: -Programs notepad,KakaoTalk,Hwp'
  exit 2
}

$clock = [Diagnostics.Stopwatch]::StartNew()
$totalSeconds = 50
$perWindowSeconds = 12
$maxElements = 1500
$maxWindows = 3

$source = @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PickleSurvey {
  delegate bool EnumProc(IntPtr hwnd, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h, out uint affinity);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr h);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p, uint flags, StringBuilder path, ref int size);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetPackageFamilyName(IntPtr p, ref uint length, StringBuilder name);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int length, out int needed);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }

  static Timer watchdog;
  // UI Automation 호출이 멈춰 버려도 1분 안에 끝낸다.
  public static void Guard(int milliseconds) {
    watchdog = new Timer(delegate {
      Console.WriteLine("시간이 다 되어 여기서 끝냅니다(응답 없는 창이 있음).");
      Console.Out.Flush();
      Environment.Exit(3);
    }, null, milliseconds, Timeout.Infinite);
  }

  public static bool PerMonitorDpi() {
    try { return SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { return false; }
  }

  public class Window {
    public IntPtr Handle; public uint ProcessId; public int Width; public int Height; public bool Cloaked; public bool Minimized;
  }

  public static List<Window> Windows() {
    var list = new List<Window>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      var w = new Window { Handle = h };
      GetWindowThreadProcessId(h, out w.ProcessId);
      RECT r; GetWindowRect(h, out r);
      w.Width = r.Right - r.Left; w.Height = r.Bottom - r.Top;
      int cloaked; w.Cloaked = DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0;
      w.Minimized = IsIconic(h);
      if (w.Minimized || (long)w.Width * w.Height >= 10000) list.Add(w);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public static uint Dpi(IntPtr h) { try { return GetDpiForWindow(h); } catch (EntryPointNotFoundException) { return 0; } }

  public static string ImagePath(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return null;
    try {
      var path = new StringBuilder(1024); int size = path.Capacity;
      return QueryFullProcessImageName(p, 0, path, ref size) ? path.ToString() : null;
    } finally { CloseHandle(p); }
  }

  public static string Packaged(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return "모름";
    try { uint length = 0; return GetPackageFamilyName(p, ref length, null) == 122 ? "예" : "아니오"; } finally { CloseHandle(p); }
  }

  public static string Integrity(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return "모름";
    IntPtr token = IntPtr.Zero, info = IntPtr.Zero;
    try {
      if (!OpenProcessToken(p, 0x0008, out token)) return "모름";
      int needed; GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed);
      info = Marshal.AllocHGlobal(needed);
      if (!GetTokenInformation(token, 25, info, needed, out needed)) return "모름";
      IntPtr sid = Marshal.ReadIntPtr(info);
      int count = Marshal.ReadByte(GetSidSubAuthorityCount(sid));
      int rid = Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(count - 1)));
      return rid >= 0x3000 ? "높음" : rid >= 0x2000 ? "보통" : "낮음";
    } finally {
      if (info != IntPtr.Zero) Marshal.FreeHGlobal(info);
      if (token != IntPtr.Zero) CloseHandle(token);
      CloseHandle(p);
    }
  }

  // 창 하나를 메모리에 찍어 밝기 통계만 낸다. 그림은 어디에도 저장하지 않고 바로 버린다.
  public static string Capture(IntPtr h) {
    uint affinity;
    if (GetWindowDisplayAffinity(h, out affinity) && affinity != 0) return "찍지 않음(창이 화면 캡처를 막음)";
    RECT r; GetWindowRect(h, out r);
    int width = r.Right - r.Left, height = r.Bottom - r.Top;
    if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return "찍지 않음(크기가 이상함)";
    using (var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb)) {
      bool ok;
      using (var g = Graphics.FromImage(bitmap)) {
        IntPtr dc = g.GetHdc();
        try { ok = PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); }
      }
      if (!ok) return "실패(PrintWindow 가 거절)";
      var data = bitmap.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
      long n = 0, dark = 0; double sum = 0, squares = 0;
      try {
        var row = new byte[width * 4];
        for (int y = 0; y < height; y += 4) {
          Marshal.Copy(new IntPtr(data.Scan0.ToInt64() + (long)y * data.Stride), row, 0, row.Length);
          for (int x = 0; x < width; x += 4) {
            double v = 0.114 * row[x * 4] + 0.587 * row[x * 4 + 1] + 0.299 * row[x * 4 + 2];
            n++; sum += v; squares += v * v; if (v < 8) dark++;
          }
        }
      } finally { bitmap.UnlockBits(data); }
      double mean = sum / n, deviation = Math.Sqrt(Math.Max(0, squares / n - mean * mean));
      string verdict = dark > n * 0.98 ? "검음" : deviation < 2 ? "한 가지 색" : "그림 있음";
      return String.Format("{0} (검은 점 {1:0}%, 평균 밝기 {2:0}, 표준편차 {3:0})", verdict, 100.0 * dark / n, mean, deviation);
    }
  }
}
'@

try { Add-Type -TypeDefinition $source -ReferencedAssemblies System.Drawing } catch {
  Write-Output ('Add-Type 이 막혀 조사할 수 없습니다. 언어 모드: ' + $ExecutionContext.SessionState.LanguageMode)
  exit 1
}
[PickleSurvey]::Guard(56000)
$dpiAware = [PickleSurvey]::PerMonitorDpi()

Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, UIAutomationClientsideProviders
$providers = '됨'
# 등록하는 코드는 호출 스택을 훑는데, PowerShell 이 만든 호출이 섞여 있으면 실패한다. 컴파일한 코드의 새 스레드에서 등록해야 창 안의 단추·글 칸이 보인다.
try {
  $references = foreach ($type in @([System.Windows.Automation.AutomationElement], [System.Windows.Automation.ControlType], [UIAutomationClientsideProviders.UIAutomationClientSideProviders])) { $type.Assembly.Location }
  Add-Type -ReferencedAssemblies $references -TypeDefinition @'
public static class PickleProviders {
  public static string Register() {
    string failed = null;
    var thread = new System.Threading.Thread(() => {
      try { System.Windows.Automation.ClientSettings.RegisterClientSideProviders(UIAutomationClientsideProviders.UIAutomationClientSideProviders.ClientSideProviderDescriptionTable); }
      catch (System.Exception e) { failed = e.GetType().Name + " " + (e.TargetSite == null ? "" : e.TargetSite.Name); }
    });
    thread.Start();
    thread.Join();
    return failed;
  }
}
'@
  $failed = [PickleProviders]::Register()
  if ($failed) { $providers = '실패 ' + $failed }
} catch { $providers = '실패 ' + $_.Exception.GetBaseException().GetType().Name }

# PowerShell 7 창에서 부르면 모듈 경로가 섞여 서명 확인 명령을 못 올린다.
try { Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security') } catch { }

$element = [System.Windows.Automation.AutomationElement]
$cache = New-Object System.Windows.Automation.CacheRequest
foreach ($property in @($element::ControlTypeProperty, $element::NameProperty, $element::AutomationIdProperty, $element::IsPasswordProperty, $element::IsInvokePatternAvailableProperty, $element::IsValuePatternAvailableProperty)) { $cache.Add($property) }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker

function Measure-Tree($handle, $seconds) {
  $watch = [Diagnostics.Stopwatch]::StartNew()
  $types = @{}
  $count = 0; $named = 0; $ids = 0; $passwords = 0; $cut = $false
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue($element::FromHandle($handle))
  while ($queue.Count -gt 0 -and -not $cut) {
    $child = $walker.GetFirstChild($queue.Dequeue(), $cache)
    while ($null -ne $child) {
      if ($count -ge $maxElements -or $watch.Elapsed.TotalSeconds -ge $seconds) { $cut = $true; break }
      # 이름은 있는지만 본다. 글 자체는 담지 않는다.
      $type = $child.Cached.ControlType.ProgrammaticName -replace '^ControlType\.', ''
      $hasName = -not [string]::IsNullOrWhiteSpace($child.Cached.Name)
      if (-not $types.ContainsKey($type)) { $types[$type] = @{ count = 0; named = 0; invoke = 0; value = 0 } }
      $row = $types[$type]
      $count++; $row.count++
      if ($hasName) { $named++; $row.named++ }
      if ($child.Cached.AutomationId) { $ids++ }
      if ($child.Cached.IsPassword) { $passwords++ }
      if ($child.GetCachedPropertyValue($element::IsInvokePatternAvailableProperty)) { $row.invoke++ }
      if ($child.GetCachedPropertyValue($element::IsValuePatternAvailableProperty)) { $row.value++ }
      $queue.Enqueue($child)
      $child = $walker.GetNextSibling($child, $cache)
    }
  }
  $ratio = if ($count) { [int](100 * $named / $count) } else { 0 }
  Write-Output ('  요소 {0}개, 이름 있음 {1}개({2}%), AutomationId {3}개, 비밀번호 칸 {4}개, {5:0.0}초{6}' -f $count, $named, $ratio, $ids, $passwords, $watch.Elapsed.TotalSeconds, $(if ($cut) { ', 한도에서 잘림' } else { '' }))
  foreach ($key in ($types.Keys | Sort-Object { -$types[$_].count })) {
    $row = $types[$key]
    Write-Output ('    {0}: {1}개, 이름 {2}, 누르기 {3}, 값 {4}' -f $key, $row.count, $row.named, $row.invoke, $row.value)
  }
}

Write-Output ('피클 화면 조사: 윈도우 {0}, 64비트 {1}, 모니터 배율 인식 {2}, Win32 요소 공급자 {3}' -f [Environment]::OSVersion.Version, [Environment]::Is64BitProcess, $dpiAware, $providers)

$processNames = @{}
foreach ($process in Get-Process) { $processNames[[uint32]$process.Id] = $process.ProcessName }
$windows = [PickleSurvey]::Windows()

foreach ($name in $names) {
  $all = @($windows | Where-Object { $processNames[$_.ProcessId] -eq $name })
  $shown = @($all | Where-Object { -not $_.Cloaked } | Sort-Object { -([long]$_.Width * $_.Height) })
  Write-Output ''
  Write-Output ('[{0}] 창 {1}개, 숨겨졌거나 다른 가상 화면 {2}개' -f $name, $shown.Count, ($all.Count - $shown.Count))
  if ($shown.Count -eq 0) { Write-Output '  볼 창이 없습니다. 창을 띄워 두고 다시 돌려 주세요.' }
  $index = 0
  foreach ($window in ($shown | Select-Object -First $maxWindows)) {
    $index++
    $left = $totalSeconds - $clock.Elapsed.TotalSeconds
    if ($left -le 2) { Write-Output '  시간이 모자라 남은 창은 건너뜁니다.'; break }
    try {
      $path = [PickleSurvey]::ImagePath($window.ProcessId)
      $signature = '모름'
      if ($path) { try { $signature = [string](Get-AuthenticodeSignature -LiteralPath $path).Status } catch { $signature = '모름 ' + $_.Exception.GetType().Name } }
      Write-Output (' 창 {0}: {1}x{2}, {3}dpi, 최소화 {4}, 권한 {5}, 꾸러미 앱 {6}, 서명 {7}' -f $index, $window.Width, $window.Height, [PickleSurvey]::Dpi($window.Handle), $(if ($window.Minimized) { '예' } else { '아니오' }), [PickleSurvey]::Integrity($window.ProcessId), [PickleSurvey]::Packaged($window.ProcessId), $signature)
      if ($window.Minimized) { Write-Output '  찍기: 최소화되어 건너뜀. 창을 펼치고 다시 돌려 주세요.' }
      else { Write-Output ('  찍기: ' + [PickleSurvey]::Capture($window.Handle)) }
      Measure-Tree $window.Handle ([Math]::Min($perWindowSeconds, $left))
    } catch {
      # 오류 글에는 창의 글이 섞일 수 있어 종류만 낸다.
      Write-Output ('  조사 실패: ' + $_.Exception.GetType().Name)
    }
  }
}
Write-Output ''
Write-Output ('끝. {0:0}초' -f $clock.Elapsed.TotalSeconds)
exit 0
