import type { Bundle } from './bundle.js';

/** `phone-numbers-card@1` 의 상태(명세 15 §6.3). 번호는 담지 않는다. */
export interface PhoneNumbersCardState {
  title: string;
  entryIds: string[];
}

/** 앱은 이 이름의 카드를 직접 그리고 번호를 `GET /v1/phonebook/entries` 로 가져온다. 번들은 그러지 못하는 앱이 보는 것이다. */
export const PHONE_NUMBERS_CARD_BUNDLE: Bundle = {
  schema: 1,
  name: 'phone-numbers-card',
  version: 1,
  root: {
    type: 'Card',
    children: [
      { type: 'Text', text: '{{ state.title }}' },
      { type: 'Text', text: '앱을 업데이트해 주세요', style: 'caption' },
    ],
  },
};
export const PHONE_NUMBERS_CARD_REF = 'phone-numbers-card@1';
