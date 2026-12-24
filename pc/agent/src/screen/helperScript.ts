// 화면 도우미: Windows PowerShell 5.1 안에서 도는 .NET. 표준 입력의 JSON 한 줄이 요청이고 표준 출력의 한 줄이 답이다.
// `$in` 은 띄우는 쪽이 만든 읽개다. 오류는 종류와 정해 둔 말만 낸다(창의 글이 섞이지 않게).
export const HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$out = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object Text.UTF8Encoding $false))
$out.AutoFlush = $true
function Reply($value) { $out.WriteLine((ConvertTo-Json -InputObject $value -Compress -Depth 6)) }

Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes, UIAutomationClientsideProviders
try { Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security') } catch { }

$references = @([System.Windows.Automation.AutomationElement], [System.Windows.Automation.ControlType], [UIAutomationClientsideProviders.UIAutomationClientSideProviders], [System.Drawing.Bitmap]) | ForEach-Object { $_.Assembly.Location }
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class PickleScreen {
  delegate bool EnumProc(IntPtr hwnd, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr h, EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint command);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowDisplayAffinity(IntPtr h, out uint affinity);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder text, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder text, int max);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GetProcessTimes(IntPtr p, out long creation, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p, uint flags, StringBuilder path, ref int size);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetPackageFamilyName(IntPtr p, ref uint length, StringBuilder name);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, int length, out int needed);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthority(IntPtr sid, uint index);
  [DllImport("advapi32.dll")] static extern IntPtr GetSidSubAuthorityCount(IntPtr sid);

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }

  [ComImport, Guid("a5cd92ff-29be-454c-8d04-d82879fb3f1b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IVirtualDesktopManager { [PreserveSig] int IsWindowOnCurrentVirtualDesktop(IntPtr h, out int current); }

  static IVirtualDesktopManager desktops;

  // 등록 코드는 호출 스택을 훑으므로 PowerShell 의 호출이 섞이지 않는 새 스레드에서 부른다.
  public static void Start() {
    SetProcessDpiAwarenessContext(new IntPtr(-4));
    Exception failed = null;
    var thread = new System.Threading.Thread(() => {
      try { System.Windows.Automation.ClientSettings.RegisterClientSideProviders(UIAutomationClientsideProviders.UIAutomationClientSideProviders.ClientSideProviderDescriptionTable); }
      catch (Exception e) { failed = e; }
    });
    thread.Start();
    thread.Join();
    if (failed != null) throw failed;
    try { desktops = (IVirtualDesktopManager)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("aa509086-5ca9-4c25-8f95-589d3c07b48a"))); } catch (Exception) { }
  }

  public class Window {
    public long id; public uint processId; public long processStartedAt; public string title; public string className; public string integrity; public bool minimized; public bool elsewhere; public string path; public string packageFamily; public long ownerId;
  }

  static string ClassName(IntPtr h) { var b = new StringBuilder(256); GetClassName(h, b, b.Capacity); return b.ToString(); }

  static uint Owner(IntPtr h) {
    uint pid; GetWindowThreadProcessId(h, out pid);
    if (ClassName(h) != "ApplicationFrameWindow") return pid;
    // 스토어 앱의 겉창: 안의 CoreWindow 를 가진 프로세스가 프로그램이다.
    uint inner = pid;
    EnumChildWindows(h, delegate(IntPtr child, IntPtr l) {
      uint childPid; GetWindowThreadProcessId(child, out childPid);
      if (childPid != pid && ClassName(child) == "Windows.UI.Core.CoreWindow") { inner = childPid; return false; }
      return true;
    }, IntPtr.Zero);
    return inner;
  }

  static string Integrity(IntPtr process) {
    IntPtr token = IntPtr.Zero, info = IntPtr.Zero;
    try {
      // 알 수 없으면 높음으로 본다(다루지 않는다).
      if (!OpenProcessToken(process, 0x0008, out token)) return "high";
      int needed; GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed);
      info = Marshal.AllocHGlobal(needed);
      if (!GetTokenInformation(token, 25, info, needed, out needed)) return "high";
      IntPtr sid = Marshal.ReadIntPtr(info);
      int rid = Marshal.ReadInt32(GetSidSubAuthority(sid, (uint)(Marshal.ReadByte(GetSidSubAuthorityCount(sid)) - 1)));
      return rid >= 0x3000 ? "high" : rid >= 0x2000 ? "medium" : "low";
    } finally {
      if (info != IntPtr.Zero) Marshal.FreeHGlobal(info);
      if (token != IntPtr.Zero) CloseHandle(token);
    }
  }

  public static List<Window> Windows() {
    var list = new List<Window>();
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h)) return true;
      RECT r; GetWindowRect(h, out r);
      bool minimized = IsIconic(h);
      if (!minimized && (long)(r.Right - r.Left) * (r.Bottom - r.Top) < 10000) return true;
      int cloaked; bool hidden = DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0;
      int current = 1; bool elsewhere = desktops != null && desktops.IsWindowOnCurrentVirtualDesktop(h, out current) == 0 && current == 0;
      if (hidden && !elsewhere) return true;
      var title = new StringBuilder(512); GetWindowText(h, title, title.Capacity);
      var w = new Window { id = h.ToInt64(), title = title.ToString(), className = ClassName(h), minimized = minimized, elsewhere = elsewhere, ownerId = GetWindow(h, 4).ToInt64(), processId = Owner(h) };
      IntPtr p = OpenProcess(0x1000, false, w.processId);
      if (p == IntPtr.Zero) return true;
      try {
        long created, exit, kernel, user;
        if (GetProcessTimes(p, out created, out exit, out kernel, out user)) w.processStartedAt = DateTime.FromFileTimeUtc(created).Ticks / 10000 - 62135596800000L;
        var path = new StringBuilder(1024); int size = path.Capacity;
        if (!QueryFullProcessImageName(p, 0, path, ref size)) return true;
        w.path = path.ToString();
        uint length = 0;
        if (GetPackageFamilyName(p, ref length, null) == 122) { var family = new StringBuilder((int)length); if (GetPackageFamilyName(p, ref length, family) == 0) w.packageFamily = family.ToString(); }
        w.integrity = Integrity(p);
      } finally { CloseHandle(p); }
      list.Add(w);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  public class Shot { public int width; public int height; public int left; public int top; public double scale; public string mediaType; public string data; public string refused; }

  static Shot Refused(string why) { return new Shot { refused = why }; }

  // masked 는 화면 좌표의 [x, y, 너비, 높이] 를 이어 붙인 것.
  public static Shot Capture(long id, int[] masked, int edge, int limit) {
    var h = new IntPtr(id);
    if (!IsWindow(h)) return Refused("gone");
    if (IsIconic(h)) return Refused("minimized");
    uint affinity;
    if (GetWindowDisplayAffinity(h, out affinity) && affinity != 0) return Refused("protected");
    RECT r; GetWindowRect(h, out r);
    int width = r.Right - r.Left, height = r.Bottom - r.Top;
    if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return Refused("blank");
    using (var bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb)) {
      using (var g = Graphics.FromImage(bitmap)) {
        IntPtr dc = g.GetHdc();
        bool ok;
        try { ok = PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); }
        if (!ok || Black(bitmap)) return Refused("blank");
        for (int i = 0; i + 3 < masked.Length; i += 4) g.FillRectangle(Brushes.Black, masked[i] - r.Left, masked[i + 1] - r.Top, masked[i + 2], masked[i + 3]);
      }
      double scale = Math.Min(1.0, (double)edge / Math.Max(width, height));
      using (var small = new Bitmap(Math.Max(1, (int)(width * scale)), Math.Max(1, (int)(height * scale)), PixelFormat.Format24bppRgb)) {
        using (var g = Graphics.FromImage(small)) {
          g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
          g.DrawImage(bitmap, 0, 0, small.Width, small.Height);
        }
        var shot = new Shot { width = small.Width, height = small.Height, left = r.Left, top = r.Top, scale = scale, mediaType = "image/png" };
        shot.data = Encode(small, ImageFormat.Png);
        if (shot.data.Length > limit) { shot.mediaType = "image/jpeg"; shot.data = Encode(small, ImageFormat.Jpeg); }
        return shot;
      }
    }
  }

  static string Encode(Bitmap bitmap, ImageFormat format) {
    using (var stream = new MemoryStream()) { bitmap.Save(stream, format); return Convert.ToBase64String(stream.ToArray()); }
  }

  static bool Black(Bitmap bitmap) {
    for (int y = 0; y < bitmap.Height; y += 8)
      for (int x = 0; x < bitmap.Width; x += 8) {
        var c = bitmap.GetPixel(x, y);
        if (c.R > 8 || c.G > 8 || c.B > 8) return false;
      }
    return true;
  }
}
'@
[PickleScreen]::Start()

