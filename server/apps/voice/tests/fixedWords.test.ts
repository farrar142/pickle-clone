// 앱 안 통화에서 서버가 정해 둔 말은 사용자의 언어로 말한다(명세 21 §16.8).
import { CARD_MISSED_TEXT, CHANGE_MISSED_TEXT } from '@pickle/agent';
import { localize } from '@pickle/protocol';
import { CARD_TEXT } from '@pickle/core/phone/cardText.js';
import { describe, expect, it } from 'vitest';
import { PHRASES } from '../src/conversation.js';
import { BUSY_TEXT, BYE_TEXT, GIVE_UP_TEXT, NOTHING_TO_STOP_TEXT, REFUSED_TEXT, STARTED_TEXT, STOPPED_TEXT, USAGE_BYE_TEXT, USAGE_PERIOD_BYE_TEXT } from '../src/turn.js';

const FIXED = [...Object.values(PHRASES), BUSY_TEXT, GIVE_UP_TEXT, STARTED_TEXT, STOPPED_TEXT, NOTHING_TO_STOP_TEXT, BYE_TEXT, REFUSED_TEXT, CARD_TEXT, CARD_MISSED_TEXT, CHANGE_MISSED_TEXT, USAGE_BYE_TEXT, USAGE_PERIOD_BYE_TEXT];

describe('정해 둔 말', () => {
  it.each(['en', 'ja', 'zh-Hant', 'tr'] as const)('%s 표에 모두 있다', (locale) => {
    // 말은 줄 단위로 끊어 읽는다.
    expect(FIXED.flatMap((text) => text.split(/(?<=[.?!])\s+/)).filter((part) => /[가-힣]/.test(localize(locale, part)))).toEqual([]);
  });
});
