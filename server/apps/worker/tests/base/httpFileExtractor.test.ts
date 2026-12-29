import { describe, expect, it } from 'vitest';
import { FileFaultError } from '@pickle/core/base/fileExtractor.js';
import { httpFileExtractor } from '@pickle/core/base/httpFileExtractor.js';

const file = { id: 'a', name: '계약서 1.pdf', mime: 'application/pdf', bytes: new Uint8Array([1, 2, 3]) };

describe('풀이기 호출', () => {
  it('일마다 주소와 파일을 보내고, 파일 탓과 장애를 가른다', async () => {
    const calls: string[] = [];
    let answer = () => Response.json({ kind: 'pdf', pages: 2, encrypted: false });
    const x = httpFileExtractor('http://extractor:8096', async (url, init) => {
      calls.push(`${String(url)} ${(init!.body as Uint8Array).byteLength}`);
      return answer();
    });
    expect(await x.probe(file)).toEqual({ kind: 'pdf', pages: 2, encrypted: false });
    answer = () => new Response(new Uint8Array([9, 9]), { headers: { 'content-type': 'application/octet-stream' } });
    expect(await x.pages(file, 1, 2)).toEqual(new Uint8Array([9, 9]));
    expect(calls).toEqual([
      'http://extractor:8096/v1/probe?name=%EA%B3%84%EC%95%BD%EC%84%9C+1.pdf 3',
      'http://extractor:8096/v1/pages?name=%EA%B3%84%EC%95%BD%EC%84%9C+1.pdf&from=1&to=2 3',
    ]);
    answer = () => Response.json({ code: 'encrypted' }, { status: 422 });
    await expect(x.image(file)).rejects.toEqual(new FileFaultError('encrypted'));
    answer = () => Response.json({ code: 'busy' }, { status: 503 });
    await expect(x.image(file)).rejects.not.toBeInstanceOf(FileFaultError);
  });
});
