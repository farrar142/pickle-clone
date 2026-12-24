// 도우미가 죽어 다시 떠도 알림 띠가 남는다. 도우미 자리에 셸 스크립트를 둔다.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PowerShellScreen } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'pickle-helper-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.skipIf(process.platform === 'win32')('다시 뜬 도우미', () => {
  it('앞에서 띄운 알림 띠를 다시 띄운다', async () => {
    const log = join(dir, 'log');
    const exe = join(dir, 'helper.sh');
    writeFileSync(exe, `#!/bin/sh\necho '{"ready":true}'\nwhile read -r line; do\n  echo "$line" >> '${log}'\n  id=$(echo "$line" | sed 's/.*"id":\\([0-9]*\\).*/\\1/')\n  echo "{\\"id\\":$id,\\"result\\":[]}"\ndone\n`);
    chmodSync(exe, 0o755);
    const screen = new PowerShellScreen({ exe });
    await screen.windows();
    screen.banner('채팅');
    await screen.windows();
    screen.close();
    await screen.windows();
    const banners = () => readFileSync(log, 'utf8').split('\n').filter((line) => line.includes('"banner"'));
    await vi.waitFor(() => expect(banners()).toHaveLength(2));
    expect(banners()[1]).toContain('채팅');
    screen.close();
  });
});
