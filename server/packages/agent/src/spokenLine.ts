export const SPOKEN = { en: 'English', ja: '日本語' } as const;

/** 통화에서 사용자의 언어로 말하라는 지시 한 줄. 한국어면 없다. */
export const speakLine = (locale?: 'ko' | 'en' | 'ja'): string => (locale && locale !== 'ko' ? `- say 에 넣는 말과 상대에게 하는 모든 말은 ${SPOKEN[locale]}로 합니다.` : '');
