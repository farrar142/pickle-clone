// 만들기 op(명세 18 §3): `{ format, title, lang, content }` 를 받아 파일 바이트를 낸다.
import { ExtractFailure } from '../error.js';
import { MAKE_LIMITS, parseRequest } from './content.js';
import { makeDocx } from './docx.js';
import { makeHwpx } from './hwpx.js';
import { makePdf } from './pdf.js';
import { makePptx } from './pptx.js';
import { makeXlsx } from './xlsx.js';

export async function makeDocument(bytes: Uint8Array): Promise<Uint8Array> {
  const request = parseRequest(bytes);
  const out = await (() => {
    switch (request.format) {
      case 'docx':
        return makeDocx(request.title, request.blocks, request.lang);
      case 'hwpx':
        return makeHwpx(request.title, request.blocks, request.lang);
      case 'pdf':
        return makePdf(request.title, request.blocks, request.lang);
      case 'pptx':
        return makePptx(request.title, request.slides, request.lang);
      case 'xlsx':
        return makeXlsx(request.title, request.sheets);
    }
  })();
  if (out.byteLength > MAKE_LIMITS.bytes) throw new ExtractFailure('too_big');
  return out;
}
