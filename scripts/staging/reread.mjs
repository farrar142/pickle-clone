/**
 * 받은 카드를 다시 읽는다. 지금 상태의 글도 `c.received` 에 쌓여 6번 항목이 뒤진다.
 * 제안 카드는 없을 수 있다: 먼저 말하기의 확인이 `/__dev/proactive/forget` 으로 제안을 지우면 카드도 함께 지워진다.
 * 그 카드의 글은 받은 사건에 이미 있다.
 */
export async function rereadCards(c) {
  for (const { type, payload } of c.frames) {
    if (type !== 'card.created') continue;
    await c.card(payload.cardId).catch((e) => {
      if (!(payload.bundleRef.startsWith('suggestion-card@') && e.message.includes(': 404 '))) throw e;
    });
  }
}
