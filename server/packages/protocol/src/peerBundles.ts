// 피클끼리 대화의 카드 번들. 원본은 schema/fixtures/bundles 와 같다.
import type { Bundle } from './bundle.js';

export const PEER_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "peer-card",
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
        "text": "{{ state.firstLine }}"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "caption"
      },
      {
        "type": "Text",
        "text": "{{ state.peerText }}",
        "visible": "state.peerText != null"
      },
      {
        "type": "Text",
        "text": "{{ state.peerSource }}",
        "style": "caption",
        "visible": "state.peerText != null"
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
        "type": "PeerActions",
        "visible": "state.status == 'open'",
        "children": [
          {
            "type": "Button",
            "text": "{{ state.approveLabel }}",
            "onTap": {
              "action": "answerPeer",
              "proposalId": "{{ state.proposalId }}",
              "version": "{{ state.version }}",
              "approve": true
            },
            "style": "primary",
            "visible": "state.proposalId != null"
          },
          {
            "type": "Button",
            "text": "{{ state.rejectLabel }}",
            "onTap": {
              "action": "answerPeer",
              "proposalId": "{{ state.proposalId }}",
              "version": "{{ state.version }}",
              "approve": false
            },
            "style": "secondary",
            "visible": "state.proposalId != null"
          },
          {
            "type": "Button",
            "text": "답하기",
            "onTap": {
              "action": "openPeer",
              "errandId": "{{ state.errandId }}"
            },
            "style": "primary",
            "visible": "state.proposalId == null"
          },
          {
            "type": "Button",
            "text": "자세히",
            "onTap": {
              "action": "openPeer",
              "errandId": "{{ state.errandId }}"
            },
            "style": "secondary",
            "visible": "state.proposalId != null"
          }
        ],
        "fallback": {
          "type": "Text",
          "text": "앱을 업데이트하면 답할 수 있어요",
          "style": "caption"
        }
      },
      {
        "type": "PeerActions",
        "visible": "state.status != 'open'",
        "children": [
          {
            "type": "Button",
            "text": "자세히",
            "onTap": {
              "action": "openPeer",
              "errandId": "{{ state.errandId }}"
            },
            "style": "secondary"
          }
        ]
      }
    ]
  }
} as Bundle;

export const PEER_RESULT_BUNDLE: Bundle = {
  "schema": 1,
  "name": "peer-result",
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
        "text": "{{ state.outcome }}"
      },
      {
        "type": "Text",
        "text": "{{ state.peerText }}",
        "visible": "state.peerText != null"
      },
      {
        "type": "Text",
        "text": "{{ state.peerSource }}",
        "style": "caption",
        "visible": "state.peerText != null"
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
        "type": "PeerActions",
        "children": [
          {
            "type": "Button",
            "text": "자세히",
            "onTap": {
              "action": "openPeer",
              "errandId": "{{ state.errandId }}"
            },
            "style": "secondary"
          }
        ]
      }
    ]
  }
} as Bundle;

export const PEER_CARD_REF = 'peer-card@1';
export const PEER_RESULT_CARD_REF = 'peer-result@1';
/** 피클끼리 대화 카드인지(주 대화 이력에 상대의 말을 싣지 않게 하는 곳이 쓴다). */
export const isPeerCardRef = (ref: string): boolean => ref === PEER_CARD_REF || ref === PEER_RESULT_CARD_REF;

/** `peer-card` 가 읽는 상태. 글은 모두 서버가 짓는다. */
export interface PeerCardState {
  errandId: string;
  title: string;
  firstLine: string;
  statusText: string;
  /** `open` 은 내가 답해야 할 때만이다. */
  status: 'open' | 'waiting' | 'closed';
  peerText: string | null;
  peerSource: string | null;
  rows: Array<{ label: string; value: string }>;
  /** 확인이면 제안 id, 질문이면 null. */
  proposalId: string | null;
  version: number;
  approveLabel: string;
  rejectLabel: string;
}

/** `peer-result` 가 읽는 상태. */
export interface PeerResultCardState {
  errandId: string;
  title: string;
  outcome: string;
  peerText: string | null;
  peerSource: string | null;
  rows: Array<{ label: string; value: string }>;
}
