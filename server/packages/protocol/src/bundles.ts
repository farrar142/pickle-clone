import { createHash } from 'node:crypto';
import type { Bundle } from './bundle.js';

/** 서버가 내려주는 UI 번들 원본(`GET /v1/bundles/{이름@버전}`). 앱 해석기 시험과 같은 원본이다(schema/fixtures/bundles). */
export const TASK_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "task-card",
  "version": 1,
  "root": {
    "type": "Card",
    "children": [
      {
        "type": "Text",
        "text": "{{ state.title }}",
        "style": "title"
      },
      {
        "type": "Row",
        "visible": "state.status == 'running'",
        "spacing": 4,
        "children": [
          {
            "type": "Text",
            "text": "{{ state.currentLabel }}"
          },
          {
            "type": "Text",
            "text": "· {{ fmtElapsed(state.startedAt, now) }}",
            "style": "caption"
          }
        ]
      },
      {
        "type": "Text",
        "text": "준비하는 중",
        "visible": "state.status == 'queued' || state.status == 'provisioning'"
      },
      {
        "type": "Text",
        "text": "그동안 다른 얘기 하셔도 돼요",
        "style": "caption",
        "visible": "state.status == 'running'"
      },
      {
        "type": "Text",
        "text": "완료 · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'succeeded'"
      },
      {
        "type": "Text",
        "text": "실패 · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'failed' && state.finishedAt != null"
      },
      {
        "type": "Text",
        "text": "실패",
        "visible": "state.status == 'failed' && state.finishedAt == null"
      }
    ]
  }
} as Bundle;

export const SERVER_BUNDLES: Readonly<Record<string, Bundle>> = { 'task-card@1': TASK_CARD_BUNDLE };

/** 작업 카드가 가리키는 번들 참조. */
export const TASK_CARD_REF = 'task-card@1';

/** 번들 본문의 ETag(강한 검증자). 같은 본문이면 같은 값. */
export function bundleEtag(bundle: Bundle): string {
  return `"${createHash('sha256').update(JSON.stringify(bundle)).digest('hex').slice(0, 32)}"`;
}
