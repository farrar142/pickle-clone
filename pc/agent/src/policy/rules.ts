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

// 기준: 더블 클릭하면 무언가 실행·설치·접속되거나 설정이 바뀌는 것.
const EXECUTABLE_EXTENSIONS = new Set(
  [
    // 프로그램·스크립트
    'exe com scr pif bat cmd dll cpl sys drv ocx msc jar jnlp app bas vb vbp vbs vbe js jse mjs cjs ws wsf wsh wsc sct hta htc',
    'ps1 ps1xml ps2 ps2xml psc1 psc2 psd1 psdm1 psm1 cdxml pssc psrc msh msh1 msh2 mshxml msh1xml msh2xml',
    'py pyc pyo pyw pyz pyzw pyd rb pl php sh csh ksh ahk au3 lua tcl fxp prg bgi mcf',
    // 설치·꾸러미·이미지
    'msi msp mst msu ppkg appx appxbundle msix msixbundle appinstaller application appref-ms vsto vsix vsmacros vsw gadget diagcab diagcfg diagpkg cab iso img vhd vhdx wsb xbap',
    // 바로 가기·연결·셸
    'lnk url website webpnp scf shb shs xnk rdp ovpn library-ms search-ms searchconnector-ms settingcontent-ms appcontent-ms grp job',
    // 설정·인증서
    'reg inf ins isp ini cfg conf config pol prf theme themepack deskthemepack msstyles printerexport ops osd pcd plg cnt hpj its chm hlp',
    'cer crt der p7b p7c p7r spc sst stl',
    // 매크로가 들 수 있는 문서·데이터베이스·조회
    'doc dot docm dotm xls xlt xla xlm xll xlam xlsm xlsb xltm ppt pot pps ppa pptm potm ppam ppsm pub one onepkg iqy rqy dqy oqy slk',
    'accda accdb accde accdr accdt ade adp mad maf mag mam maq mar mas mat mau mav maw mda mdb mde mdt mdw mdz',
    'sldm vsd vss vst vsdm vssm vstm mpp mpt mht mhtml hml',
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
  // 윈도우는 이름 끝의 점·공백을 떼고 만든다.
  const parts = rel.toLowerCase().split('\\').map((p) => p.replace(/[. ]+$/, '')).filter(Boolean);
  const name = parts.at(-1) ?? '';
  const folders = parts.slice(0, -1);
  return (
    // `이름:스트림` 은 어느 파일에 무엇이 남는지 이름으로 가를 수 없다.
    parts.some((p) => p.startsWith('.') || p.includes(':')) ||
    EXECUTABLE_NAMES.has(name) ||
    (name.includes('.') && EXECUTABLE_EXTENSIONS.has(name.slice(name.lastIndexOf('.') + 1))) ||
    folders.some((p) => PROFILE_FOLDERS.has(p)) ||
    (folders.includes('start menu') && folders.includes('startup'))
  );
}

/** 이름이 실행 파일 확장자로 끝나는가(화면의 자리 이름). */
export const hasExecutableExtension = (name: string): boolean => {
  const clean = name.trim().toLowerCase().replace(/[. ]+$/, '');
  return clean.includes('.') && EXECUTABLE_EXTENSIONS.has(clean.slice(clean.lastIndexOf('.') + 1));
};

const isHwp = (path: string): boolean => /\.hwp[. ]*$/i.test(path);

/**
 * `.hwp` 는 늘 쓰는 문서라 옮기기·복사·이름 바꾸기는 묻지 않는다. 글로 적어 만들거나 다른 꼴을 `.hwp` 로 바꾸면
 * 문서가 아니라 스크립트가 든 글(HWPML)일 수 있어 실행 파일로 친다.
 */
export const makesHwp = (path: string, source?: string): boolean => isHwp(path) && !(source && isHwp(source));
