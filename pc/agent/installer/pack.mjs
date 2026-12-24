// 설치 zip 에 들어갈 폴더를 만든다. 윈도우에서 돌려야 `node.exe` 가 들어간다(공식 Node 22).
//   node installer/pack.mjs <out>
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const agent = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(process.argv[2] ?? join(agent, 'dist/installer'));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const bundled = await build({
  entryPoints: [join(agent, 'src/main.ts'), join(agent, 'src/host.ts')],
  outdir: join(out, 'app'),
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  metafile: true,
  // 제 폴더의 파일을 읽어서 묶을 수 없다.
  external: ['playwright-core'],
  // CommonJS 로 된 의존성이 `require` 를 쓴다.
  banner: { js: "import { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);" },
});
if (Object.values(bundled.metafile.outputs).some((o) => o.imports.some((i) => i.path === 'playwright-core'))) {
  const computer = createRequire(join(agent, '../../server/packages/computer/package.json'));
  const copied = join(out, 'app/node_modules/playwright-core');
  // filter 가 없으면 Node 22 의 cpSync 는 윈도우의 한글 경로에 폴더를 제대로 옮기지 못한다.
  cpSync(dirname(computer.resolve('playwright-core/package.json')), copied, { recursive: true, dereference: true, filter: () => true });
  if (!existsSync(join(copied, 'package.json'))) throw new Error(`playwright-core 가 묶음에 없다: ${copied}`);
}
writeFileSync(join(out, 'app/package.json'), '{"type":"module"}\n');
cpSync(join(agent, '../extension'), join(out, 'extension'), { recursive: true, filter: (path) => !/[\\/](tests|node_modules)([\\/]|$)/.test(path) });
cpSync(process.execPath, join(out, 'node.exe'));
const license = join(dirname(process.execPath), 'LICENSE');
if (existsSync(license)) cpSync(license, join(out, 'node-LICENSE.txt'));
for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md']) cpSync(join(agent, '../..', name), join(out, name));
cpSync(join(agent, '../../licenses/Apache-2.0.txt'), join(out, 'Apache-2.0.txt'));
cpSync(join(agent, 'installer/install.cmd'), join(out, 'install.cmd'));
// Windows PowerShell 5.1 은 BOM 이 없으면 한글을 시스템 코드 페이지로 읽는다.
for (const name of ['install.ps1', 'uninstall.ps1']) {
  writeFileSync(join(out, name), `\ufeff${readFileSync(join(agent, 'installer', name), 'utf8')}`);
}

const files = readdirSync(out, { recursive: true, withFileTypes: true })
  .filter((e) => e.isFile())
  .map((e) => relative(out, join(e.parentPath, e.name)).replaceAll('/', '\\'))
  .sort();
writeFileSync(join(out, 'SHA256SUMS'), files.map((name) => `${createHash('sha256').update(readFileSync(join(out, name.replaceAll('\\', '/')))).digest('hex').toUpperCase()}  ${name}\n`).join(''));
