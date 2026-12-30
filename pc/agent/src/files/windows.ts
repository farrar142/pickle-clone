// 윈도우에서의 `pc_info` 와 「인터넷에서 받음」 표시, 그리고 판정·실행의 조립.
import { stat } from 'node:fs/promises';
import os from 'node:os';
import { win32 } from 'node:path';
import { PcRuntime, type Execute, type PcRuntimeOptions } from '@pickle/pc-protocol/agent';
import { createRunExecutor } from '../command/execute.js';
import { createCommandJudge } from '../command/judge.js';
import { parseCommand, windowsPowerShell } from '../command/powershell.js';
import { createAddressJudge } from '../policy/addresses.js';
import { createTabApprovals, type UserTabs } from '../policy/tabs.js';
import { createJudge, resolveTarget, type AddressJudge } from '../policy/judge.js';
import { protectedPath, type PolicyPlaces } from '../policy/rules.js';
import { AgentState, type SiteStore } from '../state/agentState.js';
import { createFileExecutor } from './execute.js';
import { createLookup, powershell, windowsDrives } from './lookup.js';
import type { PcScreenHost } from '@pickle/pc-protocol/agent';
import { isScreenTool } from '@pickle/pc-protocol';
import { AppGrants } from '../screen/grants.js';
import { PowerShellScreen } from '../screen/powershell.js';
import { ScreenService } from '../screen/service.js';
import { ScreenSettings } from '../screen/settings.js';
import { TypedMemory } from '../screen/typed.js';
import type { ScreenInput, ScreenReader } from '../screen/driver.js';

const INFO: Record<string, string> = {
  processes: 'Get-Process | Sort-Object WorkingSet64 -Descending | ForEach-Object { "$($_.ProcessName) (PID $($_.Id), $([int]($_.WorkingSet64/1MB))MB)" }',
  programs: `Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*','HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | Where-Object DisplayName | ForEach-Object { "$($_.DisplayName) $($_.DisplayVersion)".Trim() } | Sort-Object -Unique`,
  disks: '[IO.DriveInfo]::GetDrives() | Where-Object { $_.DriveType -ne "Network" -and $_.IsReady } | ForEach-Object { "$($_.Name) $([int]($_.AvailableFreeSpace/1GB))GB 남음 / $([int]($_.TotalSize/1GB))GB" }',
};

export async function windowsInfo(kind: string): Promise<string> {
  if (Object.hasOwn(INFO, kind)) return powershell(INFO[kind]!);
  return [`${os.version()} ${os.release()} (${os.arch()})`, `CPU: ${os.cpus()[0]?.model ?? '?'} × ${os.cpus().length}`, `메모리: ${Math.round(os.freemem() / 2 ** 30)}GB 남음 / ${Math.round(os.totalmem() / 2 ** 30)}GB`].join('\n');
}

export const downloaded = (path: string): Promise<boolean> => stat(`${path}:Zone.Identifier`).then(() => true, () => false);

export interface WindowsAgentOptions extends Pick<PcRuntimeOptions, 'pcId' | 'userId' | 'phonePublicKey' | 'now' | 'onRelease'> {
  places: PolicyPlaces;
  /** 실행 기록·오염 기록을 두는 폴더. PC 프로그램 폴더 안이어야 파일 도구가 닿지 않는다. */
  stateDir: string;
  systemRoot?: string;
  addresses?: AddressJudge;
  /** 도는 일이 생기거나 다 끝나면. */
  onRunning?: (running: boolean) => void;
  /** `browser_*` 의 실행(`createBrowserExecutor`). 없으면 아직 할 수 없는 일이다. */
  browser?: (sites: SiteStore) => Execute;
  /** 사용자가 열어 둔 탭. 없으면 내 탭 도구는 할 수 없는 일이다. */
  tabs?: UserTabs;
  /** 도구 하나가 시작하거나 끝났다. 내 탭을 쉬게 두는 시간을 잰다. */
  onTool?: (taskId: string, running: boolean) => void;
  /** 화면 조작의 어댑터. 없으면 PowerShell 도우미를 처음 쓸 때 띄운다. */
  screen?: ScreenReader & ScreenInput;
}

/** PC 프로그램의 요청 처리기: 중복 → 입력 → 판정 → 폰 서명 → 실행. */
export function createWindowsAgent({ places, stateDir, addresses, browser, tabs, onRunning, onTool, systemRoot = process.env.SystemRoot ?? win32.join('C:\\', 'Windows'), screen: driver, onRelease, ...options }: WindowsAgentOptions): { runtime: PcRuntime; screen: PcScreenHost; stopScreen: () => void; screenPopup: Pick<ScreenService, 'popup' | 'setOn' | 'clearGrants' | 'onChange'> } {
  const lookup = createLookup(windowsDrives(options.now));
  const state = new AgentState(stateDir, options.now);
  const exe = windowsPowerShell(systemRoot);
  const commands = { places, lookup, systemRoot, parse: (command: string) => parseCommand(command, { exe }) };
  const pages = browser?.(state.sites);
  const judged = addresses ?? (pages ? createAddressJudge({ sites: state.sites }) : undefined);
  const approvals = createTabApprovals(state.sites);
  const files = createFileExecutor({
    resolve: (input) => resolveTarget(input, places, lookup),
    isProtected: (path) => protectedPath(path, places) !== null,
    downloaded,
    info: windowsInfo,
    state,
    ...(options.now ? { now: options.now } : {}),
  });
  const shell = createRunExecutor({ ...commands, state, downloaded, exe });
  const pick = (tool: string): Execute => (tool === 'pc_run' ? shell : pages && tool.startsWith('browser_') ? pages : files);
  const helper = driver ? null : new PowerShellScreen({ exe });
  const service = new ScreenService({ screen: driver ?? helper!, grants: new AppGrants(stateDir, options.now, options.pcId), typed: new TypedMemory(stateDir, options.now), settings: new ScreenSettings(stateDir), state, places, lookup, ...(options.now ? { now: options.now } : {}) });
  let running = 0;
  const runtime = new PcRuntime({
    ...options,
    onRelease: (taskId) => {
      service.release(taskId);
      onRelease?.(taskId);
    },
    judge: createJudge({ places, lookup, commands: createCommandJudge(commands), ...(judged ? { addresses: judged } : {}), ...(tabs ? { tabs: { tabs, approvals } } : {}), screen: (query) => service.judge(query) }),
    execute: async (call, context) => {
      if (running++ === 0) onRunning?.(true);
      if (context.approvedTargets) approvals.remember(call.taskId, context.approvedTargets, context.approvedFor ?? []);
      onTool?.(call.taskId, true);
      try {
        return await (isScreenTool(call.tool) ? service.execute(call, context) : pick(call.tool)(call, context));
      } finally {
        onTool?.(call.taskId, false);
        if (--running === 0) onRunning?.(false);
      }
    },
    journal: state.journal,
    marks: state.marks,
    release: state.release,
  });
  return { runtime, screen: service.host, stopScreen: () => service.stop(), screenPopup: service };
}

export const createWindowsRuntime = (options: WindowsAgentOptions): PcRuntime => createWindowsAgent(options).runtime;
