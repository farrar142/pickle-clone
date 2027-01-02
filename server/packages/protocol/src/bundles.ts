import { createHash } from 'node:crypto';
import type { Bundle } from './bundle.js';
import { PHONE_NUMBERS_CARD_BUNDLE } from './phonebookCard.js';
import { SCREEN_CARD_BUNDLE } from './screens.js';
import { MCP_ADD_CARD_BUNDLE } from './mcpCard.js';
import { PROFILE_INTRO_CARD_BUNDLE } from './profile.js';
import { PHONE_CALL_CARD_BUNDLE, PHONE_CALL_CARD_V2_BUNDLE, PHONE_CALL_CARD_V3_BUNDLE, PHONE_QUESTION_CARD_BUNDLE, PHONE_QUESTION_CARD_V2_BUNDLE } from './callBundles.js';
import { PEER_CARD_BUNDLE, PEER_RESULT_BUNDLE, PEER_CARD_V2_BUNDLE, PEER_RESULT_V2_BUNDLE } from './peerBundles.js';
import { BRIEFING_CARD_BUNDLE, CALENDAR_ADD_CARD_BUNDLE, CONNECT_CARD_BUNDLE, CONNECT_CARD_V2_BUNDLE, CALENDAR_ADD_CARD_V2_BUNDLE, CALENDAR_ADD_CARD_V3_BUNDLE, BRIEFING_CARD_V2_BUNDLE, OFFER_CARD_BUNDLE, MAIL_CHANGE_CARD_BUNDLE, MAIL_SEND_CARD_BUNDLE, SUGGESTION_CARD_BUNDLE } from './proactiveBundles.js';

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

