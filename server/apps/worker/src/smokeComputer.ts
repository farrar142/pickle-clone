/**
 * 작업자 쪽 컴퓨터 스모크(수동 워크플로·로컬): 실제 launcher 와 실제 kernel-images 컨테이너로
 * 작업 하나가 쓰는 길 그대로 — `LauncherComputer.open` → 네이버 검색(`browser_open`) → `browser_read` → `file_write` → 닫기 → 컨테이너·네트워크가 사라졌는지.
 * 환경: LAUNCHER_URL(필수).
 */
import { randomUUID } from 'node:crypto';
import { HttpLauncher } from '@pickle/computer';
import { LauncherComputer } from './computer/launcherComputer.js';

const launcherUrl = process.env.LAUNCHER_URL;
if (!launcherUrl) throw new Error('LAUNCHER_URL 이 필요하다');
const launcher = new HttpLauncher({ baseUrl: launcherUrl, timeoutMs: 120_000 });
const computer = new LauncherComputer({ launcher });

let failures = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

const taskId = `smoke-w-${randomUUID().slice(0, 8)}`;
const userId = randomUUID();
const query = '서울 데이트 코스';
try {
  const session = await computer.open({ taskId, userId });
  try {
    const open = await session.run('browser_open', { url: `https://search.naver.com/search.naver?query=${encodeURIComponent(query)}` }, { seq: 1 });
    check('검색 열기', open.ok, open.text.slice(0, 120));
    check('단계 라벨은 검색 문구', open.label === `“${query}” 검색을 했어요`, open.label);
    const read = await session.run('browser_read', {}, { seq: 2 });
    check('페이지 읽기(접근성 트리에 ref 와 본문)', read.ok && read.text.includes('[ref=') && read.text.length > 500, `${read.text.length}자`);
    check('검색어가 페이지에 있다', read.text.includes('서울'), '');
    const write = await session.run('file_write', { path: '결과.md', content: `# ${query}\n` }, { seq: 3 });
    check('파일 쓰기', write.ok, write.label);
    for (const [name, url] of [['컴퓨터 API', 'http://127.0.0.1:10001/'], ['CDP', 'http://localhost:9222/json/version']] as const) {
      const self = await session.run('browser_open', { url }, { seq: 4 });
      check(`페이지에서 자기 ${name} 는 열리지 않는다`, !self.ok && self.text.includes('ERR_BLOCKED_BY_CLIENT'), self.text.slice(0, 120));
    }
  } finally {
    await session.close();
  }
  const left = await launcher.list();
  const mine = [...left.containers, ...left.networks].filter((x) => x.taskId === taskId);
  check('닫으면 컨테이너·네트워크가 사라졌다', mine.length === 0, `${mine.length}개 남음`);
} catch (e) {
  check('스모크 진행', false, e instanceof Error ? e.message : String(e));
  await launcher.delete(taskId).catch(() => {});
}
console.log(failures === 0 ? '스모크 통과' : `스모크 실패 ${failures}건`);
process.exit(failures === 0 ? 0 : 1);
