import { describe, expect, it } from 'vitest';
import { opensWebAddress } from '../src/pc.js';

describe('웹 주소를 여는 명령', () => {
  it.each([
    'Start-Process https://a.example.test',
    'Start-Process -FilePath "https://a.example.test/?q=1&r=2"',
    'start https://a.example.test',
    'explorer.exe "http://a.example.test"',
    'Start-Process chrome -ArgumentList @("--new-window", "https://a.example.test")',
    'Start-Process msedge.exe https://a.example.test',
    '& "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" https://a.example.test',
    'cmd /c start https://a.example.test',
    'cmd.exe /c "start https://a.example.test"',
    'powershell -Command "Start-Process https://a.example.test"',
    "$u = 'https://a.example.test'; Start-Process $u",
    "[System.Diagnostics.Process]::Start('https://a.example.test')",
    'Get-Date; saps microsoft-edge:https://a.example.test',
  ])('%s', (command) => {
    expect(opensWebAddress(command)).toBe(true);
  });

  it.each([
    'Invoke-WebRequest https://a.example.test/x.exe -OutFile x.exe',
    'iwr https://a.example.test/x.exe -OutFile x.exe; Start-Process .\\x.exe',
    'curl.exe -L https://a.example.test -o a.html',
    'Start-Process notepad',
    'Write-Output "start https://a.example.test"',
    'Get-Content start.txt | Select-String https://',
  ])('%s 는 아니다', (command) => {
    expect(opensWebAddress(command)).toBe(false);
  });
});
