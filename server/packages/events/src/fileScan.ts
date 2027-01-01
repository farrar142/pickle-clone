// 파일 검사기(명세 21 §16.5). 제공자를 더하면 SCANNERS 에 이름을 더한다. 설정이 없으면 검사하지 않는다.
export type ScanVerdict = 'clean' | 'flagged';

export interface FileScanner {
  scan(data: Uint8Array, name: string): Promise<ScanVerdict>;
}

/** 시험용: 이 글이 든 파일만 위험으로 본다. */
export const STUB_FLAG_MARK = 'PICKLE-STUB-FLAGGED';

const SCANNERS: Record<string, () => FileScanner> = {
  stub: () => ({ scan: async (data) => (Buffer.from(data).includes(STUB_FLAG_MARK) ? 'flagged' : 'clean') }),
};

export const fileScanner = (env: NodeJS.ProcessEnv = process.env): FileScanner | null => {
  const key = env.FILE_SCANNER_PROVIDER?.trim() ?? '';
  return Object.hasOwn(SCANNERS, key) ? SCANNERS[key]!() : null;
};

/** 검사하지 못했으면 null(검사 안 됨). */
export async function scanFile(data: Uint8Array, name: string, scanner = fileScanner()): Promise<ScanVerdict | null> {
  if (!scanner) return null;
  try {
    return await scanner.scan(data, name);
  } catch (e) {
    console.warn(JSON.stringify({ level: 'warn', event: 'file_not_scanned', error: e instanceof Error ? e.name : typeof e }));
    return null;
  }
}
