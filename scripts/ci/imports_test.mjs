// node --test scripts/ci/imports_test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('imports.mjs', import.meta.url));

function check(files) {
  const root = mkdtempSync(path.join(tmpdir(), 'imports-'));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.join(root, path.dirname(name)), { recursive: true });
      writeFileSync(path.join(root, name), text);
    }
    execFileSync('git', ['init', '-q'], { cwd: root });
    return spawnSync('node', [script, root], { encoding: 'utf8' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('순환이 있으면 실패하고 그 파일들을 적는다', () => {
  const out = check({
    'server/a.ts': "import { b } from './b.js';\nexport const a = () => b;\n",
    'server/b.ts': "export * from './c.js';\nexport const b = 1;\n",
    'server/c.ts': "export const c = async () => import('./a.js');\n",
  });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /server\/a\.ts -> server\/b\.ts/);
  assert.match(out.stderr, /server\/c\.ts -> server\/a\.ts/);
});

test('타입만 가져오는 import 는 순환이 아니다', () => {
  const out = check({
    'server/a.ts': "import { b } from './b.js';\nexport type A = 1;\nexport const a = b;\n",
    'server/b.ts': "import type { A } from './a.js';\nimport { type A as C } from './a.js';\nexport type { A } from './a.js';\nexport const b: A | C = 1;\n",
  });
  assert.equal(out.status, 0, out.stderr);
});

const readme = '```mermaid\nflowchart TD\n  root --> chat --> base\n```\n';

test('폴더가 그림의 방향을 거스르면 타입 import 라도 실패한다', () => {
  const out = check({
    'server/apps/worker/README.md': readme,
    'server/apps/worker/src/base/a.ts': "import type { C } from '../chat/c.js';\nexport type A = C;\n",
    'server/apps/worker/src/chat/c.ts': 'export type C = 1;\n',
    'server/apps/worker/src/extra/e.ts': 'export const e = 1;\n',
  });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /base\/a\.ts -> server\/apps\/worker\/src\/chat\/c\.ts: base 은 chat 을/);
  assert.match(out.stderr, /extra 폴더가 .*그림에 없다/);
});

test('그림의 아래쪽 폴더는 건너뛰어 가져올 수 있다', () => {
  const out = check({
    'server/apps/worker/README.md': readme,
    'server/apps/worker/src/main.ts': "import { a } from './base/a.js';\nexport const m = a;\n",
    'server/apps/worker/src/base/a.ts': 'export const a = 1;\n',
  });
  assert.equal(out.status, 0, out.stderr);
});

const apps = {
  'server/apps/worker/package.json': '{ "name": "@pickle/worker" }',
  'server/apps/voice/package.json': '{ "name": "@pickle/voice-agent" }',
  'server/apps/worker/src/main.ts': 'export const w = 1;\n',
  'server/apps/voice/src/main.ts': 'export const v = 1;\n',
};

test('앱의 src 와 패키지는 다른 앱을 경로로도 이름으로도 가져오지 않는다', () => {
  const out = check({
    ...apps,
    'server/apps/voice/src/a.ts': "import { w } from '../../worker/src/main.js';\nexport const a = w;\n",
    'server/apps/worker/src/b.ts': "import type { V } from '@pickle/voice-agent/main.js';\nexport type B = V;\n",
    'server/packages/core/src/c.ts': "export const c = async () => import('../../../apps/worker/dist/main.js');\n",
  });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /voice\/src\/a\.ts -> \.\.\/\.\.\/worker\/src\/main\.js/);
  assert.match(out.stderr, /worker\/src\/b\.ts -> @pickle\/voice-agent\/main\.js/);
  assert.match(out.stderr, /core\/src\/c\.ts -> \.\.\/\.\.\/\.\.\/apps\/worker\/dist\/main\.js/);
});

test('앱의 tests 는 다른 앱의 시험 도움을 쓸 수 있다', () => {
  const out = check({ ...apps, 'server/apps/voice/tests/a.test.ts': "import { w } from '../../worker/src/main.js';\nexport const a = w;\n" });
  assert.equal(out.status, 0, out.stderr);
});

test('@pickle/core 로 가져오는 것도 폴더 방향을 지킨다', () => {
  const out = check({
    'server/apps/worker/README.md': readme,
    'server/packages/core/README.md': '```mermaid\nflowchart TD\n  chat --> base\n```\n',
    'server/apps/worker/src/base/a.ts': "import { c } from '@pickle/core/chat/c.js';\nexport const a = c;\n",
    'server/apps/worker/src/chat/ok.ts': "import { d } from '@pickle/core/base/d.js';\nexport const ok = d;\n",
    'server/packages/core/src/chat/c.ts': 'export const c = 1;\n',
    'server/packages/core/src/base/d.ts': "import { c } from '../chat/c.js';\nexport const d = c;\n",
  });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /worker\/src\/base\/a\.ts -> server\/packages\/core\/src\/chat\/c\.ts: base 은 chat 을/);
  assert.match(out.stderr, /core\/src\/base\/d\.ts -> server\/packages\/core\/src\/chat\/c\.ts: base 은 chat 을/);
  assert.doesNotMatch(out.stderr, /chat\/ok\.ts/);
});
