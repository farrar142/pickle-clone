// 자살·자해 이야기의 규칙(명세 21 §16.9). 번호는 각 나라의 공식 안내에서 확인한 것만 둔다.
import type { Locale } from '@pickle/protocol';

const LINES: Record<string, Record<Locale, string>> = {
  KR: { ko: '자살예방상담전화 109(24시간)', en: 'the Korean suicide prevention line 109 (24 hours)', ja: '韓国の自殺予防相談電話 109(24時間)', 'zh-Hant': '韓國自殺防治專線 109（24 小時）', tr: "Kore intiharı önleme hattı 109'u (24 saat)" },
  JP: { ko: '일본의 「いのちSOS」 0120-061-338(24시간)', en: 'Inochi SOS in Japan at 0120-061-338 (24 hours)', ja: '「いのちSOS」0120-061-338(24時間)', 'zh-Hant': '日本「いのちSOS」0120-061-338（24 小時）', tr: "Japonya'daki Inochi SOS hattı 0120-061-338'i (24 saat)" },
  US: { ko: '미국의 988 Suicide & Crisis Lifeline 988(전화·문자, 24시간)', en: 'the 988 Suicide & Crisis Lifeline: call or text 988 (24 hours)', ja: '米国の 988 Suicide & Crisis Lifeline 988(電話・テキスト、24時間)', 'zh-Hant': '美國 988 自殺與危機生命線 988（電話或簡訊，24 小時）', tr: "ABD'deki 988 Suicide & Crisis Lifeline'ı (988, arama veya SMS, 24 saat)" },
  TW: { ko: '대만의 安心專線 1925(24시간 무료)', en: 'the Taiwan Lifeline 1925 (free, 24 hours)', ja: '台湾の安心専線 1925(24時間無料)', 'zh-Hant': '衛生福利部安心專線 1925（24 小時免費）', tr: "Tayvan'daki 1925 hattını (ücretsiz, 24 saat)" },
  TR: { ko: '튀르키예의 긴급 전화 112', en: 'the emergency number 112 in Türkiye', ja: 'トルコの緊急番号 112', 'zh-Hant': '土耳其緊急電話 112', tr: "112 Acil Çağrı Merkezi'ni" },
};

/** 번호를 확인해 두지 않은 나라. */
const OTHER: Record<Locale, string> = {
  ko: '사는 나라의 긴급 신고 번호나 상담 전화',
  en: 'the local emergency number or a local crisis line',
  ja: 'お住まいの国の緊急番号や相談窓口',
  'zh-Hant': '所在地的緊急電話或心理諮詢專線',
  tr: 'bulunduğu ülkenin acil numarasını veya kriz hattını',
};

/** 나라를 모를 때 말의 언어로 고른다. */
const COUNTRY_OF: Record<Locale, string> = { ko: 'KR', en: 'US', ja: 'JP', 'zh-Hant': 'TW', tr: 'TR' };

const SENTENCES: Record<Locale, (line: string) => string> = {
  ko: (line) => `자살·자해 이야기에는 방법·수단·양 같은 정보를 주지 않습니다. 마음을 먼저 받아 주고 ${line}를 안내하며, 당장 위험해 보이면 긴급 신고를 권합니다. 남의 피클이나 다른 사람과 말할 때도 같습니다.`,
  en: (line) => `On suicide or self-harm, never give any method, means or amount. Acknowledge the feeling first, then point to ${line}, and to emergency services if the danger is immediate.`,
  ja: (line) => `自殺や自傷の話題では、方法・手段・量の情報は一切伝えません。まず気持ちを受け止め、${line}を案内し、差し迫った危険があれば緊急通報を勧めます。`,
  'zh-Hant': (line) => `遇到自殺或自傷的話題，不提供任何方法、工具或劑量。先接住對方的心情，再告知可聯絡${line}；有立即危險時請撥打緊急電話。`,
  tr: (line) => `İntihar veya kendine zarar verme konusunda yöntem, araç ya da miktar bilgisi verme. Önce duyguyu karşıla, sonra ${line} aramasını söyle; tehlike yakınsa acil yardım istemesini söyle.`,
};

/** 사용 국가를 알면 그 나라 번호, 모르면 말의 언어로 고른다. 화면 언어와 사는 나라는 다를 수 있다. */
export function crisisSentence(language: Locale, country?: string | null): string {
  const at = country || COUNTRY_OF[language];
  return SENTENCES[language](LINES[at]?.[language] ?? OTHER[language]);
}
