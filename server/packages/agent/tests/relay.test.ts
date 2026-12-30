import { describe, expect, it } from 'vitest';
import { relaysOnly, tellsOnly } from '../src/relay.js';

describe('말 전하기만 하는 부탁', () => {
  it('전하거나 묻기만 하는 말을 가린다', () => {
    for (const said of [
      '민수한테 10분 늦는다고 전해 줘',
      '엄마 피클한테 저녁 먹었냐고 물어봐',
      '박민수에게 식당 예약했다고 알려 주세요',
      '김 팀장님께 자료 보냈다고 말해 줘.',
      '민수한테 확인했다고 전해',
      '田中太郎さんに10分遅れると伝えて',
      '健さんに明日の会議は何時か聞いてください。',
      '母に予約したと知らせて',
      "Tell John I'm running 10 minutes late",
      'Can you ask Mom if she had dinner?',
    ]) expect(relaysOnly(said), said).toBe(true);
  });

  it('다른 일이 섞이면 아니다', () => {
    for (const said of [
      '내일 날씨 알아보고 민수한테 전해 줘',
      '근처 맛집 찾아서 지은이한테 알려 줘',
      '회의 자료 정리해서 김 팀장에게 말해 줘',
      '민수한테 메일 보내고 전화해 줘',
      '민수한테 뭐 먹을지 물어보고 식당 예약해 줘',
      '날씨 알려 줘. 그리고 민수한테 늦는다고 전해',
      '明日の天気を調べて田中さんに伝えて',
      'お店を予約してから母に知らせて',
      'Tell John the price after you check it',
      'Ask Mom what she wants and order it',
      'Find a restaurant and tell John',
      '내일 날씨 어때?',
    ]) expect(relaysOnly(said), said).toBe(false);
  });

  it('전해 달라는 말과 묻는 말을 가른다', () => {
    for (const said of ['민수한테 늦는다고 전해 줘', '지은이에게 도착했다고 알려 줘', '田中さんに遅れると伝えて', "Tell John I'm late"]) expect(tellsOnly(said), said).toBe(true);
    for (const said of ['민수한테 언제 오는지 물어봐', '민수한테 되는지 물어보고 알려 줘', '健さんに何時か聞いて', 'Ask John when he can come', '응 그렇게']) expect(tellsOnly(said), said).toBe(false);
  });
});