$ae = [System.Windows.Automation.AutomationElement]
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$cache = New-Object System.Windows.Automation.CacheRequest
foreach ($name in 'ControlType', 'Name', 'AutomationId', 'HelpText', 'IsPassword', 'IsEnabled', 'HasKeyboardFocus', 'BoundingRectangle', 'IsInvokePatternAvailable', 'IsSelectionItemPatternAvailable', 'IsTogglePatternAvailable', 'IsExpandCollapsePatternAvailable', 'IsValuePatternAvailable', 'IsTextPatternAvailable') {
  $cache.Add($ae.GetField($name + 'Property').GetValue($null))
}
$facts = @{}
$refs = @{}

# 서명 확인은 느려 프로세스(ID 와 시작 시각)마다 한 번만 한다.
function Program-Facts($window) {
  $key = '{0}/{1}' -f $window.processId, $window.processStartedAt
  if ($facts.ContainsKey($key)) { return $facts[$key] }
  $file = [IO.Path]::GetFileNameWithoutExtension($window.path)
  $fact = @{ path = $window.path; processName = $file; name = $file; signature = 'none' }
  try {
    $version = [Diagnostics.FileVersionInfo]::GetVersionInfo($window.path)
    if ($version.FileDescription) { $fact.name = $version.FileDescription }
    if ($version.OriginalFilename) { $fact.originalName = $version.OriginalFilename }
  } catch { }
  try {
    $signature = Get-AuthenticodeSignature -LiteralPath $window.path
    if ([string]$signature.Status -eq 'Valid') { $fact.signature = 'valid'; $fact.signer = $signature.SignerCertificate.Subject }
    elseif ([string]$signature.Status -ne 'NotSigned') { $fact.signature = 'invalid' }
  } catch { $fact.signature = 'invalid' }
  if ($window.packageFamily) { $fact.packageFamily = $window.packageFamily }
  if ($fact.signature -ne 'valid' -and -not $window.packageFamily) { try { $fact.sha256 = (Get-FileHash -LiteralPath $window.path -Algorithm SHA256).Hash.ToLowerInvariant() } catch { } }
  $facts[$key] = $fact
  return $fact
}

