// 대화 차례가 첨부를 보는 곳(명세 15 §3.4). 내용을 싣는 것과 여는 도구는 여기에 더한다.
import { material } from '@pickle/agent';
import { saidText } from '@pickle/protocol';

interface Attached {
  artifactId: string;
  name: string;
}

/** 모델 이력에 싣는 사용자 말. 첨부는 `[첨부] 이름 (id)` 한 줄씩 붙고, 파일 이름은 바깥 글이다. */
export function saidWithAttachments(body: unknown): string {
  const list = (body as { attachments?: Attached[] } | null | undefined)?.attachments ?? [];
  return [saidText(body), ...list.map((a) => `[첨부] ${material(a.name)} (${a.artifactId})`)].filter(Boolean).join('\n');
}
