import type { Bundle } from './bundle.js';

/** MCP 서버 추가 카드(명세 19 §4). 새 앱은 상태만 읽어 직접 그리고, 이 번들은 옛 앱이 글로 보인다. */
export const MCP_ADD_CARD_BUNDLE: Bundle = {
  "schema": 1,
  "name": "mcp-add-card",
  "version": 1,
  "root": {
    "type": "Card",
    "children": [
      {
        "type": "Text",
        "text": "{{ state.name }}",
        "style": "title"
      },
      {
        "type": "Text",
        "text": "{{ state.host }}"
      },
      {
        "type": "Text",
        "text": "{{ state.url }}",
        "style": "caption"
      },
      {
        "type": "Text",
        "text": "{{ state.statusText }}",
        "style": "caption",
        "visible": "state.statusText != null"
      },
      {
        "type": "Text",
        "text": "앱을 업데이트해 주세요",
        "style": "caption",
        "visible": "state.status == 'open'"
      }
    ]
  }
} as Bundle;
export const MCP_ADD_CARD_REF = 'mcp-add-card@1';