function Rect-Of($rect) {
  if ($rect.IsEmpty -or [double]::IsInfinity($rect.Width)) { return @(0, 0, 0, 0) }
  return @([int][Math]::Floor($rect.X), [int][Math]::Floor($rect.Y), [int][Math]::Ceiling($rect.Width), [int][Math]::Ceiling($rect.Height))
}

function Read-Tree($id) {
  $refs.Clear()
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $list = New-Object Collections.ArrayList
  $stack = New-Object Collections.Stack
  $scope = $cache.Activate()
  try {
    $stack.Push(@($ae::FromHandle([IntPtr][long]$id), 0))
    while ($stack.Count -gt 0 -and $list.Count -lt 1500 -and $clock.Elapsed.TotalSeconds -lt 8) {
      $node, $depth = $stack.Pop()
      try {
        $c = $node.Cached
        $ref = 'e' + ($list.Count + 1)
        $refs[$ref] = $node
        $item = @{ ref = $ref; type = $c.ControlType.ProgrammaticName.Replace('ControlType.', ''); name = $(if ($c.IsPassword) { '' } else { [string]$c.Name }); depth = $depth; rect = @(Rect-Of $c.BoundingRectangle); enabled = $c.IsEnabled; pressable = $false }
        if ($c.AutomationId) { $item.automationId = $c.AutomationId }
        if ($c.HelpText -and -not $c.IsPassword) { $item.help = $c.HelpText }
        if ($c.HasKeyboardFocus) { $item.focused = $true }
        foreach ($pattern in 'Invoke', 'SelectionItem', 'Toggle', 'ExpandCollapse') {
          if ($node.GetCachedPropertyValue($ae.GetField("Is$($pattern)PatternAvailableProperty").GetValue($null))) { $item.pressable = $true }
        }
        $current = $null
        if ($c.IsPassword) { $item.password = $true }
        elseif ($node.GetCachedPropertyValue($ae::IsValuePatternAvailableProperty) -and $node.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$current)) { $item.value = [string]$current.Current.Value }
        elseif (($item.type -eq 'Document' -or $item.type -eq 'Edit') -and $node.GetCachedPropertyValue($ae::IsTextPatternAvailableProperty) -and $node.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$current)) { $item.value = [string]$current.DocumentRange.GetText(20000) }
        if ($item.value -and $item.value.Length -gt 20000) { $item.value = $item.value.Substring(0, 20000) }
        if ($node.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$current) -and $current.Current.IsSelected) { $item.selected = $true }
        [void]$list.Add($item)
        $children = New-Object Collections.ArrayList
        $child = $walker.GetFirstChild($node, $cache)
        while ($child -and $children.Count -lt 1500) { [void]$children.Add($child); $child = $walker.GetNextSibling($child, $cache) }
        for ($i = $children.Count - 1; $i -ge 0; $i--) { $stack.Push(@($children[$i], ($depth + 1))) }
      } catch [System.Windows.Automation.ElementNotAvailableException] { }
    }
  } finally { $scope.Dispose() }
  return , $list.ToArray()
}

