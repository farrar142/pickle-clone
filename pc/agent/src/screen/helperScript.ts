// 화면 도우미: Windows PowerShell 5.1 안에서 도는 .NET. 표준 입력의 JSON 한 줄이 요청이고 표준 출력의 한 줄이 답이다.
// `$in` 은 띄우는 쪽이 만든 읽개다. 오류는 종류와 정해 둔 말만 낸다(창의 글이 섞이지 않게).
export const HELPER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$writer = New-Object IO.StreamWriter([Console]::OpenStandardOutput(), (New-Object Text.UTF8Encoding $false))
$writer.AutoFlush = $true
# 입력을 지켜보는 스레드도 같은 출력에 쓴다.
$out = [IO.TextWriter]::Synchronized($writer)
function Reply($value) { $out.WriteLine((ConvertTo-Json -InputObject $value -Compress -Depth 6)) }

Add-Type -AssemblyName System.Drawing, UIAutomationClient, UIAutomationTypes, UIAutomationClientsideProviders
try { Import-Module (Join-Path $PSHOME 'Modules\Microsoft.PowerShell.Security') } catch { }

Add-Type -AssemblyName System.Windows.Forms
$references = @([System.Windows.Forms.Form], [System.Windows.Automation.AutomationElement], [System.Windows.Automation.ControlType], [UIAutomationClientsideProviders.UIAutomationClientSideProviders], [System.Drawing.Bitmap]) | ForEach-Object { $_.Assembly.Location }
Add-Type -ReferencedAssemblies $references -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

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

  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int command);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint from, uint to, bool attach);
  [DllImport("user32.dll")] static extern uint SendInput(uint count, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
  [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr desktop);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetUserObjectInformation(IntPtr h, int index, StringBuilder info, int length, out int needed);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();

  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int dx, dy; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mouse; [FieldOffset(0)] public KEYBDINPUT key; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint type; public INPUTUNION u; }

  // 우리가 넣은 입력의 표시. 사용자 입력과 가른다.
  static readonly IntPtr Mark = new IntPtr(0x5049434B);

  static INPUT Key(ushort vk, ushort scan, uint flags) {
    var input = new INPUT { type = 1 };
    input.u.key = new KEYBDINPUT { vk = vk, scan = scan, flags = flags, extra = Mark };
    return input;
  }

  delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SetWindowsHookEx(int id, HookProc proc, IntPtr module, uint thread);
  [DllImport("user32.dll")] static extern IntPtr CallNextHookEx(IntPtr hook, int code, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr SetTimer(IntPtr h, IntPtr id, uint ms, IntPtr proc);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG message, IntPtr h, uint min, uint max);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT point);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr GetModuleHandle(string name);
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr hwnd; public uint message; public IntPtr w, l; public uint time; public POINT point; }
  [StructLayout(LayoutKind.Sequential)] struct KEYHOOK { public uint vk, scan, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEHOOK { public POINT point; public uint data, flags, time; public IntPtr extra; }

  static TextWriter events;
  static HookProc keyboard, mouse;
  static long userAt = -1, toldAt = -1000, movedSince;
  static double moved;
  static POINT last;
  static volatile int probes;
  // 눌린 채인 키와 마지막 누름 이벤트의 때.
  static readonly Dictionary<int, long> held = new Dictionary<int, long>();

  // 한/영·한자 같은 IME 전환 키는 뗌이 오지 않아 눌림으로 남는다. 누른 순간만 입력이다.
  static bool Toggle(int vk) { return (vk >= 0x15 && vk <= 0x1A) || (vk >= 0x1C && vk <= 0x1F) || vk == 0xE5; }

  static bool Down(int vk) { return (GetAsyncKeyState(vk) & 0x8000) != 0; }

  // Shift·Ctrl·Alt·Win 을 누른 채 넣으면 글과 키가 섞인다. 누르고 있으면 입력으로 친다.
  public static bool Modifier() {
    if (!(Down(0x10) || Down(0x11) || Down(0x12) || Down(0x5B) || Down(0x5C))) return false;
    if (events != null) User();
    return true;
  }

  public static long Now() { return Environment.TickCount & int.MaxValue; }
  public static bool UserSince(long at) { return System.Threading.Interlocked.Read(ref userAt) >= at; }

  static void User() {
    long now = Now();
    System.Threading.Interlocked.Exchange(ref userAt, now);
    if (now - toldAt < 100) return;
    toldAt = now;
    events.WriteLine("{\"event\":\"input\"}");
  }

  static IntPtr Keyboard(int code, IntPtr w, IntPtr l) {
    if (code >= 0) {
      var key = (KEYHOOK)Marshal.PtrToStructure(l, typeof(KEYHOOK));
      if (key.extra == Mark) { if (key.vk == 0xE8) probes++; }
      else {
        int vk = (int)key.vk;
        if ((key.flags & 0x80) != 0) held.Remove(vk); else if (!Toggle(vk)) held[vk] = Now();
        User();
      }
    }
    return CallNextHookEx(IntPtr.Zero, code, w, l);
  }

  static IntPtr Mouse(int code, IntPtr w, IntPtr l) {
    if (code >= 0) {
      var m = (MOUSEHOOK)Marshal.PtrToStructure(l, typeof(MOUSEHOOK));
      int message = w.ToInt32();
      if (m.extra != Mark) {
        if (message == 0x200) {
          // 1초에 모두 8px 넘게 움직이면 사용자다.
          if (Now() - movedSince > 1000) { movedSince = Now(); moved = 0; }
          double dx = m.point.x - last.x, dy = m.point.y - last.y;
          moved += Math.Sqrt(dx * dx + dy * dy);
          if (moved > 8) User();
        } else User();
      }
      last = m.point;
    }
    return CallNextHookEx(IntPtr.Zero, code, w, l);
  }

  // 훅은 메시지를 도는 전용 스레드에 둔다. 0.5초마다 잠금·UAC 와 눌린 채인 키를 본다.
  public static bool Watch(TextWriter writer) {
    if (events != null) return true;
    events = writer;
    var installed = new System.Threading.ManualResetEvent(false);
    bool ok = false;
    var thread = new System.Threading.Thread(() => {
      keyboard = Keyboard; mouse = Mouse;
      GetCursorPos(out last);
      var module = GetModuleHandle(null);
      ok = SetWindowsHookEx(13, keyboard, module, 0) != IntPtr.Zero && SetWindowsHookEx(14, mouse, module, 0) != IntPtr.Zero;
      SetTimer(IntPtr.Zero, IntPtr.Zero, 500, IntPtr.Zero);
      installed.Set();
      bool available = true;
      MSG message;
      while (GetMessage(out message, IntPtr.Zero, 0, 0) > 0) {
        if (message.message != 0x113) continue;
        bool now = Desktop();
        if (now != available) {
          available = now;
          held.Clear();
          events.WriteLine("{\"event\":\"desktop\",\"available\":" + (now ? "true" : "false") + "}");
        }
        // 정말 누르고 있으면 자동 반복이 온다. 2초 동안 새 이벤트가 없으면 뗌을 잃은 것이다.
        foreach (var vk in new List<int>(held.Keys)) if (!Down(vk) || Now() - held[vk] > 2000) held.Remove(vk);
        if (held.Count > 0) User();
      }
    });
    thread.IsBackground = true;
    thread.Start();
    installed.WaitOne(5000);
    return ok;
  }

  // 윈도우는 늦은 훅을 조용히 뺀다. 아무 일도 하지 않는 표식 키가 보이는지 확인한다.
  public static bool Hooked() {
    if (events == null) return true;
    int before = probes;
    SendInput(1, new[] { Key(0xE8, 0, 2) }, Marshal.SizeOf(typeof(INPUT)));
    for (int i = 0; i < 50 && probes == before; i++) System.Threading.Thread.Sleep(10);
    return probes != before;
  }

  public static bool Desktop() {
    IntPtr desktop = OpenInputDesktop(0, false, 0x0001);
    if (desktop == IntPtr.Zero) return false;
    try {
      var name = new StringBuilder(64); int needed;
      return GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed) && name.ToString() == "Default";
    } finally { CloseDesktop(desktop); }
  }

  // 앞 창의 나무에 딸려 나오는 다른 창(연 대화상자, 다른 프로그램의 창)인가. 같은 프로세스의 메뉴·팝업은 아니다.
  public static bool Foreign(long id, long child) {
    var root = GetAncestor(new IntPtr(child), 2);
    if (root == IntPtr.Zero || root == new IntPtr(id)) return false;
    uint own, other; GetWindowThreadProcessId(new IntPtr(id), out own); GetWindowThreadProcessId(root, out other);
    return own != other || ClassName(root) == "#32770";
  }

  public static bool InFront(long id) { return GetForegroundWindow() == new IntPtr(id); }

  public static bool Front(long id) {
    var h = new IntPtr(id);
    if (IsIconic(h)) ShowWindow(h, 9);
    if (GetForegroundWindow() == h) return true;
    // 다른 프로세스의 창은 윈도우가 거절할 수 있어 앞 창의 입력 줄에 잠깐 붙는다.
    uint pid; uint front = GetWindowThreadProcessId(GetForegroundWindow(), out pid), own = GetCurrentThreadId();
    bool attached = front != 0 && front != own && AttachThreadInput(own, front, true);
    try { SetForegroundWindow(h); } finally { if (attached) AttachThreadInput(own, front, false); }
    for (int i = 0; i < 20 && GetForegroundWindow() != h; i++) System.Threading.Thread.Sleep(10);
    return GetForegroundWindow() == h;
  }

  public static bool Text(string text) {
    var inputs = new List<INPUT>();
    foreach (char c in text) {
      if (c == '\n') { inputs.Add(Key(0x0D, 0, 0)); inputs.Add(Key(0x0D, 0, 2)); }
      else { inputs.Add(Key(0, c, 4)); inputs.Add(Key(0, c, 6)); }
    }
    return SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(INPUT))) == inputs.Count;
  }

  public static bool Chord(ushort[] keys) {
    var inputs = new List<INPUT>();
    // 방향·이동·Delete 는 확장 키다.
    Func<ushort, uint> extended = k => (k >= 0x21 && k <= 0x28) || k == 0x2E ? 1u : 0u;
    foreach (var k in keys) inputs.Add(Key(k, 0, extended(k)));
    for (int i = keys.Length - 1; i >= 0; i--) inputs.Add(Key(keys[i], 0, 2 | extended(keys[i])));
    return SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(INPUT))) == inputs.Count;
  }

  // 대화상자를 여는 단추는 누름이 창이 닫힐 때까지 안 돌아올 수 있다.
  public static string Press(System.Windows.Automation.AutomationElement element) {
    string result = "unsupported";
    var thread = new System.Threading.Thread(() => {
      try {
        object pattern;
        if (element.TryGetCurrentPattern(System.Windows.Automation.InvokePattern.Pattern, out pattern)) ((System.Windows.Automation.InvokePattern)pattern).Invoke();
        else if (element.TryGetCurrentPattern(System.Windows.Automation.SelectionItemPattern.Pattern, out pattern)) ((System.Windows.Automation.SelectionItemPattern)pattern).Select();
        else if (element.TryGetCurrentPattern(System.Windows.Automation.TogglePattern.Pattern, out pattern)) ((System.Windows.Automation.TogglePattern)pattern).Toggle();
        else if (element.TryGetCurrentPattern(System.Windows.Automation.ExpandCollapsePattern.Pattern, out pattern)) {
          var expand = (System.Windows.Automation.ExpandCollapsePattern)pattern;
          if (expand.Current.ExpandCollapseState == System.Windows.Automation.ExpandCollapseState.Expanded) expand.Collapse(); else expand.Expand();
        } else return;
        result = "done";
      } catch (System.Windows.Automation.ElementNotEnabledException) { result = "disabled"; }
      catch (Exception) { result = "unknown"; }
    });
    thread.IsBackground = true;
    thread.Start();
    return thread.Join(5000) ? result : "unknown";
  }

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
      // 우리 알림 띠.
      uint owner; GetWindowThreadProcessId(h, out owner);
      if (owner == System.Diagnostics.Process.GetCurrentProcess().Id) return true;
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

  public class Shot { public int width; public int height; public int left; public int top; public double scale; public int id; public string mediaType; public string data; public string refused; }

  static Shot Refused(string why) { return new Shot { refused = why }; }

  // 좌표 누르기가 견줄 그림(가리기 전). 도우미 밖으로 나가지 않는다.
  class Kept { public int id; public long window; public RECT rect; public Bitmap pixels; }
  static readonly List<Kept> kept = new List<Kept>();
  // 다시 뜬 도우미의 번호가 앞 도우미의 번호와 겹치지 않게 아무 데서나 센다.
  static int shots = new Random().Next(1000, 1000000000);

  static Bitmap Snap(IntPtr h, int width, int height) {
    var bitmap = new Bitmap(width, height, PixelFormat.Format24bppRgb);
    using (var g = Graphics.FromImage(bitmap)) {
      IntPtr dc = g.GetHdc();
      bool ok;
      try { ok = PrintWindow(h, dc, 2); } finally { g.ReleaseHdc(dc); }
      if (!ok) { bitmap.Dispose(); return null; }
    }
    return bitmap;
  }

  // 그 그림을 찍은 뒤 창 자리와 점 둘레 12px 이 그대로인가.
  public static bool Unchanged(long id, int capture, int x, int y) {
    var then = kept.Find(k => k.id == capture && k.window == id);
    if (then == null) return false;
    var h = new IntPtr(id);
    RECT r; if (!GetWindowRect(h, out r)) return false;
    if (r.Left != then.rect.Left || r.Top != then.rect.Top || r.Right != then.rect.Right || r.Bottom != then.rect.Bottom) return false;
    int px = x - r.Left, py = y - r.Top;
    if (px < 0 || py < 0 || px >= then.pixels.Width || py >= then.pixels.Height) return false;
    using (var now = Snap(h, then.pixels.Width, then.pixels.Height)) {
      if (now == null) return false;
      for (int row = Math.Max(0, py - 12); row < Math.Min(now.Height, py + 12); row++)
        for (int column = Math.Max(0, px - 12); column < Math.Min(now.Width, px + 12); column++)
          if (now.GetPixel(column, row) != then.pixels.GetPixel(column, row)) return false;
    }
    return true;
  }

  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromPoint(POINT point, uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);

  static INPUT MouseInput(int x, int y, uint flags, int data) {
    var input = new INPUT { type = 0 };
    input.u.mouse = new MOUSEINPUT { dx = x, dy = y, data = unchecked((uint)data), flags = flags, extra = Mark };
    return input;
  }

  // 가상 화면 전체를 0~65535 로 놓은 좌표.
  static bool Pointer(int x, int y, uint[] flags, int data) {
    int left = GetSystemMetrics(76), top = GetSystemMetrics(77), width = GetSystemMetrics(78), height = GetSystemMetrics(79);
    int ax = (int)(((long)(x - left) * 65536 + 32768) / width), ay = (int)(((long)(y - top) * 65536 + 32768) / height);
    var inputs = new List<INPUT> { MouseInput(ax, ay, 0x8000 | 0x4000 | 0x0001, 0) };
    foreach (var f in flags) inputs.Add(MouseInput(ax, ay, f | 0x8000 | 0x4000, data));
    return SendInput((uint)inputs.Count, inputs.ToArray(), Marshal.SizeOf(typeof(INPUT))) == inputs.Count;
  }

  // 넣기 전에 그 점이 모니터 안이고 맨 위가 대상 창인지 본다. 아니면 까닭.
  static string Aim(long id, int x, int y) {
    var point = new POINT { x = x, y = y };
    if (MonitorFromPoint(point, 0) == IntPtr.Zero) return "unsupported";
    if (!Front(id)) return "background";
    return GetAncestor(WindowFromPoint(point), 2) == new IntPtr(id) ? null : "background";
  }

  public static string Click(long id, int x, int y, int count) {
    var why = Aim(id, x, y);
    if (why != null) return why;
    var buttons = count == 2 ? new uint[] { 2, 4, 2, 4 } : new uint[] { 2, 4 };
    return Pointer(x, y, buttons, 0) ? null : "background";
  }

  public static string Wheel(long id, int x, int y, int amount) {
    var why = Aim(id, x, y);
    if (why != null) return why;
    return Pointer(x, y, new uint[] { 0x0800 }, -amount * 120) ? null : "background";
  }

  // 「피클이 ○○ 창을 다루는 중」 띠. 글은 클릭이 지나가고 「멈추기」만 눌린다. 둘 다 창을 뺏지 않고 그림에 안 들어간다.
  class Strip : Form {
    public int extra;
    protected override bool ShowWithoutActivation { get { return true; } }
    protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= extra; return p; } }
  }

  [DllImport("user32.dll")] static extern bool SetWindowDisplayAffinity(IntPtr h, uint affinity);
  static Strip words, halt;
  static Label caption;

  static Strip Band(int extra, Control content, Size size) {
    var form = new Strip { extra = 0x08000000 | 0x80 | extra, FormBorderStyle = FormBorderStyle.None, TopMost = true, ShowInTaskbar = false, StartPosition = FormStartPosition.Manual, ClientSize = size, BackColor = Color.FromArgb(32, 32, 32) };
    content.Dock = DockStyle.Fill;
    form.Controls.Add(content);
    SetWindowDisplayAffinity(form.Handle, 0x11);
    return form;
  }

  public static void Banner(string program, bool waiting, TextWriter writer) {
    if (words == null) {
      if (program == null) return;
      var ready = new System.Threading.ManualResetEvent(false);
      var thread = new System.Threading.Thread(() => {
        caption = new Label { ForeColor = Color.White, TextAlign = ContentAlignment.MiddleCenter, AutoEllipsis = true };
        words = Band(0x20 | 0x80000, caption, new Size(360, 28));
        words.Opacity = 0.9;
        var button = new Button { Text = "멈추기", ForeColor = Color.White, FlatStyle = FlatStyle.Flat };
        button.Click += (sender, e) => writer.WriteLine("{\"event\":\"stop\"}");
        halt = Band(0, button, new Size(70, 28));
        var area = Screen.PrimaryScreen.WorkingArea;
        words.Location = new Point(area.Left + (area.Width - 430) / 2, area.Top + 4);
        halt.Location = new Point(words.Left + 360, words.Top);
        ready.Set();
        Application.Run();
      });
      thread.IsBackground = true;
      thread.SetApartmentState(System.Threading.ApartmentState.STA);
      thread.Start();
      ready.WaitOne();
    }
    words.BeginInvoke((Action)(() => {
      if (program == null) { words.Hide(); halt.Hide(); return; }
      caption.Text = waiting ? "마우스와 키보드에서 3초 동안 손을 떼면 이어 해요" : "피클이 " + program + " 창을 다루는 중";
      words.Show(); halt.Show();
    }));
  }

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
    using (var bitmap = Snap(h, width, height)) {
      if (bitmap == null || Black(bitmap)) return Refused("blank");
      var keep = new Kept { id = ++shots, window = id, rect = r, pixels = (Bitmap)bitmap.Clone() };
      kept.Add(keep);
      if (kept.Count > 4) { kept[0].pixels.Dispose(); kept.RemoveAt(0); }
      using (var g = Graphics.FromImage(bitmap)) {
        for (int i = 0; i + 3 < masked.Length; i += 4) g.FillRectangle(Brushes.Black, masked[i] - r.Left, masked[i + 1] - r.Top, masked[i + 2], masked[i + 3]);
      }
      double scale = Math.Min(1.0, (double)edge / Math.Max(width, height));
      using (var small = new Bitmap(Math.Max(1, (int)(width * scale)), Math.Max(1, (int)(height * scale)), PixelFormat.Format24bppRgb)) {
        using (var g = Graphics.FromImage(small)) {
          g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
          g.DrawImage(bitmap, 0, 0, small.Width, small.Height);
        }
        var shot = new Shot { id = keep.id, width = small.Width, height = small.Height, left = r.Left, top = r.Top, scale = scale, mediaType = "image/png" };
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
foreach ($name in 'ControlType', 'Name', 'AutomationId', 'HelpText', 'IsPassword', 'IsEnabled', 'HasKeyboardFocus', 'BoundingRectangle', 'IsInvokePatternAvailable', 'IsSelectionItemPatternAvailable', 'IsTogglePatternAvailable', 'IsExpandCollapsePatternAvailable', 'IsValuePatternAvailable', 'IsTextPatternAvailable', 'NativeWindowHandle') {
  $cache.Add($ae.GetField($name + 'Property').GetValue($null))
}
$facts = @{}
$refs = @{}
$script:readWindow = 0
# 같은 창의 같은 자리는 다시 읽어도 같은 번호다. 모델이 본 번호가 다른 자리를 가리키지 않게.
$ids = @{}
$script:idsWindow = 0
# 다시 뜬 도우미가 앞의 번호를 다른 자리에 다시 쓰지 않게.
$script:lastRef = Get-Random -Minimum 1000 -Maximum 1000000
$keys = @{ 'Enter' = 0x0D; 'Ctrl+Enter' = 0x11, 0x0D; 'Alt+S' = 0x12, 0x53; 'Tab' = 0x09; 'Shift+Tab' = 0x10, 0x09; 'Escape' = 0x1B; 'Up' = 0x26; 'Down' = 0x28; 'Left' = 0x25; 'Right' = 0x27; 'PageUp' = 0x21; 'PageDown' = 0x22; 'Home' = 0x24; 'End' = 0x23; 'Backspace' = 0x08; 'Delete' = 0x2E; 'Ctrl+F' = 0x11, 0x46; 'Ctrl+S' = 0x11, 0x53 }
# 글 칸은 적으면 이름이 바뀔 수 있어 이름을 견주지 않는다.
$holdsText = 'Edit', 'Document', 'ComboBox'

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
  $script:readWindow = $id
  if ($script:idsWindow -ne $id) { $ids.Clear(); $script:idsWindow = $id }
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
        $runtime = $node.GetRuntimeId() -join '.'
        $ref = $ids[$runtime]
        if (-not $ref -or $refs.ContainsKey($ref)) { $script:lastRef++; $ref = 'e' + $script:lastRef; $ids[$runtime] = $ref }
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
        if (-not $c.IsPassword -and ($item.type -eq 'Edit' -or $item.type -eq 'Document' -or $item.type -eq 'ComboBox') -and $node.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$current)) {
          foreach ($range in $current.GetSelection()) { if ($range.GetText(1)) { $item.selectedText = $true } }
        }
        if ($node.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$current) -and $current.Current.IsSelected) { $item.selected = $true }
        $refs[$ref] = @{ node = $node; type = $item.type; name = $item.name; runtime = $runtime }
        [void]$list.Add($item)
        $children = New-Object Collections.ArrayList
        $child = $walker.GetFirstChild($node, $cache)
        while ($child -and $children.Count -lt 1500) {
          $handle = $child.Cached.NativeWindowHandle
          if (-not $handle -or -not [PickleScreen]::Foreign($id, $handle)) { [void]$children.Add($child) }
          $child = $walker.GetNextSibling($child, $cache)
        }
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

