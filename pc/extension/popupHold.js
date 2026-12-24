// 새 탭·팝업의 첫 요청은 디버거가 붙기 전에 나간다. 피클 탭의 화면이 새 창으로 집 안 주소를 열면 크롬이 먼저 막고,
// 붙은 뒤에 PC 프로그램에 물어 다시 연다. 판정은 PC 프로그램(`homeAddress.ts`)이 하고 여기의 식은 그보다 넓다.
/* global chrome */
const HOSTS = [
  'localhost',
  '[^/?#:@]*\\.localhost',
  '[^/?#:@]*\\.local',
  '[^/?#:@.\\[]+',
  '(?:0|10|127)\\.[0-9.]+',
  '169\\.254\\.[0-9.]+',
  '192\\.168\\.[0-9.]+',
  '172\\.(?:1[6-9]|2[0-9]|3[01])\\.[0-9.]+',
  '100\\.(?:6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.[0-9.]+',
  '\\[(?:::1?|::ffff:[0-9a-f:]+|64:ff9b:[0-9a-f:]+|2002:[0-9a-f:]+|f[cd][0-9a-f:]+|fe[89ab][0-9a-f:]+)\\]',
];
/** 규칙 하나의 식은 크롬의 메모리 한도(2KB)가 있어 호스트 꼴마다 나눈다. */
const PATTERNS = HOSTS.map((host) => `^https?://(?:[^/?#@]*@)?${host}\\.?(?::[0-9]+)?(?:[/?#]|$)`);

export const isHomeShaped = (url) => PATTERNS.some((p) => new RegExp(p, 'i').test(url));

/**
 * `initiators` 의 화면이 지금 없는 탭(곧 생길 새 탭)에서 집 안 주소(`all` 이면 모든 주소)를 열면 막는다. 빈 목록이면 규칙을 지운다.
 */
export async function holdPopups(initiators, all = false) {
  const excludedTabIds = (await chrome.tabs.query({})).map((t) => t.id);
  await chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: PATTERNS.map((_, i) => i + 1),
    addRules: initiators.length
      ? (all ? ['^https?://'] : PATTERNS).map((regexFilter, i) => ({ id: i + 1, action: { type: 'block' }, condition: { regexFilter, resourceTypes: ['main_frame'], initiatorDomains: initiators, excludedTabIds } }))
      : [],
  });
}
