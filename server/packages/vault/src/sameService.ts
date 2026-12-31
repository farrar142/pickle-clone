// 「같은 서비스」 묶음 표(21 §9). 저장한 로그인을 같은 계정을 쓰는 나라별 사이트에도 쓴다.
// 이름이 비슷하다는 까닭으로 묶지 않는다. 한 회사가 한 계정으로 운영하는 곳만 적고, 표는 PR 로만 바꾼다.

export const SAME_SERVICE_GROUPS: readonly (readonly string[])[] = [
  [
    'amazon.com', 'amazon.ae', 'amazon.ca', 'amazon.co.jp', 'amazon.co.uk', 'amazon.com.au', 'amazon.com.be', 'amazon.com.br', 'amazon.com.mx', 'amazon.com.tr',
    'amazon.de', 'amazon.eg', 'amazon.es', 'amazon.fr', 'amazon.in', 'amazon.it', 'amazon.nl', 'amazon.pl', 'amazon.sa', 'amazon.se', 'amazon.sg',
  ],
  ['airbnb.com', 'airbnb.co.kr', 'airbnb.co.uk', 'airbnb.jp', 'airbnb.ca', 'airbnb.com.au', 'airbnb.de', 'airbnb.es', 'airbnb.fr', 'airbnb.it'],
  ['ebay.com', 'ebay.ca', 'ebay.co.uk', 'ebay.com.au', 'ebay.de', 'ebay.es', 'ebay.fr', 'ebay.it'],
  ['expedia.com', 'expedia.ca', 'expedia.co.jp', 'expedia.co.kr', 'expedia.co.uk', 'expedia.com.au', 'expedia.de', 'expedia.fr'],
  ['tripadvisor.com', 'tripadvisor.co.kr', 'tripadvisor.co.uk', 'tripadvisor.com.au', 'tripadvisor.de', 'tripadvisor.es', 'tripadvisor.fr', 'tripadvisor.it', 'tripadvisor.jp'],
];

const under = (host: string, site: string): boolean => host === site || host.endsWith(`.${site}`);

/** 저장한 사이트와 같은 서비스인 다른 사이트들. 표에 없으면 빈 목록. */
export function sameServiceSites(saved: string): string[] {
  const group = SAME_SERVICE_GROUPS.find((g) => g.some((d) => under(saved, d)));
  return group ? group.filter((d) => !under(saved, d)) : [];
}

/** 저장한 사이트의 로그인을 [host] 에 쓸 수 있는 길: 그 사이트와 하위 주소는 `own`, 같은 서비스의 다른 사이트는 `peer`. */
export function siteCover(saved: string, host: string): 'own' | 'peer' | null {
  if (under(host, saved)) return 'own';
  return sameServiceSites(saved).some((d) => under(host, d)) ? 'peer' : null;
}