# 마지막으로 읽은 자리가 그대로인지 누르기 직전에 다시 본다.
function Same-Element($window, $ref) {
  $seen = $refs[$ref]
  if (-not $seen -or $script:readWindow -ne $window) { return $null }
  try {
    $now = $seen.node.Current
    if (($seen.node.GetRuntimeId() -join '.') -ne $seen.runtime) { return $null }
    if ($now.ControlType.ProgrammaticName.Replace('ControlType.', '') -ne $seen.type) { return $null }
    if ($holdsText -notcontains $seen.type -and -not $now.IsPassword -and [string]$now.Name -cne $seen.name) { return $null }
    return $seen
  } catch [System.Windows.Automation.ElementNotAvailableException] { return $null }
}

function Focused($seen) {
  try { return ($ae::FocusedElement.GetRuntimeId() -join '.') -eq $seen.runtime } catch { return $false }
}

# 요청을 받은 뒤 자리를 확인하는 사이에 사용자가 만졌거나 잠겼으면 하지 않는다.
function Halted($since) {
  if ([PickleScreen]::UserSince($since) -or [PickleScreen]::Modifier()) { return 'user' }
  if (-not [PickleScreen]::Desktop()) { return 'locked' }
}

function Press-Ref($request) {
  $since = [PickleScreen]::Now()
  $seen = Same-Element $request.window $request.ref
  if (-not $seen) { return @{ why = 'stale' } }
  if (-not $seen.node.Current.IsEnabled) { return @{ why = 'disabled' } }
  $halt = Halted $since
  if ($halt) { return @{ why = $halt } }
  $pressed = [PickleScreen]::Press($seen.node)
  if ($pressed -eq 'unknown') { return @{ unknown = $true } }
  if ($pressed -ne 'done') { return @{ why = $pressed } }
  return @{}
}

