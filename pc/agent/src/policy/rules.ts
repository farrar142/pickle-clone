// 늘 막는 곳(명세 08 §9)과 실행·설정 파일(§8). 순수하다.
import { win32 } from 'node:path';
import { blocked, isInside, type Blocked } from './winPath.js';

/** 판정에 쓰는 자리. 모두 링크를 푼 실제 경로다. */
export interface PolicyPlaces {
  /** `%USERPROFILE%`. */
  home: string;
  /** 「피클」 폴더. */
  pickle: string;
  /** PC 프로그램의 폴더(`%LOCALAPPDATA%\Pickle`). */
  program: string;
  /** 비밀 폴더가 링크라면 그것이 가리키는 곳. */
  secretTargets?: readonly string[];
}

export const SECRET_FOLDERS = ['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config', '.m2', 'AppData'] as const;

const SECRET_NAME = /^(.*\.(pem|pfx|p12|key|ppk|kdbx)|id_rsa.*|id_ed25519.*|\.env.*|\.git-credentials|\.npmrc|\.netrc|_netrc|\.pypirc)$/i;

/** 막는 곳이면 까닭. 링크를 풀기 전과 푼 뒤의 경로를 모두 넣는다. */
export function protectedPath(path: string, places: PolicyPlaces): Blocked | null {
  if (isInside(path, places.program)) return blocked('program_folder', 'PC 프로그램의 폴더는 건드릴 수 없어요.');
  const secrets = [...SECRET_FOLDERS.map((f) => win32.join(places.home, f)), ...(places.secretTargets ?? [])];
  if (secrets.some((s) => isInside(path, s)) || SECRET_NAME.test(win32.basename(path))) return blocked('secret_path', '비밀번호·열쇠가 있는 곳은 늘 막아요.');
  return null;
}

const EXECUTABLE_EXTENSIONS = new Set(
  [
    'ps1 psm1 psd1 ps1xml psc1 cdxml pssc psrc bat cmd exe com scr pif msi msp mst dll cpl sys drv ocx msc',
    'vbs vbe js jse mjs cjs wsf wsh wsc sct hta py pyw pyc pyz pyd rb pl php sh ahk au3 lua tcl jar jnlp',
    'lnk url website scf reg inf ins isp chm hlp gadget application appref-ms appx appxbundle msix msixbundle appinstaller diagcab',
    'settingcontent-ms library-ms search-ms searchconnector-ms theme themepack xll xlam xlsm xlsb xltm docm dotm pptm potm ppam ppsm',
    'iso img vhd vhdx xbap ini cfg conf config',
  ]
    .join(' ')
    .split(' '),
);
const EXECUTABLE_NAMES = new Set(['autorun.inf', 'desktop.ini']);
const PROFILE_FOLDERS = new Set(['windowspowershell', 'powershell']);

/**
 * 만들거나 고치면 코드가 돌 수 있는 파일(§8 「실행·설정 파일」). 「피클」 폴더 안이면 그 아래 토막만 본다.
 * 덮어쓰기·덧붙이기·이름 바꾸기·압축 풀기의 새 이름도 이것으로 본다.
 */
export function isExecutablePath(path: string, pickle: string): boolean {
  const rel = isInside(path, pickle) ? win32.relative(pickle, path) : path.slice(win32.parse(path).root.length);
  const parts = rel.toLowerCase().split('\\').filter(Boolean);
  const name = parts.at(-1) ?? '';
  const folders = parts.slice(0, -1);
  return (
    parts.some((p) => p.startsWith('.')) ||
    EXECUTABLE_NAMES.has(name) ||
    (name.includes('.') && EXECUTABLE_EXTENSIONS.has(name.slice(name.lastIndexOf('.') + 1))) ||
    folders.some((p) => PROFILE_FOLDERS.has(p)) ||
    (folders.includes('start menu') && folders.includes('startup'))
  );
}
