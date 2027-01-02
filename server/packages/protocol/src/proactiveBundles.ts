import type { Bundle } from './bundle.js';

// 여섯째 조각의 카드(명세 06 §10). `schema/fixtures/bundles` 의 같은 이름 파일과 같아야 한다.

export const CONNECT_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "connect-card",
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
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "caption",
        "visible": "state.statusText != null"
      },
      {
        "type": "PendingActions",
        "visible": "state.status == 'open'",
        "children": [
          {
            "type": "Button",
            "text": "{{ state.buttonLabel }}",
            "onTap": {
              "action": "openConnect",
              "actionId": "{{ state.actionId }}",
              "provider": "{{ state.provider }}"
            },
            "style": "primary",
            "visible": "state.provider != null"
          },
          {
            "type": "Button",
            "text": "나중에",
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
          "text": "앱을 업데이트하면 연결할 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
} as Bundle;

export const CALENDAR_ADD_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "calendar-add-card",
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
        "text": "{{ state.source }}",
        "style": "caption",
        "visible": "state.source != null"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "caption",
        "visible": "state.statusText != null"
      },
      {
        "type": "PendingActions",
        "visible": "state.status == 'open' || state.status == 'failed'",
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
            "text": "닫기",
            "onTap": {
              "action": "dismissAction",
              "actionId": "{{ state.actionId }}",
              "version": "{{ state.version }}"
            },
            "style": "secondary",
            "visible": "state.status == 'open'"
          }
        ],
        "fallback": {
          "type": "Text",
          "text": "앱을 업데이트하면 넣을 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
} as Bundle;

export const BRIEFING_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "briefing-card",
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
        "type": "Column",
        "forEach": "state.sections",
        "as": "section",
        "spacing": 4,
        "children": [
          {
            "type": "Text",
            "text": "{{ section.title }}",
            "style": "caption"
          },
          {
            "type": "Column",
            "forEach": "section.lines",
            "as": "line",
            "children": [
              {
                "type": "Text",
                "text": "{{ line }}"
              }
            ]
          }
        ]
      },
      {
        "type": "Text",
        "text": "{{ state.note }}",
        "style": "caption",
        "visible": "state.note != null"
      }
    ]
  }
} as Bundle;

/** #609: 끝난 상태·금액·바깥 글을 구분한다. */
export const CALENDAR_ADD_CARD_V2_BUNDLE: Bundle = {
  "schema": 1,
  "name": "calendar-add-card",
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
        "type": "Column",
        "style": "quote",
        "visible": "state.source != null",
        "children": [
          {
            "type": "Text",
            "text": "{{ state.source }}",
            "style": "caption"
          },
          {
            "type": "Text",
            "text": "{{ state.quote }}",
            "visible": "state.quote != null"
          }
        ]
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
        "visible": "state.statusText != null && state.status != 'done' && state.status != 'dismissed' && state.status != 'expired' && state.status != 'failed'"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "resultOk",
        "visible": "state.statusText != null && state.status == 'done'"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "resultNo",
        "visible": "state.statusText != null && (state.status == 'dismissed' || state.status == 'expired')"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "resultFail",
        "visible": "state.statusText != null && state.status == 'failed'"
      },
      {
        "type": "PendingActions",
        "visible": "state.status == 'open' || state.status == 'failed'",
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
            "text": "넣지 않기",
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
          "text": "앱을 업데이트하면 넣을 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
} as Bundle;

/** 명세 21 §7: 카드 없이 한 일의 「되돌리기」 카드에는 「넣지 않기」가 없다. */
export const CALENDAR_ADD_CARD_V3_BUNDLE: Bundle = JSON.parse(
  JSON.stringify(CALENDAR_ADD_CARD_V2_BUNDLE)
    .replace('"version":2', '"version":3')
    .replace('"text":"넣지 않기"', '"text":"넣지 않기","visible":"state.undo != true"'),
) as Bundle;