function Type-Ref($request) {
  $seen = Same-Element $request.window $request.ref
  if (-not $seen) { return @{ why = 'stale' } }
  $current = $seen.node.Current
  if (-not $current.IsEnabled) { return @{ why = 'disabled' } }
  if ($current.IsPassword) { return @{ why = 'unsupported' } }
  $text = [string]$request.text
  $value = $null
  $hasValue = $seen.node.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$value)
  # 빈 칸과 전부 바꾸기는 값 넣기 패턴으로, 그 밖에는 키 입력으로.
  if ($hasValue -and -not $value.Current.IsReadOnly -and ($request.mode -eq 'replace' -or -not $value.Current.Value)) {
    $value.SetValue($text.Replace("$([char]10)", "$([char]13)$([char]10)"))
    return @{ typed = $text.Length }
  }
  if (-not [PickleScreen]::Front($request.window)) { return @{ why = 'background' } }
  if (-not (Focused $seen)) { $seen.node.SetFocus() }
  if (-not (Focused $seen)) { return @{ why = 'background' } }
  if ($request.mode -eq 'replace') {
    $range = $null
    if (-not $seen.node.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$range)) { return @{ why = 'unsupported' } }
    $range.DocumentRange.Select()
  }
  $typed = 0
  $since = [PickleScreen]::Now()
  while ($typed -lt $text.Length) {
    if ([PickleScreen]::UserSince($since) -or [PickleScreen]::Modifier()) { return @{ typed = $typed; why = 'user' } }
    if (-not [PickleScreen]::Desktop()) { return @{ typed = $typed; why = 'locked' } }
    if (-not [PickleScreen]::InFront($request.window) -or -not (Focused $seen)) { return @{ typed = $typed; why = 'background' } }
    $length = [Math]::Min(50, $text.Length - $typed)
    # 두 코드 단위로 된 글자를 가르지 않는다.
    if ([char]::IsHighSurrogate($text[$typed + $length - 1])) { $length++ }
    if (-not [PickleScreen]::Text($text.Substring($typed, $length))) { return @{ typed = $typed; why = 'background' } }
    $typed += $length
  }
  return @{ typed = $typed }
}

