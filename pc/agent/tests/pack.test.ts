import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';

// 설치 폴더에는 저장소가 없다. 묶은 것은 제 폴더만으로 떠야 한다.
const temp = mkdtempSync(join(tmpdir(), 'pickle-pack-'));
// 묶기는 `out` 을 지우고 다시 만든다. 윈도우는 도는 프로세스의 작업 폴더를 못 지운다.
const out = join(temp, 'payload');
const run = (...args: string[]) => spawnSync(process.execPath, args, { encoding: 'utf8', cwd: temp });

beforeAll(() => {
  const packed = run(fileURLToPath(new URL('../installer/pack.mjs', import.meta.url)), out);
  expect(packed.status, packed.stderr).toBe(0);
});

afterAll(() => rmSync(temp, { recursive: true, force: true }));

it('묶은 PC 프로그램이 저장소 밖에서 뜬다', () => {
  const started = run(join(out, 'app', 'main.js'));
  expect(started.stderr).toBe('run | guide | register | setup\n');
  expect(started.status).toBe(2);
});
