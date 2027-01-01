// 답을 개선용 표본에 담아도 되는지(명세 21 §16.23). 알 수 없으면 담지 않는다.

/** 모델에 실린 이력에 담지 못하는 피클의 말이나 답장으로 끌어온 말이 없다. */
export const historyClean = (rows: ReadonlyArray<{ role: string; sampleOk?: boolean; replyTo?: string | null }>): boolean =>
  rows.every((r) => !r.replyTo && (r.role !== 'pickle' || r.sampleOk === true));

/** 안내문에 개인 데이터의 줄이 하나도 실리지 않았다. */
export const promptClean = (plainGuides: boolean, lists: ReadonlyArray<ReadonlyArray<unknown> | undefined>): boolean => plainGuides && lists.every((l) => !l?.length);
