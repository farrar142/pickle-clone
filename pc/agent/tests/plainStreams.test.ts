import { describe, expect, it } from 'vitest';
import { decodeOutput } from '../src/command/execute.js';

const XML = '<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">';

describe('PowerShell 이 CLIXML 로 적은 stderr', () => {
  it('오류 글만 남기고 진행 표시는 버린다', () => {
    const progress = '<Obj S="progress" RefId="0"><MS><PR N="Record"><AV>Preparing modules for first use.</AV></PR></MS></Obj>';
    const output = `앞\r\n#< CLIXML\r\n뒤\r\n${XML}${progress}<S S="Error">a &lt; b &amp;_x000D__x000A_</S><S S="Error">시험 오류 글_x000D__x000A_</S></Objs>`;
    expect(decodeOutput(Buffer.from(output))).toBe('앞\r\n뒤\r\na < b &\r\n시험 오류 글\r\n');
  });

  it('CLIXML 머리글이 없으면 그대로다', () => {
    const output = `${XML}<S S="Error">x</S></Objs>`;
    expect(decodeOutput(Buffer.from(output))).toBe(output);
  });
});
