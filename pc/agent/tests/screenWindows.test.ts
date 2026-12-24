// 윈도우에서만: 시험용 작은 창을 띄우고 진짜 도우미로 읽고 찍는다.
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface } from 'node:readline';
import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captureWindow, fileDialog, PowerShellScreen, readWindow, windowsPowerShell, type ScreenElement, type ScreenEvent, type ScreenWindow } from '../src/index.js';

const FORM = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object Windows.Forms.Form
$form.Text = 'PickleScreenTest'; $form.ClientSize = New-Object Drawing.Size(400, 200); $form.BackColor = [Drawing.Color]::White
$plain = New-Object Windows.Forms.TextBox
$plain.Name = 'plain'; $plain.Text = [string][char]0xD55C + [char]0xAE00; $plain.SetBounds(20, 20, 200, 30)
$secret = New-Object Windows.Forms.TextBox
$secret.Name = 'secret'; $secret.UseSystemPasswordChar = $true; $secret.Text = 'PickleSecret9'; $secret.SetBounds(20, 70, 200, 30)
$button = New-Object Windows.Forms.Button
$button.Text = 'PickleButton'; $button.SetBounds(20, 120, 120, 30)
$many = New-Object Windows.Forms.TextBox
$many.Multiline = $true; $many.AcceptsReturn = $true; $many.SetBounds(240, 20, 140, 120)
$button.Add_Click({ $button.Text = 'PickleClicked' })
$form.Controls.AddRange(@($plain, $secret, $button, $many))
$form.Add_Shown({ $many.Text = 'picked'; $many.SelectAll(); $plain.Select(0, 0); [Console]::Out.WriteLine('shown'); [Console]::Out.Flush() })
[void]$form.ShowDialog()
`;

/** 24비트 PNG 의 점 하나. */
function pixel(png: Buffer, x: number, y: number): number[] {
  const width = png.readUInt32BE(16);
  const channels = png[25] === 6 ? 4 : 3;
  const chunks: Buffer[] = [];
  for (let at = 8; at < png.length; at += png.readUInt32BE(at) + 12) if (png.toString('latin1', at + 4, at + 8) === 'IDAT') chunks.push(png.subarray(at + 8, at + 8 + png.readUInt32BE(at)));
  const raw = inflateSync(Buffer.concat(chunks));
  const stride = width * channels;
  let previous = Buffer.alloc(stride);
  for (let row = 0; ; row++) {
    const filter = raw[row * (stride + 1)]!;
    const line = Buffer.from(raw.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels]! : 0;
      const b = previous[i]!;
      const c = i >= channels ? previous[i - channels]! : 0;
      const p = a + b - c;
      const paeth = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      line[i] = (line[i]! + [0, a, b, (a + b) >> 1, paeth][filter]!) & 255;
    }
    if (row === y) return [...line.subarray(x * channels, x * channels + 3)];
    previous = line;
  }
}

describe.runIf(process.platform === 'win32')('윈도우 화면 읽기', () => {
  const exe = windowsPowerShell(process.env.SystemRoot ?? 'C:\\Windows');
  let form: ChildProcess;
  let screen: PowerShellScreen;
  let window: ScreenWindow;
  let elements: ScreenElement[];

  beforeAll(async () => {
    form = spawn(exe, ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(FORM, 'utf16le').toString('base64')], { stdio: ['ignore', 'pipe', 'ignore'] });
    await new Promise<void>((resolve) => createInterface({ input: form.stdout! }).on('line', (line) => line === 'shown' && resolve()));
    screen = new PowerShellScreen({ exe });
    window = (await screen.windows()).find((w) => w.title === 'PickleScreenTest')!;
    elements = await readWindow(screen, window.id);
  }, 60_000);
  afterAll(() => {
    screen?.close();
    form?.kill();
  });

  it('창의 사실', () => {
    expect(window).toMatchObject({ processId: form.pid, minimized: false, elsewhere: false, program: { processName: 'powershell', signature: 'valid' } });
    expect(window.program.signer).toContain('Microsoft');
  });

  it('단추와 글 칸은 이름·값이 보이고, 비밀번호 칸의 값은 없다', () => {
    expect(elements).toContainEqual(expect.objectContaining({ type: 'Button', name: 'PickleButton', pressable: true }));
    expect(elements).toContainEqual(expect.objectContaining({ type: 'Edit', value: '한글' }));
    expect(elements.filter((e) => e.password)).toHaveLength(1);
    expect(JSON.stringify(elements)).not.toContain('PickleSecret9');
    expect(elements.find((e) => e.value === 'picked')?.selectedText).toBe(true);
    expect(elements.find((e) => e.value === '한글')?.selectedText).toBeUndefined();
  });

  it('그림에서 비밀번호 칸은 검다', async () => {
    const shot = await captureWindow(screen, window.id);
    const center = (e: ScreenElement) => pixel(shot.data, Math.floor((e.rect[0] - shot.left + e.rect[2] - 8) * shot.scale), Math.floor((e.rect[1] - shot.top + e.rect[3] / 2) * shot.scale));
    expect(shot.mediaType).toBe('image/png');
    expect(center(elements.find((e) => e.password)!)).toEqual([0, 0, 0]);
    expect(center(elements.find((e) => e.value === '한글')!)).toEqual([255, 255, 255]);
  }, 30_000);

  it('누르면 눌리고, 글 칸에 한글이 적힌다', async () => {
    const refOf = async (find: (e: ScreenElement) => boolean) => (await screen.tree(window.id)).find(find)!;
    const button = await refOf((e) => e.name === 'PickleButton');
    await expect(screen.press(window.id, button.ref)).resolves.toBe('done');
    // 다시 읽어도 같은 자리는 같은 번호다.
    expect((await refOf((e) => e.name === 'PickleClicked')).ref).toBe(button.ref);
    const plain = await refOf((e) => e.value === '한글');
    expect((await screen.tree(window.id)).map((e) => e.name)).toContain('PickleClicked');
    await expect(screen.type(window.id, plain.ref, '안녕 😀', 'replace')).resolves.toEqual({ typed: 5 });
    await screen.key(window.id, 'End');
    // 내용이 있는 칸의 insert 는 키 입력이다.
    const filled = await refOf((e) => e.value === '안녕 😀');
    await screen.type(window.id, filled.ref, ' 반가워요', 'insert');
    expect((await screen.tree(window.id)).map((e) => e.value)).toContain('안녕 😀 반가워요');
  }, 30_000);

  it('읽은 뒤 바뀐 자리는 누르지 않는다', async () => {
    await screen.tree(window.id);
    await expect(screen.press(window.id, 'e999')).rejects.toMatchObject({ why: 'stale' });
  });

  it('그림 좌표로 누르고 굴린다. 없는 그림 번호로는 누르지 않는다', async () => {
    const shot = await captureWindow(screen, window.id);
    const plain = (await screen.tree(window.id)).find((e) => e.value?.startsWith('안녕'))!;
    const [x, y, width, height] = plain.rect;
    const at = { x: Math.floor(x + width / 2), y: Math.floor(y + height / 2), capture: shot.id };
    // 띠가 떠 있어도 그 아래를 누른다.
    screen.banner('powershell');
    await screen.click(window.id, at, 1);
    expect((await screen.tree(window.id)).find((e) => e.focused)?.value).toBe(plain.value);
    // 누른 뒤의 그림으로 굴린다.
    const next = await captureWindow(screen, window.id);
    await screen.scroll(window.id, { ...at, capture: next.id }, 1);
    await expect(screen.click(window.id, { ...at, capture: next.id + 100 }, 1)).rejects.toMatchObject({ why: 'stale' });
    screen.banner(null);
  }, 30_000);

  it('남이 넣은 키는 사용자 입력이고, 도우미가 넣은 키는 아니다', async () => {
    const events: ScreenEvent[] = [];
    const stop = screen.watch((event) => events.push(event));
    // 도우미의 답은 그 입력의 알림보다 뒤에 온다.
    await screen.key(window.id, 'End');
    expect(events).toEqual([]);
    // Shift 를 눌렀다 뗀다.
    const other = `Add-Type -Name K -Namespace P -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);'; [P.K]::keybd_event(0x10, 0, 0, [UIntPtr]::Zero); [P.K]::keybd_event(0x10, 0, 2, [UIntPtr]::Zero)`;
    const child = spawn(exe, ['-NoProfile', '-EncodedCommand', Buffer.from(other, 'utf16le').toString('base64')], { stdio: 'ignore' });
    await expect.poll(() => events, { timeout: 20_000 }).toContainEqual({ type: 'userInput' });
    child.kill();
    stop();
  }, 30_000);

  it('뗌이 오지 않는 키(한/영 등)가 눌림으로 남아도 조용해진다', async () => {
    let inputs = 0;
    let last = 0;
    const stop = screen.watch((event) => {
      if (event.type !== 'userInput') return;
      inputs += 1;
      last = Date.now();
    });
    const press = (keys: number[], flags: number) => {
      const script = `Add-Type -Name K -Namespace P -MemberDefinition '[DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, System.UIntPtr extra);'; ${keys.map((vk) => `[P.K]::keybd_event(${vk}, 0, ${flags}, [UIntPtr]::Zero)`).join('; ')}`;
      return new Promise((resolve) => spawn(exe, ['-NoProfile', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore' }).once('exit', resolve));
    };
    // 한/영(0x15)과, 뗌을 잃은 보통 키(F24) 하나.
    const keys = [0x15, 0x87];
    try {
      await press(keys, 0);
      await expect.poll(() => inputs, { timeout: 20_000 }).toBeGreaterThan(0);
      // 서비스는 3초 조용하면 `screen_idle` 을 보낸다.
      await expect.poll(() => Date.now() - last, { timeout: 12_000, interval: 200 }).toBeGreaterThan(3200);
    } finally {
      await press(keys, 2);
      stop();
    }
  }, 60_000);

  it.each([
    ['OpenFileDialog', 'open'],
    ['SaveFileDialog', 'save'],
  ])('공용 대화상자(%s)를 알아본다', async (type, mode) => {
    const title = `Pickle${type}`;
    const script = `Add-Type -AssemblyName System.Windows.Forms; $d = New-Object Windows.Forms.${type}; $d.Title = '${title}'; [void]$d.ShowDialog()`;
    const child = spawn(exe, ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore' });
    try {
      let dialog: ScreenWindow | undefined;
      let found: ReturnType<typeof fileDialog> = null;
      // 창이 뜨고 칸이 생길 때까지 다시 읽는다. 읽기 한 번이 도우미의 왕복이다.
      while (!found) {
        dialog = (await screen.windows()).find((w) => w.title === title);
        if (dialog) found = fileDialog(dialog, await screen.tree(dialog.id));
      }
      expect(found.mode).toBe(mode);
    } finally {
      child.kill();
    }
  }, 30_000);

  it('허락한 창이 연 파일 대화상자는 그 창의 요소가 아니고, 따로 뜬 창이다', async () => {
    const script = `Add-Type -AssemblyName System.Windows.Forms; $f = New-Object Windows.Forms.Form; $f.Text = 'PickleOwner'; $f.Add_Shown({ $d = New-Object Windows.Forms.OpenFileDialog; $d.Title = 'PickleOwned'; [void]$d.ShowDialog($f) }); [void]$f.ShowDialog()`;
    const child = spawn(exe, ['-NoProfile', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: 'ignore' });
    try {
      let owner: ScreenWindow | undefined;
      let dialog: ScreenWindow | undefined;
      let found: ReturnType<typeof fileDialog> = null;
      while (!found) {
        const all = await screen.windows();
        owner = all.find((w) => w.title === 'PickleOwner');
        dialog = all.find((w) => w.title === 'PickleOwned');
        if (dialog) found = fileDialog(dialog, await screen.tree(dialog.id));
      }
      const elements = await screen.tree(owner!.id);
      expect(elements.filter((e) => ['1148', '1152'].includes(e.automationId ?? ''))).toEqual([]);
    } finally {
      child.kill();
    }
  }, 30_000);
});
