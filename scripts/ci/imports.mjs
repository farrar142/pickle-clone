#!/usr/bin/env node
// 서버·PC 코드의 상대 경로 import 에 순환이 있으면 실패한다. 타입만 가져오는 import 는 지운 뒤 남지 않아 세지 않는다.
// LAYERED 앱은 README.md 의 mermaid 그림에 있는 방향으로만 src 의 폴더끼리 가져온다(타입 포함).
//   node scripts/ci/imports.mjs [뿌리]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(process.argv[2] ?? '.');
const SOURCE = /\.(ts|mts|js|mjs)$/;
const LAYERED = ['server/apps/worker'];

// 아직 커밋하지 않은 새 파일도 본다.
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'server', 'pc', 'scripts'], {
  cwd: root,
  encoding: 'utf8',
})
  .split('\0')
  .filter((file) => SOURCE.test(file) && !file.endsWith('.d.ts') && existsSync(path.join(root, file)));

function typeOnly(node) {
  const clause = ts.isImportDeclaration(node) ? node.importClause : node;
  if (!clause) return false; // import './x'
  if (clause.isTypeOnly) return true;
  const named = ts.isImportDeclaration(node) ? clause.namedBindings : node.exportClause;
  if (ts.isImportDeclaration(node) && clause.name) return false;
  if (!named || !(ts.isNamedImports(named) || ts.isNamedExports(named))) return false;
  return named.elements.length > 0 && named.elements.every((element) => element.isTypeOnly);
}

function specifiers(file) {
  const source = ts.createSourceFile(file, readFileSync(path.join(root, file), 'utf8'), ts.ScriptTarget.Latest, false);
  const found = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) found.push({ text: node.moduleSpecifier.text, typeOnly: typeOnly(node) });
      return;
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [first] = node.arguments;
      if (first && ts.isStringLiteralLike(first)) found.push({ text: first.text, typeOnly: false });
    }
    // 타입 자리의 import('./x.js').T
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) found.push({ text: node.argument.literal.text, typeOnly: true });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function resolve(from, specifier) {
  if (!specifier.startsWith('.')) return undefined;
  const base = path.posix.join(path.posix.dirname(from), specifier);
  const candidates = [base, base.replace(/\.js$/, '.ts'), base.replace(/\.mjs$/, '.mts'), `${base}.ts`, `${base}/index.ts`];
  return candidates.find((candidate) => existsSync(path.join(root, candidate)) && statSync(path.join(root, candidate)).isFile());
}

const known = new Set(files);
const imports = new Map(
  files.map((file) => [file, specifiers(file).map((s) => ({ to: resolve(file, s.text), typeOnly: s.typeOnly })).filter((s) => known.has(s.to))]),
);
const graph = new Map(files.map((file) => [file, imports.get(file).filter((s) => !s.typeOnly).map((s) => s.to)]));

// Tarjan: 둘 이상이 서로 닿는 묶음(또는 자기 자신을 부르는 파일)이 순환이다.
function cycles() {
  const index = new Map();
  const low = new Map();
  const stack = [];
  const open = new Set();
  const found = [];
  const walk = (node) => {
    index.set(node, index.size);
    low.set(node, index.get(node));
    stack.push(node);
    open.add(node);
    for (const next of graph.get(node)) {
      if (!index.has(next)) {
        walk(next);
        low.set(node, Math.min(low.get(node), low.get(next)));
      } else if (open.has(next)) low.set(node, Math.min(low.get(node), index.get(next)));
    }
    if (low.get(node) !== index.get(node)) return;
    const group = stack.splice(stack.indexOf(node));
    for (const member of group) open.delete(member);
    if (group.length > 1 || graph.get(node).includes(node)) found.push(group.sort());
  };
  for (const file of files) if (!index.has(file)) walk(file);
  return found;
}

// 그림의 `a --> b` 는 a 폴더가 b 와 b 아래의 폴더를 가져올 수 있다는 뜻이다. src 바로 아래 파일은 root.
function directions(app) {
  const readme = path.join(root, app, 'README.md');
  if (!existsSync(readme)) return [];
  const arrows = new Map();
  const block = /```mermaid\n([\s\S]*?)```/.exec(readFileSync(readme, 'utf8'))?.[1] ?? '';
  for (const line of block.split('\n').filter((l) => l.includes('-->'))) {
    const names = line.split('-->').map((name) => name.trim());
    for (const name of names) if (!arrows.has(name)) arrows.set(name, []);
    for (let i = 1; i < names.length; i++) arrows.get(names[i - 1]).push(names[i]);
  }
  const below = (start) => {
    const seen = new Set();
    const walk = (name) => {
      for (const next of arrows.get(name)) {
        if (seen.has(next)) continue;
        seen.add(next);
        walk(next);
      }
    };
    walk(start);
    return seen;
  };
  const wrong = [...arrows.keys()].filter((name) => below(name).has(name)).map((name) => `${app}/README.md: 그림의 ${name} 이 돌아서 자기에게 온다`);
  if (wrong.length) return wrong;
  const src = `${app}/src/`;
  const folder = (file) => (file.slice(src.length).includes('/') ? file.slice(src.length).split('/')[0] : 'root');
  for (const file of files.filter((f) => f.startsWith(src))) {
    const from = folder(file);
    if (!arrows.has(from)) {
      wrong.push(`${file}: ${from} 폴더가 ${app}/README.md 의 그림에 없다`);
      continue;
    }
    const allowed = below(from);
    for (const { to } of imports.get(file).filter((s) => s.to.startsWith(src))) {
      if (folder(to) !== from && !allowed.has(folder(to))) wrong.push(`${file} -> ${to}: ${from} 은 ${folder(to)} 을 가져올 수 없다`);
    }
  }
  return wrong;
}

const found = cycles();
for (const group of found) {
  console.error(`순환 import (${group.length}개 파일):`);
  for (const file of group) {
    const inside = graph.get(file).filter((to) => group.includes(to));
    console.error(`  ${file} -> ${inside.join(', ')}`);
  }
}
const upward = LAYERED.flatMap(directions);
for (const line of upward) console.error(line);
if (found.length || upward.length) process.exit(1);
console.log(`순환 import·폴더 방향 위반 없음 (파일 ${files.length}개)`);
