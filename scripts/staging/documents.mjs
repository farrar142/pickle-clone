// 문서 네 형식: 만들기·받아서 다시 읽기(명세 18 §14, 항목 19).
import { inflateRawSync } from 'node:zlib';

/** 이 항목이 초대 코드로 가입하는 사용자 이름. `client(이름)` 으로 쓴다. */
export const users = ['documents'];

/** 스텁 모델이 문서에 넣는 글(`devLlmDocuments.ts`). */
const WORDS = ['회의 안건', '会議の議題'];
const FORMATS = ['docx', 'xlsx', 'pptx', 'pdf'];

/** zip(docx·xlsx·pptx) 안의 XML 글을 모두 잇는다. */
export function zipText(bytes) {
  const buf = Buffer.from(bytes);
  const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('zip 이 아니다');
  let at = buf.readUInt32LE(end + 16);
  let text = '';
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    const [method, size] = [buf.readUInt16LE(at + 10), buf.readUInt32LE(at + 20)];
    const nameLength = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    if (name.endsWith('.xml')) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + size);
      text += (method === 8 ? inflateRawSync(data) : data).toString('utf8');
    }
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32);
  }
  return text;
}

/** 받는 것: `{ client, api, signal, prefix, run }`. */
export async function documentsCheck({ client }) {
  const c = await client('documents');
  for (const format of FORMATS) {
    const from = c.say(`문서 시험 ${format} 만들어 줘`);
    const found = await c.next(from, (f) => f.type === 'message.created' && f.payload.message.kind === 'file' && f.payload.message.body.name.endsWith(`.${format}`) && f.payload.message.body, `${format} 파일`);
    const { artifactId, size } = found;
    const data = await c.download(`/v1/artifacts/${artifactId}/download`);
    if (data.byteLength !== size) throw new Error(`${format}: 받은 크기가 다르다`);
    if (format === 'pdf') {
      // PDF 의 글은 글꼴 번호로 적혀 여기서 읽지 못한다. 글자는 extractor 시험이 본다.
      if (Buffer.from(data.subarray(0, 5)).toString() !== '%PDF-') throw new Error('pdf: PDF 가 아니다');
    } else {
      const text = zipText(data);
      for (const word of WORDS) if (!text.includes(word)) throw new Error(`${format}: 「${word}」 이 없다`);
    }
  }
}
