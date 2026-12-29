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
