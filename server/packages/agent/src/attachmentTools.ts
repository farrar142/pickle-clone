import type { ToolSet } from 'ai';

/** 지난 첨부를 다시 보고 찾는 도구 `open_attachment`·`find_attachments`(명세 15 §3.4). 만들기 전에는 모델에 아무것도 주지 않는다. */
export function attachmentToolSet(): ToolSet {
  return {};
}
