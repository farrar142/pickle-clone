import { describe, expect, it } from 'vitest';
import { bundleEtag, findBundle, PERMISSION_CARD_BUNDLE, PERMISSION_CARD_REF, SERVER_BUNDLES, TASK_CARD_BUNDLE, TASK_CARD_REF, TASK_CARD_V2_BUNDLE, TASK_CARD_V3_BUNDLE, TASK_CARD_V4_BUNDLE, TASK_CARD_V5_BUNDLE, validateBundle, VAULT_CARD_BUNDLE, TAKEOVER_CARD_BUNDLE, PEER_CARD_BUNDLE, PEER_RESULT_BUNDLE, CONNECT_CARD_BUNDLE, CALENDAR_ADD_CARD_BUNDLE, BRIEFING_CARD_BUNDLE, PHONE_CALL_CARD_BUNDLE, PHONE_QUESTION_CARD_BUNDLE, PHONE_QUESTION_CARD_V2_BUNDLE, PHONE_CALL_CARD_V2_BUNDLE, PHONE_CALL_CARD_V3_BUNDLE, PERMISSION_CARD_V2_BUNDLE, PEER_CARD_V2_BUNDLE, PEER_RESULT_V2_BUNDLE, CONNECT_CARD_V2_BUNDLE, CALENDAR_ADD_CARD_V2_BUNDLE, CALENDAR_ADD_CARD_V3_BUNDLE, BRIEFING_CARD_V2_BUNDLE, OFFER_CARD_BUNDLE, SCREEN_CARD_BUNDLE, PHONE_NUMBERS_CARD_BUNDLE, MCP_ADD_CARD_BUNDLE, PROFILE_INTRO_CARD_BUNDLE, MAIL_CHANGE_CARD_BUNDLE, MAIL_SEND_CARD_BUNDLE, SUGGESTION_CARD_BUNDLE } from '../src/index.js';
import { fixture } from './fixtures.js';

describe('서버 번들 원본', () => {
  it.each([
    ['task-card@1', TASK_CARD_BUNDLE, 'task-card.bundle.json'],
    ['task-card@2', TASK_CARD_V2_BUNDLE, 'task-card-2.bundle.json'],
    ['task-card@3', TASK_CARD_V3_BUNDLE, 'task-card-3.bundle.json'],
    ['task-card@4', TASK_CARD_V4_BUNDLE, 'task-card-4.bundle.json'],
    ['task-card@5', TASK_CARD_V5_BUNDLE, 'task-card-5.bundle.json'],
    ['permission-card@1', PERMISSION_CARD_BUNDLE, 'permission-card.bundle.json'],
    ['vault-card@1', VAULT_CARD_BUNDLE, 'vault-card.bundle.json'],
    ['takeover-card@1', TAKEOVER_CARD_BUNDLE, 'takeover-card.bundle.json'],
    ['peer-card@1', PEER_CARD_BUNDLE, 'peer-card.bundle.json'],
    ['peer-result@1', PEER_RESULT_BUNDLE, 'peer-result.bundle.json'],
    ['connect-card@1', CONNECT_CARD_BUNDLE, 'connect-card.bundle.json'],
    ['calendar-add-card@1', CALENDAR_ADD_CARD_BUNDLE, 'calendar-add-card.bundle.json'],
    ['briefing-card@1', BRIEFING_CARD_BUNDLE, 'briefing-card.bundle.json'],
    ['phone-call-card@1', PHONE_CALL_CARD_BUNDLE, 'phone-call-card.bundle.json'],
    ['phone-question-card@1', PHONE_QUESTION_CARD_BUNDLE, 'phone-question-card.bundle.json'],
    ['phone-question-card@2', PHONE_QUESTION_CARD_V2_BUNDLE, 'phone-question-card-2.bundle.json'],
    ['phone-call-card@2', PHONE_CALL_CARD_V2_BUNDLE, 'phone-call-card-2.bundle.json'],
    ['phone-call-card@3', PHONE_CALL_CARD_V3_BUNDLE, 'phone-call-card-3.bundle.json'],
    ['permission-card@2', PERMISSION_CARD_V2_BUNDLE, 'permission-card-2.bundle.json'],
    ['peer-card@2', PEER_CARD_V2_BUNDLE, 'peer-card-2.bundle.json'],
    ['peer-result@2', PEER_RESULT_V2_BUNDLE, 'peer-result-2.bundle.json'],
    ['connect-card@2', CONNECT_CARD_V2_BUNDLE, 'connect-card-2.bundle.json'],
    ['calendar-add-card@2', CALENDAR_ADD_CARD_V2_BUNDLE, 'calendar-add-card-2.bundle.json'],
    ['calendar-add-card@3', CALENDAR_ADD_CARD_V3_BUNDLE, 'calendar-add-card-3.bundle.json'],
    ['briefing-card@2', BRIEFING_CARD_V2_BUNDLE, 'briefing-card-2.bundle.json'],
    ['offer-card@1', OFFER_CARD_BUNDLE, 'offer-card.bundle.json'],
    ['suggestion-card@1', SUGGESTION_CARD_BUNDLE, 'suggestion-card.bundle.json'],
    ['screen-card@1', SCREEN_CARD_BUNDLE, 'screen-card.bundle.json'],
    ['phone-numbers-card@1', PHONE_NUMBERS_CARD_BUNDLE, 'phone-numbers-card.bundle.json'],
    ['mail-change-card@1', MAIL_CHANGE_CARD_BUNDLE, 'mail-change-card.bundle.json'],
    ['mail-send-card@1', MAIL_SEND_CARD_BUNDLE, 'mail-send-card.bundle.json'],
    ['mcp-add-card@1', MCP_ADD_CARD_BUNDLE, 'mcp-add-card.bundle.json'],
    ['profile-intro-card@1', PROFILE_INTRO_CARD_BUNDLE, 'profile-intro-card.bundle.json'],
  ])('%s 는 검증을 통과하고 앱 해석기 시험의 원본과 같다', (ref, bundle, file) => {
    expect(validateBundle(bundle)).toMatchObject({ ok: true });
    expect(bundle).toEqual(fixture(`bundles/${file}`));
    expect(SERVER_BUNDLES[ref]).toBe(bundle);
  });

  it('새 카드가 가리키는 판과, 버전 없는 이름이 주는 판', () => {
    expect(TASK_CARD_REF).toBe('task-card@5');
    expect(PERMISSION_CARD_REF).toBe('permission-card@2');
    expect(findBundle('phone-call-card')).toBe(PHONE_CALL_CARD_V3_BUNDLE);
    expect(findBundle('permission-card')).toBe(PERMISSION_CARD_V2_BUNDLE);
    expect(findBundle('task-card')).toBe(TASK_CARD_V5_BUNDLE);
    expect(findBundle('task-card@1')).toBe(TASK_CARD_BUNDLE);
    expect(findBundle('nope')).toBeUndefined();
    expect(findBundle('toString')).toBeUndefined();
  });

  it('ETag 는 본문이 같으면 같고 달라지면 바뀐다', () => {
    const a = bundleEtag(TASK_CARD_BUNDLE);
    expect(a).toMatch(/^"[0-9a-f]{32}"$/);
    expect(bundleEtag({ ...TASK_CARD_BUNDLE })).toBe(a);
    expect(bundleEtag({ ...TASK_CARD_BUNDLE, version: 2 })).not.toBe(a);
  });
});
