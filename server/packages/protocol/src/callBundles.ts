import type { Bundle } from './bundle.js';

// 일곱째 조각의 카드(명세 07 §12). `schema/fixtures/bundles` 의 같은 이름 파일과 같아야 한다.

export const PHONE_CALL_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "phone-call-card",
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
        "type": "Text",
        "text": "{{ state.body }}"
      },
      {
        "type": "Column",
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
        "text": "{{ state.statusText }}",
        "style": "caption",
        "visible": "state.statusText != null"
      },
      {
        "type": "PhoneActions",
        "visible": "state.status == 'open'",
        "children": [
          {
            "type": "Button",
            "text": "{{ state.approveLabel }}",
            "onTap": {
              "action": "approveAction",
              "actionId": "{{ state.actionId }}",
              "version": "{{ state.version }}"
            },
            "style": "primary"
          },
          {
            "type": "Button",
            "text": "취소",
            "onTap": {
              "action": "dismissAction",
              "actionId": "{{ state.actionId }}",
              "version": "{{ state.version }}"
            },
            "style": "secondary"
          }
        ],
        "fallback": {
          "type": "Text",
          "text": "앱을 업데이트하면 걸 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
};

export const PHONE_CALL_CARD_V2_BUNDLE: Bundle = {
  "schema": 1,
  "name": "phone-call-card",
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
        "type": "Text",
        "text": "{{ state.body }}"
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
        "text": "{{ state.statusText }}",
        "style": "resultAnswered",
        "visible": "state.status == 'done'"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "resultNo",
        "visible": "state.status == 'dismissed' || state.status == 'expired'"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "resultFail",
        "visible": "state.status == 'failed'"
      },
      {
        "type": "PhoneActions",
        "visible": "state.status == 'open'",
        "children": [
          {
            "type": "Button",
            "text": "{{ state.approveLabel }}",
            "onTap": {
              "action": "approveAction",
              "actionId": "{{ state.actionId }}",
              "version": "{{ state.version }}"
            },
            "style": "primary"
          },
          {
            "type": "Button",
            "text": "걸지 않기",
            "onTap": {
              "action": "dismissAction",
              "actionId": "{{ state.actionId }}",
              "version": "{{ state.version }}"
            },
            "style": "secondary"
          }
        ],
        "fallback": {
          "type": "Text",
          "text": "앱을 업데이트하면 걸 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
};

export const PHONE_CALL_CARD_V3_BUNDLE: Bundle = {
  "schema": 1,
  "name": "phone-call-card",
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
        "type": "Column",
        "spacing": 4,
        "children": [
          {
            "type": "Row",
            "spacing": 8,
            "children": [
              {
                "type": "Text",
                "text": "상대",
                "style": "caption"
              },
              {
                "type": "Text",
                "text": "{{ state.name }}"
              }
            ]
          },
          {
            "type": "Row",
            "spacing": 8,
            "children": [
              {
                "type": "Text",
                "text": "번호",
                "style": "caption"
              },
              {
                "type": "Text",
                "text": "{{ state.number }}",
                "style": "number"
              }
            ]
          }
        ]
      },
      {
        "type": "Text",
        "text": "{{ state.sourceTitle }}",
        "style": "link",
        "visible": "state.sourceUrl != null",
        "onTap": {
          "action": "openUrl",
          "url": "{{ state.sourceUrl }}"
        }
      },
      {
        "type": "Text",
        "text": "{{ state.sourceUrl }}",
        "style": "caption",
        "visible": "state.sourceUrl != null",
        "onTap": {
          "action": "openUrl",
          "url": "{{ state.sourceUrl }}"
        }
      },
      {
        "type": "Text",
        "text": "{{ state.sourceTitle }}",
        "style": "caption",
        "visible": "state.sourceUrl == null && state.sourceTitle != null"
      },
      {
        "type": "Text",
        "text": "직접 적어 준 번호",
        "style": "caption",
        "visible": "state.sourceUrl == null && state.sourceTitle == null && state.number != ''"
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
        "text": "{{ state.warning }}",
        "style": "negative",
        "visible": "state.warning != null && state.status == 'open'"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "resultAnswered",
        "visible": "state.status == 'done'"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "resultNo",
        "visible": "state.status == 'dismissed' || state.status == 'expired'"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "resultFail",
        "visible": "state.status == 'failed'"
      },
      {
        "type": "RealPhoneActions",
        "visible": "state.status == 'open'",
        "children": [
          {
            "type": "Switch",
            "name": "shareNumber",
            "text": "내 번호를 알려 줘도 돼요"
          },
          {
            "type": "Text",
            "text": "지금은 밤이에요",
            "style": "caption",
            "visible": "state.when == 'morning'"
          },
          {
            "type": "Button",
            "text": "{{ state.approveLabel }}",
            "onTap": {
              "action": "approveAction",
              "actionId": "{{ state.actionId }}",
              "version": "{{ state.version }}",
              "cardVersion": 3,
              "when": "{{ state.when }}"
            },
            "style": "primary"
          },
          {
            "type": "NightCallButton",
            "text": "지금 걸기",
            "visible": "state.when == 'morning'",
            "onTap": {
              "action": "approveAction",
              "actionId": "{{ state.actionId }}",
              "version": "{{ state.version }}",
              "cardVersion": 3,
              "when": "nightNow"
            },
            "style": "secondary"
          },
          {
            "type": "Button",
            "text": "안 걸기",
            "onTap": {
              "action": "dismissAction",
              "actionId": "{{ state.actionId }}",
              "version": "{{ state.version }}"
            },
            "style": "secondary"
          }
        ],
        "fallback": {
          "type": "Text",
          "text": "앱을 업데이트하면 걸 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
};

export const PHONE_QUESTION_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "phone-question-card",
  "version": 1,
  "root": {
    "type": "Card",
    "children": [
      {
        "type": "Text",
        "text": "연습 전화",
        "style": "title"
      },
      {
        "type": "PhoneQuestion",
        "phoneCallId": "{{ state.phoneCallId }}",
        "questionId": "{{ state.questionId }}",
        "question": "{{ state.question }}",
        "status": "{{ state.status }}",
        "doneText": "{{ state.doneText }}",
        "fallback": {
          "type": "Text",
          "text": "앱을 업데이트하면 답할 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
};

/** 실제 전화의 질문 카드. 제목만 다르다. */
export const PHONE_QUESTION_CARD_V2_BUNDLE: Bundle = {
  "schema": 1,
  "name": "phone-question-card",
  "version": 2,
  "root": {
    "type": "Card",
    "children": [
      {
        "type": "Text",
        "text": "전화 대행",
        "style": "title"
      },
      {
        "type": "PhoneQuestion",
        "phoneCallId": "{{ state.phoneCallId }}",
        "questionId": "{{ state.questionId }}",
        "question": "{{ state.question }}",
        "status": "{{ state.status }}",
        "doneText": "{{ state.doneText }}",
        "fallback": {
          "type": "Text",
          "text": "앱을 업데이트하면 답할 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
};

export const PHONE_CALL_CARD_REF = 'phone-call-card@2';
export const PHONE_REAL_CALL_CARD_REF = 'phone-call-card@3';
export const PHONE_QUESTION_CARD_REF = 'phone-question-card@1';
export const PHONE_REAL_QUESTION_CARD_REF = 'phone-question-card@2';
