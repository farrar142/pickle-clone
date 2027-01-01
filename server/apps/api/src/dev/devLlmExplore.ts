// 둘러보기 「제안」 만들기 규칙(#481). 자료의 마지막 「」 글로 제안 둘을 낸다.
import type { FeatureRule } from './devLlmFeatures.js';

export const exploreRules: FeatureRule = (_r, said, system) => {
  if (!system.startsWith('[둘러보기 제안]')) return null;
  const about = /「([^」]*)」/.exec(said)?.[1]?.slice(0, 15) ?? '관심 있는 것';
  const cards = [
    { title: `${about} 새 소식`, body: '자주 보는 것의 새 소식을 모아요.', message: `${about} 관련 새 소식을 정리해 줘`, category: null },
    { title: '이번 주 할 일', body: '한 주를 미리 챙겨요.', message: '이번 주에 챙길 일을 정리해 줘', category: 'schedule' },
  ];
  return [{ type: 'text', text: JSON.stringify(cards) }];
};