# 그림의 비밀번호 칸은 요소 목록과 따로, 찍기 직전에 창 전체에서 찾는다.
function Password-Rects($id) {
  $condition = New-Object System.Windows.Automation.PropertyCondition($ae::IsPasswordProperty, $true)
  foreach ($element in $ae::FromHandle([IntPtr][long]$id).FindAll([System.Windows.Automation.TreeScope]::Descendants, $condition)) {
    $rect = Rect-Of $element.Current.BoundingRectangle
    if ($rect[2] -gt 0) { $rect } elseif (-not $element.Current.IsOffscreen) { throw 'unmaskable' }
  }
}

Reply @{ ready = $true }
while ($null -ne ($line = $in.ReadLine())) {
  $request = $null
  try {
    $request = ConvertFrom-Json -InputObject $line
    if ($request.op -eq 'windows') {
      $result = @(foreach ($w in [PickleScreen]::Windows()) {
          @{ id = $w.id; processId = $w.processId; processStartedAt = $w.processStartedAt; title = $w.title; className = $w.className; integrity = $w.integrity; minimized = $w.minimized; elsewhere = $w.elsewhere; ownerId = $w.ownerId; program = (Program-Facts $w) }
        })
    } elseif ($request.op -eq 'tree') {
      $result = Read-Tree $request.window
    } elseif ($request.op -eq 'capture') {
      $masked = [int[]]@(@($request.masked | ForEach-Object { $_ }) + @(Password-Rects $request.window | ForEach-Object { $_ }))
      $result = [PickleScreen]::Capture($request.window, $masked, $request.edge, $request.limit)
    } else { throw 'unknown op' }
    Reply @{ id = $request.id; result = $result }
  } catch {
    $why = if ($_.Exception.Message -eq 'unmaskable') { 'unmaskable' } else { $_.Exception.GetBaseException().GetType().Name }
    Reply @{ id = $request.id; error = $why }
  }
}
`;