/** #609: 끝난 상태·금액·바깥 글을 구분한다. */
export const CONNECT_CARD_V2_BUNDLE: Bundle = {
  "schema": 1,
  "name": "connect-card",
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
        "type": "Text",
        "text": "{{ state.scopeText }}",
        "style": "caption",
        "visible": "state.scopeText != null"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "caption",
        "visible": "state.statusText != null"
      },
      {
        "type": "PendingActions",
        "visible": "state.status == 'open'",
        "children": [
          {
            "type": "Button",
            "text": "{{ state.buttonLabel }}",
            "onTap": {
              "action": "openConnect",
              "actionId": "{{ state.actionId }}",
              "provider": "{{ state.provider }}"
            },
            "style": "primary",
            "visible": "state.provider != null"
          },
          {
            "type": "Button",
            "text": "나중에",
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
          "text": "앱을 업데이트하면 연결할 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
} as Bundle;

/** #609: 끝난 상태·금액·바깥 글을 구분한다. */
export const BRIEFING_CARD_V2_BUNDLE: Bundle = {
  "schema": 1,
  "name": "briefing-card",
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
        "type": "Column",
        "forEach": "state.sections",
        "as": "section",
        "spacing": 4,
        "children": [
          {
            "type": "Text",
            "text": "{{ section.title }}",
            "style": "caption"
          },
          {
            "type": "Column",
            "visible": "section.external != true",
            "children": [
              {
                "type": "Column",
                "forEach": "section.lines",
                "as": "line",
                "children": [
                  {
                    "type": "Text",
                    "text": "{{ line }}"
                  }
                ]
              }
            ]
          },
          {
            "type": "Column",
            "style": "quote",
            "visible": "section.external == true",
            "children": [
              {
                "type": "Text",
                "text": "바깥에서 온 내용",
                "style": "caption"
              },
              {
                "type": "Column",
                "forEach": "section.lines",
                "as": "line",
                "children": [
                  {
                    "type": "Text",
                    "text": "{{ line }}"
                  }
                ]
              }
            ]
          }
        ]
      },
      {
        "type": "Text",
        "text": "{{ state.note }}",
        "style": "caption",
        "visible": "state.note != null"
      }
    ]
  }
} as Bundle;

/** 피클이 권하는 자동화(명세 06 §4). 단추가 `answerPermission` 인 것은 이 카드를 모르는 앱도 보내는 동작이라서다. */
export const OFFER_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "offer-card",
  "version": 1,
  "root": {
    "type": "Card",
    "children": [
      {
        "type": "Text",
        "text": "{{ state.text }}"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "resultOk",
        "visible": "state.statusText != null && state.status == 'done'"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "caption",
        "visible": "state.statusText != null && state.status != 'done'"
      },
      {
        "type": "Column",
        "spacing": 8,
        "visible": "state.status == 'open'",
        "children": [
          {
            "type": "Button",
            "text": "매일 8시에 받기",
            "onTap": {
              "action": "answerPermission",
              "requestId": "{{ state.actionId }}",
              "optionId": "daily"
            },
            "style": "primary"
          },
          {
            "type": "Button",
            "text": "시각 바꾸기",
            "onTap": {
              "action": "answerPermission",
              "requestId": "{{ state.actionId }}",
              "optionId": "time"
            },
            "style": "secondary"
          },
          {
            "type": "Button",
            "text": "괜찮아요",
            "onTap": {
              "action": "answerPermission",
              "requestId": "{{ state.actionId }}",
              "optionId": "decline"
            },
            "style": "secondary"
          }
        ]
      }
    ]
  }
} as Bundle;

export const OFFER_CARD_REF = 'offer-card@1';
export const CONNECT_CARD_REF = 'connect-card@2';
/** 내용은 앱이 상태에서 직접 그린다(`MailChangeCard`). 이 종류를 모르는 옛 앱은 [fallback] 만 보인다. */
export const MAIL_CHANGE_CARD_BUNDLE: Bundle = {
  schema: 1,
  name: 'mail-change-card',
  version: 1,
  root: { type: 'Card', children: [{ type: 'MailChange', fallback: { type: 'Text', text: '앱을 업데이트해 주세요' } }] },
};

/** 내용은 앱이 상태에서 직접 그린다(`MailSendCard`). */
export const MAIL_SEND_CARD_BUNDLE: Bundle = {
  schema: 1,
  name: 'mail-send-card',
  version: 1,
  root: { type: 'Card', children: [{ type: 'MailSend', fallback: { type: 'Text', text: '앱을 업데이트해 주세요' } }] },
};

export const CALENDAR_ADD_CARD_REF = 'calendar-add-card@3';
export const MAIL_SEND_CARD_REF = 'mail-send-card@1';
export const MAIL_CHANGE_CARD_REF = 'mail-change-card@1';
export const BRIEFING_CARD_REF = 'briefing-card@2';

/** 먼저 말하기의 제안 단추(명세 22 §4). 말은 위의 말풍선에 있다. */
export const SUGGESTION_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "suggestion-card",
  "version": 1,
  "root": {
    "type": "Card",
    "children": [
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "caption",
        "visible": "state.statusText != null"
      },
      {
        "type": "PendingActions",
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
            "text": "괜찮아요",
            "onTap": {
              "action": "dismissAction",
              "actionId": "{{ state.actionId }}",
              "version": "{{ state.version }}"
            },
            "style": "secondary",
            "visible": "state.canDismiss == true"
          }
        ],
        "fallback": {
          "type": "Text",
          "text": "앱을 업데이트하면 누를 수 있어요",
          "style": "caption"
        }
      }
    ]
  }
} as Bundle;
