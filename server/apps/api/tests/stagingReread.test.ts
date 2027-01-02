// `scripts/staging/reread.mjs`: 6번 항목은 지워진 제안 카드만 지나치고, 다른 카드를 못 읽으면 실패한다.
import { describe, expect, it } from 'vitest';
// @ts-expect-error 타입 없는 스크립트
import { rereadCards } from '../../../../scripts/staging/reread.mjs';

const gone = (id: string) => new Error(`GET /v1/cards/${id}: 404 {"error":{"code":"not_found"}}`);

/** 받은 카드가 `bundles` 이고 `fail` 에 든 id 를 읽으면 그 오류를 던지는 사용자. */
function client(bundles: Record<string, string>, fail: Record<string, Error>) {
  const read: string[] = [];
  return {
    read,
    frames: Object.entries(bundles).map(([cardId, bundleRef]) => ({ type: 'card.created', payload: { cardId, bundleRef } })),
    card: async (id: string) => {
      if (fail[id]) throw fail[id];
      read.push(id);
    },
  };
}

describe('staging/reread.mjs', () => {
  it('지워진 제안 카드는 지나치고 나머지를 읽는다', async () => {
    const c = client({ s: 'suggestion-card@1', t: 'task-card@1' }, { s: gone('s') });
    await rereadCards(c);
    expect(c.read).toEqual(['t']);
  });

  it('다른 카드가 없으면 실패한다', async () => {
    await expect(rereadCards(client({ t: 'task-card@1' }, { t: gone('t') }))).rejects.toThrow('404');
  });

  it('제안 카드라도 404 가 아니면 실패한다', async () => {
    await expect(rereadCards(client({ s: 'suggestion-card@1' }, { s: new Error('GET /v1/cards/s: 500 ') }))).rejects.toThrow('500');
  });
});
