// 「함께한 추억」 일기의 스텁 답. 자료의 첫 말로 정해진 글을 낸다.
import type { FeatureRule } from './devLlmFeatures.js';

export const diaryRules: FeatureRule = (_r, said, system) => {
  if (!system.startsWith('[함께한 추억]')) return null;
  const about = /「([^」]*)」/.exec(said)?.[1]?.slice(0, 20) ?? '이야기';
  return [{ type: 'text', text: JSON.stringify({ title: `${about} 이야기`, body: `오늘은 「${about}」 이야기를 나눴어요.` }) }];
};
