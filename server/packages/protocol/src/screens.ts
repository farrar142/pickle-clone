import type { Bundle } from './bundle.js';

/** 화면 카드가 여는 화면(명세 16 §3). 앱의 `AppScreen` 과 같은 이름이다. */
export const SCREEN_TARGETS = ['contact', 'contacts', 'contact_add', 'sharing', 'account', 'pickle', 'invite', 'history', 'conversations', 'display', 'notifications', 'report', 'feedback', 'search', 'archive', 'phone', 'phonebook', 'connections', 'security', 'rewind', 'usage'] as const;
export type ScreenTarget = (typeof SCREEN_TARGETS)[number];

/** 앱에 화면이 있는 것. 모델에는 이것만 준다. 단위를 만들면 여기에 이름을 더한다. `feedback` 은 받는 주소가 있을 때만 준다. */
export const BUILT_SCREEN_TARGETS: readonly ScreenTarget[] = ['contact', 'contacts', 'contact_add', 'sharing', 'account', 'pickle', 'invite', 'history', 'display', 'notifications', 'feedback', 'search', 'conversations', 'report', 'archive', 'phone', 'phonebook', 'connections', 'security', 'usage'];

/** `screen-card@1` 의 상태. */
export interface ScreenCardState {
  target: ScreenTarget;
  text: string;
  buttonLabel: string;
  contactId?: string;
  query?: string;
}

/** `canOpen` 은 앱이 그 화면을 열 수 있을 때 스스로 붙인다. */
export const SCREEN_CARD_BUNDLE: Bundle = {
  schema: 1,
  name: 'screen-card',
  version: 1,
  root: {
    type: 'Card',
    children: [
      { type: 'Text', text: '{{ state.text }}' },
      {
        type: 'ScreenActions',
        visible: 'state.canOpen == true',
        children: [
          {
            type: 'Button',
            text: '{{ state.buttonLabel }}',
            onTap: { action: 'openScreen', target: '{{ state.target }}', contactId: '{{ state.contactId }}', query: '{{ state.query }}' },
            style: 'primary',
          },
        ],
      },
    ],
  },
};
export const SCREEN_CARD_REF = 'screen-card@1';

/** 운영자가 의견을 받는 메일 주소. 메일 주소 모양이 아니면 null 이다. */
export function parseFeedbackEmail(raw: string | undefined): string | null {
  const v = raw?.trim() ?? '';
  return /^[^\s@,;:?&<>"']+@[^\s@,;:?&<>"']+\.[^\s@,;:?&<>"'.]{2,}$/.test(v) ? v : null;
}
