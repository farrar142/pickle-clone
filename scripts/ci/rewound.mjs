#!/usr/bin/env node
// `messages` 를 읽는 SQL 에 되돌린 말을 거르는 조건(`notRewound`, 직접 쓴 SQL 은 `rewound_at`)이 빠지면 실패한다(명세 18 §5).
// 되돌린 말까지 봐야 하는 읽기(멱등 키 찾기)는 같은 줄이나 바로 윗줄에 `// rewound-ok: 이유` 를 적는다.
//   node scripts/ci/rewound.mjs [뿌리]
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const root = path.resolve(process.argv[2] ?? '.');
const READS = new Set(['from', 'innerJoin', 'leftJoin', 'rightJoin', 'fullJoin']);
const RAW = /\b(FROM|JOIN)\s+messages\b/i;

const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'server'], { cwd: root, encoding: 'utf8' })
  .split('\0')
  .filter((file) => /\/src\/.*\.ts$/.test(file) && existsSync(path.join(root, file)));

/** 호출 사슬(`db.select().from(x).where(y)`)의 가장 바깥. */
function chain(node) {
  let n = node;
  while (n.parent && (ts.isPropertyAccessExpression(n.parent) || (ts.isCallExpression(n.parent) && n.parent.expression === n))) n = n.parent;
  return n;
}

const found = [];
for (const file of files) {
  const text = readFileSync(path.join(root, file), 'utf8');
  if (!/\bmessages\b/.test(text)) continue;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const lines = text.split('\n');
  const check = (at, whole, pattern) => {
    const line = source.getLineAndCharacterOfPosition(at.getStart()).line;
    if (pattern.test(whole.getText()) || /rewound-ok: \S/.test(`${lines[line - 1] ?? ''}\n${lines[line]}`)) return;
    found.push(`${file}:${line + 1}`);
  };
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && READS.has(node.expression.name.text) && node.arguments[0] && ts.isIdentifier(node.arguments[0]) && node.arguments[0].text === 'messages') {
      check(node.arguments[0], chain(node), /\bnotRewound\b/);
    }
    if ((ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateExpression(node)) && RAW.test(node.getText())) {
      check(node, node, /\brewound_at\b|\bnotRewoundSql\(/);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
}

if (found.length > 0) {
  console.error(`되돌린 말을 거르지 않는 messages 읽기:\n${found.join('\n')}`);
  process.exit(1);
}
