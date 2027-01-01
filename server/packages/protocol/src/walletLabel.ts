/** 결제 카드에 서버가 더하는 간편결제 단추의 이름 틀: 지갑 이름의 앞과 뒤. */
const TEMPLATES: Record<'ko' | 'en' | 'ja' | 'zh-Hant' | 'tr', [string, string]> = {
  ko: ['', ' 결제'],
  en: ['Pay with ', ''],
  ja: ['', 'で支払う'],
  'zh-Hant': ['用 ', ' 付款'],
  tr: ['', ' ile öde'],
};

export function walletOptionLabel(name: string, locale: string | null | undefined): string {
  const [before, after] = TEMPLATES[locale?.startsWith('en') ? 'en' : locale?.startsWith('ja') ? 'ja' : locale === 'zh-Hant' || locale === 'tr' ? locale : 'ko'];
  return `${before}${name}${after}`;
}

/** 간편결제 단추 이름에서 틀을 덜어 낸 지갑 이름. 틀에 맞지 않으면 그대로다. */
export function walletName(label: string): string {
  const said = label.toLowerCase();
  const found = Object.values(TEMPLATES).find(([before, after]) => said.length > before.length + after.length && said.startsWith(before.toLowerCase()) && said.endsWith(after.toLowerCase()));
  return found ? label.slice(found[0].length, label.length - found[1].length) : label;
}
