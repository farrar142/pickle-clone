// node --test scripts/ci/rewound_test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('rewound.mjs', import.meta.url));

function check(text) {
  const root = mkdtempSync(path.join(tmpdir(), 'rewound-'));
  try {
    mkdirSync(path.join(root, 'server/x/src'), { recursive: true });
    writeFileSync(path.join(root, 'server/x/src/a.ts'), text);
    execFileSync('git', ['init', '-q'], { cwd: root });
    return spawnSync('node', [script, root], { encoding: 'utf8' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('조건 없는 읽기·조인·직접 쓴 SQL 은 줄을 적고 실패한다', () => {
  const out = check(
    [
      'export const a = () => db.select().from(messages).where(eq(messages.userId, u));',
      'export const b = () => db.select().from(cards).innerJoin(messages, eq(messages.id, cards.messageId));',
      'export const c = sql`SELECT 1 FROM messages m WHERE m.user_id = ${u}`;',
    ].join('\n'),
  );
  assert.equal(out.status, 1);
  assert.deepEqual(out.stderr.trim().split('\n').slice(1), ['server/x/src/a.ts:1', 'server/x/src/a.ts:2', 'server/x/src/a.ts:3']);
});

test('조건이 있거나 이유를 적은 읽기, 고치는 SQL 은 지나간다', () => {
  const out = check(
    [
      'export const a = () => db.select().from(messages).where(and(eq(messages.userId, u), notRewound));',
      "export const c = sql`SELECT 1 FROM messages m WHERE ${notRewoundSql('m')}`;",
      '// rewound-ok: 멱등 키 찾기',
      'export const d = () => db.select().from(messages).where(eq(messages.clientId, k));',
      'export const e = () => db.update(messages).set({}).where(eq(messages.id, i));',
    ].join('\n'),
  );
  assert.equal(out.status, 0, out.stderr);
});
