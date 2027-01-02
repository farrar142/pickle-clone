// MCP 연결이 서버 코드에서 만드는 글의 언어(명세 16 §10). 사용자에게 하는 말은 「…요」로 끝나고 모델에게 하는 말은 「…다」로 끝난다.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { savedKeyText } from '@pickle/core/mcp/say.js';
import { LOCALES, localize } from '@pickle/protocol';

const server = join(import.meta.dirname, '../../../..');
const FILES = [
  ...readdirSync(join(server, 'packages/core/src/mcp'), { recursive: true, encoding: 'utf8' }).map((f) => `packages/core/src/mcp/${f}`).filter((f) => f.endsWith('.ts')),
  'packages/core/src/task/consent.ts',
  'apps/worker/src/run/loop/consent.ts',
  'apps/worker/src/run/loop/login.ts',
  'apps/worker/src/run/mcpFind.ts',
  'apps/api/src/routes/mcp.ts',
];

/** 파일의 문자열. 틀의 빈칸은 이름으로 채우고, 같은 파일에서 틀로 만든 값은 그 틀을 편다. */
function strings(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(join(server, file), 'utf8'), ts.ScriptTarget.Latest, true);
  const templates = new Map<string, ts.TemplateExpression>();
  const found: ts.Node[] = [];
  const walk = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isTemplateExpression(node.initializer)) templates.set(node.name.text, node.initializer);
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) found.push(node);
    ts.forEachChild(node, walk);
  };
  walk(source);
  const render = (node: ts.Node): string => {
    if (ts.isStringLiteralLike(node)) return node.text;
    const t = node as ts.TemplateExpression;
    return t.head.text + t.templateSpans.map((s) => (ts.isIdentifier(s.expression) && templates.has(s.expression.text) ? render(templates.get(s.expression.text)!) : 'Zeta') + s.literal.text).join('');
  };
  return found.map(render);
}

const left = (texts: string[]) => LOCALES.filter((l) => l !== 'ko').flatMap((l) => texts.filter((t) => /[가-힣]/.test(localize(l, t))).map((t) => `${l}: ${t}`));

describe('MCP 연결이 서버에서 만드는 글', () => {
  it('네 언어 모두에 한국어가 남지 않는다', () => {
    const said = FILES.flatMap(strings).filter((t) => /요[.?!]?$/.test(t));
    expect(said.length).toBeGreaterThan(20);
    expect(left(said)).toEqual([]);
  });

  it('이름과 문장이 끼는 줄과 작업 제목도 옮긴다', () => {
    expect(
      left([
        savedKeyText({ label: '비밀 정보', fits: true, host: 'mcp.example.com' }),
        // 못 찾았다는 줄은 되물음까지 한 줄이고 아래에 MCP 안내가 붙는다(find.ts `missedText`).
        ...['로그인해서 쓰는 사이트면 사이트 주소를 알려 주세요. 그런 곳이 아니면 연결 요청을 남겨 둘까요?', '연결 요청을 남겨 둘까요?'].map((ask) => `「Zeta」의 주소를 찾지 못했어요. ${ask}\nMCP 주소를 알고 있으면 알려 주셔도 돼요.`),
        'Zeta 연결 주소 찾기',
      ]),
    ).toEqual([]);
  });
});
