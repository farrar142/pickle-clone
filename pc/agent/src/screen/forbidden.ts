// 화면으로 다루지 않는 프로그램·창(명세 10 §4). 서버가 바꾸지 못한다.
// 이름은 확장자 없는 소문자이고 실행 파일 이름과 파일에 박힌 원래 이름 둘 다에 맞춘다.

export type ForbiddenKind = 'password' | 'security' | 'console' | 'shell' | 'browser' | 'mirror';

export const FORBIDDEN: ReadonlyArray<{
  kind: ForbiddenKind;
  names?: readonly string[];
  /** 이름에 들어 있으면. */
  contains?: readonly string[];
  /** 꾸러미 패밀리 이름의 앞부분(소문자). */
  packages?: readonly string[];
  /** 창 종류. */
  classes?: readonly string[];
}> = [
  {
    kind: 'password',
    names: ['1password', 'bitwarden', 'keepass', 'keepassxc', 'lastpass', 'dashlane', 'nordpass', 'enpass', 'keeperpasswordmanager', 'protonpass', 'roboform'],
    packages: ['agilebits.', '8bitsolutionsllc.bitwarden', 'lastpass.'],
  },
  {
    kind: 'security',
    names: ['consent', 'credentialuibroker', 'logonui', 'securityhealthhost', 'securityhealthsystray', 'certmgr', 'certenrollctrl', 'lockapp'],
    contains: ['veraport', 'wizvera', 'nprotect', 'astxsvc', 'touchennx', 'magicline', 'delfino', 'anysign', 'crosswebex', 'ipinside'],
    packages: ['microsoft.sechealthui', 'microsoft.lockapp', 'microsoft.credentialdialoghost'],
    classes: ['Credential Dialog Xaml Host'],
  },
  {
    kind: 'console',
    names: ['cmd', 'powershell', 'pwsh', 'powershell_ise', 'windowsterminal', 'wt', 'conhost', 'openconsole', 'bash', 'wsl', 'mintty', 'putty', 'kitty', 'alacritty', 'wezterm-gui', 'python', 'pythonw', 'java', 'javaw', 'node', 'mshta', 'wscript', 'cscript', 'ruby', 'perl', 'code', 'code - insiders', 'cursor', 'windsurf', 'devenv', 'idea64', 'pycharm64', 'webstorm64', 'rider64', 'studio64', 'autohotkey', 'autohotkey64', 'conemu', 'conemu64', 'tabby', 'hyper', 'warp', 'mobaxterm', 'xshell', 'securecrt', 'termius', 'ghostty', 'vscodium', 'zed', 'rundll32', 'msiexec', 'cmstp', 'hh'],
    packages: ['microsoft.windowsterminal', 'microsoft.powershell', 'pythonsoftwarefoundation.'],
    classes: ['ConsoleWindowClass', 'CASCADIA_HOSTING_WINDOW_CLASS', 'wndclass_desked_gsk', 'PuTTY', 'mintty'],
  },
  {
    kind: 'shell',
    names: ['explorer', 'systemsettings', 'control', 'regedit', 'mmc', 'taskmgr', 'searchhost', 'startmenuexperiencehost', 'shellexperiencehost', 'msconfig'],
    contains: ['systemproperties'],
    packages: ['windows.immersivecontrolpanel', 'microsoft.windows.startmenuexperiencehost', 'microsoft.windows.shellexperiencehost', 'microsoftwindows.client.cbs'],
    classes: ['Shell_TrayWnd', 'Progman', 'WorkerW', 'CabinetWClass'],
  },
  {
    kind: 'browser',
    names: ['chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'whale', 'iexplore', 'arc', 'chromium', 'librewolf', 'waterfox', 'tor', 'zen', 'floorp', 'thorium', 'seamonkey', 'palemoon', 'avastbrowser', 'maxthon'],
    packages: ['microsoft.microsoftedge', 'mozilla.firefox'],
    classes: ['MozillaWindowClass'],
  },
  {
    kind: 'mirror',
    names: ['scrcpy', 'phoneexperiencehost', 'mstsc', 'msrdc', 'teamviewer', 'anydesk', 'rustdesk', 'parsec', 'parsecd', 'remoting_desktop', 'quickassist', 'vmconnect', 'vmware', 'vmware-view', 'vmplayer', 'virtualbox', 'virtualboxvm', 'emulator', 'qemu-system-x86_64', 'hd-player', 'nox', 'dnplayer', 'memu', 'vncviewer', 'tvnviewer', 'moonlight', 'supremo', 'remotepc'],
    contains: ['splashtop', 'logmein'],
    packages: ['microsoft.yourphone', 'microsoftcorporationii.windows365', 'microsoftcorporationii.quickassist'],
  },
];

/** 허락한 프로그램 안에서도 누르지 않는 메뉴·단추의 이름. */
export const FORBIDDEN_ITEM = /매크로|\bmacros?\b|visual basic|개발\s*도구|developer tools|\bdevtools\b|명령\s*(프롬프트|실행)|command prompt|run command|\bterminal\b|터미널|스크립트\s*(실행|편집|매크로)|script editor/i;

/** 줄바꿈이 보내기가 아니라 줄 나눔인 편집기. 그 밖에서는 `screen_type` 의 줄바꿈을 거절한다. */
export const MULTILINE_EDITORS: readonly string[] = ['notepad', 'wordpad', 'winword', 'hwp', 'hword', 'onenote', 'soffice.bin', 'obsidian', 'notion', 'typora', 'notepad++', 'sublime_text', 'editplus'];