/** `task-card@1` 에 허락 대기 줄을 더한 판. 새 작업 카드는 이것을 가리키고, 있던 카드는 `@1` 그대로다. */
export const TASK_CARD_V2_BUNDLE: Bundle = {
  "schema": 1,
  "name": "task-card",
  "version": 2,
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
        "text": "{{ state.currentLabel }}",
        "visible": "state.status == 'awaiting_permission'"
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
        "visible": "state.status == 'succeeded' && state.declined != true"
      },
      {
        "type": "Text",
        "text": "그만뒀어요 · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'succeeded' && state.declined == true"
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

/** `task-card@2` 에 「하지 못했어요」를 더한 판. 새 작업 카드는 이것을 가리키고, 있던 카드는 그 판 그대로다. */
export const TASK_CARD_V3_BUNDLE: Bundle = {
  "schema": 1,
  "name": "task-card",
  "version": 3,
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
        "text": "{{ state.currentLabel }}",
        "visible": "state.status == 'awaiting_permission'"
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
        "visible": "state.status == 'succeeded' && state.declined != true"
      },
      {
        "type": "Text",
        "text": "그만뒀어요 · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'succeeded' && state.declined == true && state.unable != true"
      },
      {
        "type": "Text",
        "text": "하지 못했어요 · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'succeeded' && state.unable == true"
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

/** `task-card@3` 이 시작 전에도 기다리는 까닭(`currentLabel`)을 보이는 판. */
export const TASK_CARD_V4_BUNDLE: Bundle = {
  "schema": 1,
  "name": "task-card",
  "version": 4,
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
        "text": "{{ state.currentLabel }}",
        "visible": "state.status == 'awaiting_permission'"
      },
      {
        "type": "Text",
        "text": "{{ state.currentLabel }}",
        "visible": "(state.status == 'queued' || state.status == 'provisioning') && state.currentLabel != null"
      },
      {
        "type": "Text",
        "text": "준비하는 중",
        "visible": "(state.status == 'queued' || state.status == 'provisioning') && state.currentLabel == null"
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
        "visible": "state.status == 'succeeded' && state.declined != true"
      },
      {
        "type": "Text",
        "text": "그만뒀어요 · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'succeeded' && state.declined == true && state.unable != true"
      },
      {
        "type": "Text",
        "text": "하지 못했어요 · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'succeeded' && state.unable == true"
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

/** `task-card@4` 에 끝난 말을 바꿔 적는 `declinedText`(내 PC 작업)를 더한 판. */
export const TASK_CARD_V5_BUNDLE: Bundle = {
  "schema": 1,
  "name": "task-card",
  "version": 5,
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
        "text": "{{ state.currentLabel }}",
        "visible": "state.status == 'awaiting_permission'"
      },
      {
        "type": "Text",
        "text": "{{ state.currentLabel }}",
        "visible": "(state.status == 'queued' || state.status == 'provisioning') && state.currentLabel != null"
      },
      {
        "type": "Text",
        "text": "준비하는 중",
        "visible": "(state.status == 'queued' || state.status == 'provisioning') && state.currentLabel == null"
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
        "visible": "state.status == 'succeeded' && state.declined != true"
      },
      {
        "type": "Text",
        "text": "그만뒀어요 · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'succeeded' && state.declined == true && state.unable != true && state.declinedText == null"
      },
      {
        "type": "Text",
        "text": "{{ state.declinedText }} · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'succeeded' && state.declined == true && state.unable != true && state.declinedText != null"
      },
      {
        "type": "Text",
        "text": "하지 못했어요 · {{ fmtAgo(state.finishedAt, now) }}",
        "visible": "state.status == 'succeeded' && state.unable == true"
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

/** 허락 카드(둘째 조각 명세 §5). */
export const PERMISSION_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "permission-card",
  "version": 1,
  "root": {
    "type": "Column",
    "spacing": 8,
    "children": [
      {
        "type": "Card",
        "children": [
          {
            "type": "Row",
            "spacing": 8,
            "children": [
              {
                "type": "Icon",
                "emoji": "{{ state.emoji }}"
              },
              {
                "type": "Text",
                "text": "{{ state.title }}",
                "style": "title"
              }
            ]
          },
          {
            "type": "Column",
            "visible": "count(state.rows) > 0",
            "spacing": 4,
            "forEach": "state.rows",
            "as": "row",
            "children": [
              {
                "type": "Row",
                "spacing": 8,
                "children": [
                  {
                    "type": "Text",
                    "text": "{{ row.label }}",
                    "style": "caption"
                  },
                  {
                    "type": "Text",
                    "text": "{{ row.value }}"
                  }
                ]
              }
            ]
          },
          {
            "type": "Text",
            "text": "✔ {{ state.answerText }}",
            "visible": "state.status == 'answered' && state.superseded != true && state.declined != true"
          },
          {
            "type": "Text",
            "text": "✕ {{ state.answerText }}",
            "style": "negative",
            "visible": "state.status == 'answered' && state.superseded != true && state.declined == true"
          },
          {
            "type": "Text",
            "text": "↻ {{ state.answerText }}",
            "style": "caption",
            "visible": "state.status == 'answered' && state.superseded == true"
          },
          {
            "type": "Text",
            "text": "「{{ state.ignoredTap }}」 버튼은 반영하지 않았어요",
            "style": "caption",
            "visible": "state.ignoredTap != null"
          }
        ]
      },
      {
        "type": "Column",
        "visible": "state.status == 'open'",
        "spacing": 6,
        "children": [
          {
            "type": "Column",
            "forEach": "state.options",
            "as": "opt",
            "spacing": 6,
            "children": [
              {
                "type": "Button",
                "visible": "index == 0",
                "style": "primary",
                "text": "{{ opt.label }}",
                "onTap": {
                  "action": "answerPermission",
                  "requestId": "{{ state.requestId }}",
                  "optionId": "{{ opt.id }}"
                },
                "fallback": {
                  "type": "Text",
                  "text": "채팅으로 답해 주세요",
                  "style": "caption"
                }
              },
              {
                "type": "Button",
                "visible": "index > 0",
                "style": "secondary",
                "text": "{{ opt.label }}",
                "onTap": {
                  "action": "answerPermission",
                  "requestId": "{{ state.requestId }}",
                  "optionId": "{{ opt.id }}"
                },
                "fallback": {
                  "type": "Text",
                  "text": "채팅으로 답해 주세요",
                  "style": "caption"
                }
              }
            ]
          }
        ]
      }
    ]
  }
} as Bundle;

/** #609: 끝난 상태·금액·바깥 글을 구분한다. */
export const PERMISSION_CARD_V2_BUNDLE: Bundle = {
  "schema": 1,
  "name": "permission-card",
  "version": 2,
  "root": {
    "type": "Column",
    "spacing": 8,
    "children": [
      {
        "type": "Card",
        "children": [
          {
            "type": "Row",
            "spacing": 8,
            "children": [
              {
                "type": "Icon",
                "emoji": "{{ state.emoji }}"
              },
              {
                "type": "Text",
                "text": "{{ state.title }}",
                "style": "title"
              }
            ]
          },
          {
            "type": "Column",
            "visible": "count(state.rows) > 0",
            "spacing": 4,
            "forEach": "state.rows",
            "as": "row",
            "children": [
              {
                "type": "Row",
                "spacing": 8,
                "children": [
                  {
                    "type": "Text",
                    "text": "{{ row.label }}",
                    "style": "caption"
                  },
                  {
                    "type": "Text",
                    "text": "{{ row.value }}",
                    "visible": "row.kind != 'amount' || state.status != 'open'"
                  },
                  {
                    "type": "Text",
                    "text": "{{ row.value }}",
                    "style": "amount",
                    "visible": "row.kind == 'amount' && state.status == 'open'"
                  }
                ]
              }
            ]
          },
          {
            "type": "Text",
            "text": "{{ state.resultText }}",
            "style": "resultAnswered",
            "visible": "state.resultText != null && state.result == 'answered'"
          },
          {
            "type": "Text",
            "text": "{{ state.resultText }}",
            "style": "resultNo",
            "visible": "state.resultText != null && state.result == 'no'"
          },
          {
            "type": "Text",
            "text": "{{ state.resultNote }}",
            "style": "caption",
            "visible": "state.resultNote != null"
          },
          {
            "type": "Text",
            "text": "✔ {{ state.answerText }}",
            "visible": "state.status == 'answered' && state.superseded != true && state.declined != true && state.resultText == null"
          },
          {
            "type": "Text",
            "text": "✕ {{ state.answerText }}",
            "style": "negative",
            "visible": "state.status == 'answered' && state.superseded != true && state.declined == true && state.resultText == null"
          },
          {
            "type": "Text",
            "text": "↻ {{ state.answerText }}",
            "style": "caption",
            "visible": "state.status == 'answered' && state.superseded == true && state.resultText == null"
          },
          {
            "type": "Text",
            "text": "「{{ state.ignoredTap }}」 버튼은 반영하지 않았어요",
            "style": "caption",
            "visible": "state.ignoredTap != null"
          }
        ]
      },
      {
        "type": "Column",
        "visible": "state.status == 'open'",
        "spacing": 6,
        "children": [
          {
            "type": "Column",
            "forEach": "state.options",
            "as": "opt",
            "spacing": 6,
            "children": [
              {
                "type": "Button",
                "visible": "index == 0",
                "style": "primary",
                "text": "{{ opt.label }}",
                "onTap": {
                  "action": "answerPermission",
                  "requestId": "{{ state.requestId }}",
                  "optionId": "{{ opt.id }}"
                },
                "fallback": {
                  "type": "Text",
                  "text": "채팅으로 답해 주세요",
                  "style": "caption"
                }
              },
              {
                "type": "Button",
                "visible": "index > 0",
                "style": "secondary",
                "text": "{{ opt.label }}",
                "onTap": {
                  "action": "answerPermission",
                  "requestId": "{{ state.requestId }}",
                  "optionId": "{{ opt.id }}"
                },
                "fallback": {
                  "type": "Text",
                  "text": "채팅으로 답해 주세요",
                  "style": "caption"
                }
              }
            ]
          }
        ]
      }
    ]
  }
} as Bundle;

/** 비밀 입력 카드(셋째 조각 명세 §8). state 는 `@pickle/vault` 의 `VaultCardState`. */
export const VAULT_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "vault-card",
  "version": 1,
  "root": {
    "type": "SecretForm",
    "form": "{{ state.form }}",
    "requestId": "{{ state.requestId }}",
    "site": "{{ state.site }}",
    "label": "{{ state.label }}",
    "once": "{{ state.once }}",
    "status": "{{ state.status }}",
    "doneText": "{{ state.doneText }}",
    "cardLast4": "{{ state.cardLast4 }}",
    "recordId": "{{ state.recordId }}",
    "chain": "{{ state.chain }}",
    "purchase": "{{ state.purchase }}",
    "reason": "{{ state.reason }}",
    "username": "{{ state.username }}",
    "channel": "{{ state.channel }}",
    "icon": "{{ state.icon }}",
    "topHost": "{{ state.topHost }}",
    "forServer": "{{ state.forServer }}",
    "fallback": {
      "type": "Text",
      "text": "앱을 업데이트해 주세요"
    }
  }
} as Bundle;

/** 직접 조작 카드(넷째 조각 명세 §8). 앱이 네이티브로 그린다. */
export const TAKEOVER_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "takeover-card",
  "version": 1,
  "root": {
    "type": "Takeover",
    "requestId": "{{ state.requestId }}",
    "host": "{{ state.host }}",
    "reason": "{{ state.reason }}",
    "status": "{{ state.status }}",
    "holdUntil": "{{ state.holdUntil }}",
    "doneText": "{{ state.doneText }}",
    "fallback": {
      "type": "Text",
      "text": "앱을 업데이트해 주세요"
    }
  }
} as Bundle;

export const SERVER_BUNDLES: Readonly<Record<string, Bundle>> = {
  'task-card@1': TASK_CARD_BUNDLE,
  'task-card@2': TASK_CARD_V2_BUNDLE,
  'task-card@3': TASK_CARD_V3_BUNDLE,
  'task-card@4': TASK_CARD_V4_BUNDLE,
  'task-card@5': TASK_CARD_V5_BUNDLE,
  'permission-card@1': PERMISSION_CARD_BUNDLE,
  'permission-card@2': PERMISSION_CARD_V2_BUNDLE,
  'vault-card@1': VAULT_CARD_BUNDLE,
  'takeover-card@1': TAKEOVER_CARD_BUNDLE,
  'peer-card@1': PEER_CARD_BUNDLE,
  'peer-card@2': PEER_CARD_V2_BUNDLE,
  'peer-result@1': PEER_RESULT_BUNDLE,
  'peer-result@2': PEER_RESULT_V2_BUNDLE,
  'connect-card@1': CONNECT_CARD_BUNDLE,
  'connect-card@2': CONNECT_CARD_V2_BUNDLE,
  'calendar-add-card@1': CALENDAR_ADD_CARD_BUNDLE,
  'calendar-add-card@2': CALENDAR_ADD_CARD_V2_BUNDLE,
  'calendar-add-card@3': CALENDAR_ADD_CARD_V3_BUNDLE,
  'mail-change-card@1': MAIL_CHANGE_CARD_BUNDLE,
  'mail-send-card@1': MAIL_SEND_CARD_BUNDLE,
  'briefing-card@1': BRIEFING_CARD_BUNDLE,
  'briefing-card@2': BRIEFING_CARD_V2_BUNDLE,
  'offer-card@1': OFFER_CARD_BUNDLE,
  'suggestion-card@1': SUGGESTION_CARD_BUNDLE,
  'phone-call-card@1': PHONE_CALL_CARD_BUNDLE,
  'phone-call-card@2': PHONE_CALL_CARD_V2_BUNDLE,
  'phone-call-card@3': PHONE_CALL_CARD_V3_BUNDLE,
  'phone-question-card@1': PHONE_QUESTION_CARD_BUNDLE,
  'phone-question-card@2': PHONE_QUESTION_CARD_V2_BUNDLE,
  'screen-card@1': SCREEN_CARD_BUNDLE,
  'phone-numbers-card@1': PHONE_NUMBERS_CARD_BUNDLE,
  'mcp-add-card@1': MCP_ADD_CARD_BUNDLE,
  'profile-intro-card@1': PROFILE_INTRO_CARD_BUNDLE,
};

/** 작업 카드가 가리키는 번들 참조. */
export const TASK_CARD_REF = 'task-card@5';
/** 허락 카드가 가리키는 번들 참조. */
export const PERMISSION_CARD_REF = 'permission-card@2';

/** 입력 카드가 가리키는 번들 참조. */
export const VAULT_CARD_REF = 'vault-card@1';
/** 직접 조작 카드가 가리키는 번들 참조. */
export const TAKEOVER_CARD_REF = 'takeover-card@1';

/** `이름@버전` 의 번들. 버전 없이 이름만 주면 가장 높은 버전. */
export function findBundle(name: string): Bundle | undefined {
  if (Object.hasOwn(SERVER_BUNDLES, name)) return SERVER_BUNDLES[name];
  return Object.values(SERVER_BUNDLES)
    .filter((b) => b.name === name)
    .sort((a, b) => b.version - a.version)[0];
}

/** 번들 본문의 ETag(강한 검증자). 같은 본문이면 같은 값. */
export function bundleEtag(bundle: Bundle): string {
  return `"${createHash('sha256').update(JSON.stringify(bundle)).digest('hex').slice(0, 32)}"`;
}