function Send-Key($request) {
  $codes = $keys[[string]$request.key]
  if ($null -eq $codes) { return @{ why = 'unsupported' } }
  $since = [PickleScreen]::Now()
  if (-not [PickleScreen]::Front($request.window)) { return @{ why = 'background' } }
  $halt = Halted $since
  if ($halt) { return @{ why = $halt } }
  if (-not [PickleScreen]::Chord([uint16[]]@($codes))) { return @{ why = 'background' } }
  return @{}
}

# 좌표 누르기. 그림을 찍은 뒤 달라졌으면 누르지 않는다.
function Click-Point($request) {
  $since = [PickleScreen]::Now()
  if (-not [PickleScreen]::Unchanged($request.window, $request.capture, $request.x, $request.y)) { return @{ why = 'stale' } }
  $halt = Halted $since
  if ($halt) { return @{ why = $halt } }
  $why = [PickleScreen]::Click($request.window, $request.x, $request.y, $request.count)
  if ($why) { return @{ why = $why } }
  return @{}
}

function Scroll-At($request) {
  if ($request.ref) {
    $seen = Same-Element $request.window $request.ref
    if (-not $seen) { return @{ why = 'stale' } }
    $rect = $seen.node.Current.BoundingRectangle
    if ($rect.IsEmpty) { return @{ why = 'unsupported' } }
    $x = [int]($rect.X + $rect.Width / 2); $y = [int]($rect.Y + $rect.Height / 2)
  } else {
    if (-not [PickleScreen]::Unchanged($request.window, $request.capture, $request.x, $request.y)) { return @{ why = 'stale' } }
    $x = $request.x; $y = $request.y
  }
  $why = [PickleScreen]::Wheel($request.window, $x, $y, $request.amount)
  if ($why) { return @{ why = $why } }
  return @{}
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
    } elseif ($request.op -eq 'watch') {
      $result = @{ ok = [PickleScreen]::Watch($out) }
    } elseif ($request.op -eq 'banner') {
      # PowerShell 은 $null 을 빈 글로 바꿔 넘긴다.
      $program = if ($request.program) { [string]$request.program } else { [NullString]::Value }
      [PickleScreen]::Banner($program, [bool]$request.waiting, $out)
      $result = @{}
    } elseif ('tree', 'capture' -ccontains $request.op -and -not [PickleScreen]::Desktop()) {
      # 잠긴 동안에는 읽지도 찍지도 않는다.
      $result = @{ why = 'locked' }
    } elseif ($request.op -eq 'tree') {
      $result = Read-Tree $request.window
    } elseif ($request.op -eq 'capture') {
      $masked = [int[]]@(@($request.masked | ForEach-Object { $_ }) + @(Password-Rects $request.window | ForEach-Object { $_ }))
      $result = [PickleScreen]::Capture($request.window, $masked, $request.edge, $request.limit)
    } elseif ($request.op -eq 'restore') {
      $result = if ([PickleScreen]::Front($request.window)) { @{} } else { @{ why = 'background' } }
    } elseif ('press', 'type', 'key', 'click', 'scroll' -ccontains $request.op) {
      if (-not [PickleScreen]::Desktop()) { $result = @{ why = 'locked' } }
      elseif (-not [PickleScreen]::Hooked()) { $result = @{ why = 'unsupported' } }
      elseif ($request.op -eq 'press') { $result = Press-Ref $request }
      elseif ($request.op -eq 'type') { $result = Type-Ref $request }
      elseif ($request.op -eq 'click') { $result = Click-Point $request }
      elseif ($request.op -eq 'scroll') { $result = Scroll-At $request }
      else { $result = Send-Key $request }
    } else { throw 'unknown op' }
    Reply @{ id = $request.id; result = $result }
  } catch {
    $why = if ($_.Exception.Message -eq 'unmaskable') { 'unmaskable' } else { $_.Exception.GetBaseException().GetType().Name }
    Reply @{ id = $request.id; error = $why }
  }
}
`;
