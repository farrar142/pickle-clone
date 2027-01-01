/** 둘러보기의 고정 표와 정해 둔 글(명세 06 §4). 남의 말·작업 제목·결과는 여기에 들어오지 않는다. */

import type { ExploreCategory } from '@pickle/protocol';

export interface FixedCard {
  /** `explore_cards.text_key`. */
  key: string;
  title: string;
  body: string;
  message: string;
}

export type SiteCategory = 'shopping' | 'place' | 'news' | 'booking' | 'culture' | 'weather';

/** 도메인과 그 아래 주소. 검색·포털 첫 화면처럼 무슨 일인지 모르는 곳은 넣지 않는다. */
const SITES: Readonly<Record<SiteCategory, readonly string[]>> = {
  shopping: ['coupang.com', '11st.co.kr', 'gmarket.co.kr', 'auction.co.kr', 'ssg.com', 'lotteon.com', 'kurly.com', 'oliveyoung.co.kr', 'musinsa.com', 'zigzag.kr', 'a-bly.com', 'danawa.com', 'shopping.naver.com', 'smartstore.naver.com', 'brand.naver.com', 'amazon.com', 'aliexpress.com'],
  place: ['map.naver.com', 'place.naver.com', 'map.kakao.com', 'diningcode.com', 'mangoplate.com', 'siksinhot.com', 'maps.google.com'],
  news: ['news.naver.com', 'news.daum.net', 'news.google.com', 'yna.co.kr', 'chosun.com', 'joongang.co.kr', 'donga.com', 'hani.co.kr', 'khan.co.kr'],
  booking: ['catchtable.co.kr', 'booking.naver.com', 'yanolja.com', 'nol.yanolja.com', 'yeogi.com', 'booking.com', 'agoda.com', 'airbnb.com', 'airbnb.co.kr', 'letskorail.com', 'korail.com', 'srail.or.kr', 'kobus.co.kr'],
  culture: ['cgv.co.kr', 'megabox.co.kr', 'lottecinema.co.kr', 'tickets.interpark.com', 'ticket.melon.com', 'ticket.yes24.com'],
  weather: ['weather.go.kr', 'weather.naver.com', 'kweather.co.kr', 'accuweather.com'],
};

export function siteCategory(url: string): SiteCategory | null {
  let host: string;
  try {
    host = new URL(/^[a-z]+:\/\//i.test(url) ? url : `https://${url}`).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
  const found = (Object.keys(SITES) as SiteCategory[]).find((c) => SITES[c].some((s) => host === s || host.endsWith(`.${s}`)));
  return found ?? null;
}

const card = (key: string, title: string, body: string, message: string): FixedCard => ({ key, title, body, message });

export const POPULAR_CARDS: Readonly<Record<SiteCategory, FixedCard>> = {
  shopping: card('popular:shopping', '가격 비교하기', '살 물건을 여러 곳에서 찾아 값을 견줘요.', '살 물건이 있는데 가격을 비교해 줘. 무엇을 찾을지 먼저 물어봐 줘.'),
  place: card('popular:place', '갈 만한 곳 찾기', '동네와 취향에 맞는 가게를 골라요.', '이번 주말에 갈 만한 곳을 찾아 줘. 동네와 취향을 먼저 물어봐 줘.'),
  news: card('popular:news', '오늘 소식 정리', '관심 있는 주제의 새 소식을 모아요.', '오늘 주요 소식을 짧게 정리해 줘.'),
  booking: card('popular:booking', '예약 알아보기', '식당·숙소·교통편의 빈자리를 찾아요.', '예약할 곳을 알아봐 줘. 날짜와 인원을 먼저 물어봐 줘.'),
  culture: card('popular:culture', '상영·공연 찾기', '지금 볼 수 있는 영화와 공연을 모아요.', '요즘 볼 만한 영화나 공연과 시간표를 찾아 줘.'),
  weather: card('popular:weather', '날씨 확인', '이번 주 날씨와 챙길 것을 알려 드려요.', '이번 주 날씨를 확인하고 챙길 것을 알려 줘.'),
};

export const STARTER_CARDS: readonly FixedCard[] = [
  card('starter:weekend', '주말 계획', '날씨를 보고 갈 곳을 골라요.', '이번 주말 날씨를 확인하고 갈 만한 곳 세 군데를 골라 줘.'),
  card('starter:news', '오늘 소식 정리', '주요 소식을 짧게 모아요.', '오늘 주요 소식을 다섯 줄로 정리해 줘.'),
  card('starter:price', '최저가 찾기', '살 물건의 값을 견줘요.', '살 물건이 있는데 가장 싼 곳을 찾아 줘. 무엇인지 먼저 물어봐 줘.'),
  card('starter:menu', '저녁 메뉴', '간단히 만들 수 있는 메뉴를 골라요.', '오늘 저녁에 30분 안에 만들 수 있는 메뉴 세 가지와 장 볼 것을 알려 줘.'),
  card('starter:movie', '볼 영화 고르기', '상영 중인 영화를 모아요.', '지금 상영 중인 영화 가운데 평이 좋은 것을 골라 줘.'),
  card('starter:trip', '당일치기 여행', '일정 초안을 문서로 만들어요.', '당일치기 여행 일정 초안을 문서로 만들어 줘. 출발하는 곳을 먼저 물어봐 줘.'),
  card('starter:holiday', '쉬는 날 정리', '남은 공휴일과 연휴를 모아요.', '올해와 내년의 남은 공휴일과 연휴를 정리해 줘.'),
];

/** 분류 탭의 정해 둔 카드. 지금 할 수 있는 일만 둔다. */
export const CATEGORY_CARDS: Readonly<Record<ExploreCategory, readonly FixedCard[]>> = {
  shopping: [
    card('category:shopping:used', '중고 매물 찾기', '원하는 물건의 중고 매물을 모아 견줘요.', '중고로 살 물건의 매물을 찾아 비교해 줘. 무엇을 찾을지 먼저 물어봐 줘.'),
    card('category:shopping:order', '최저가 주문', '가장 싼 곳을 찾아 주문까지 이어요.', '살 물건의 가장 싼 곳을 찾아 주문해 줘. 무엇을 살지 먼저 물어봐 줘.'),
    card('category:shopping:parcel', '택배 조회', '택배가 어디쯤인지 알아봐요.', '택배 배송 상태를 조회해 줘. 택배사와 운송장 번호를 먼저 물어봐 줘.'),
  ],
  travel: [
    card('category:travel:places', '갈 곳 지도 정리', '가고 싶은 곳을 지도 링크와 함께 문서로 모아요.', '가고 싶은 곳을 지도 링크와 함께 문서로 정리해 줘. 어떤 곳인지 먼저 물어봐 줘.'),
    card('category:travel:fares', '항공권·숙소 비교', '날짜에 맞는 값을 견줘요.', '여행 항공권과 숙소를 비교해 줘. 가는 곳과 날짜를 먼저 물어봐 줘.'),
  ],
  family: [card('category:family:lunar', '음력 생일 챙기기', '음력 생일을 올해 날짜로 바꿔 캘린더에 넣어요.', '음력 생일을 올해 날짜로 바꿔 캘린더에 넣어 줘. 누구의 생일인지 먼저 물어봐 줘.')],
  schedule: [card('category:schedule:dates', '날짜 캘린더에 넣기', '글·메일·캡처 속 날짜를 일정으로 만들어요.', '글이나 메일, 캡처 속 날짜를 캘린더에 넣어 줘. 어떤 자료인지 먼저 물어봐 줘.')],
};

export const STARTERS_PER_DAY = 3;

/** 날마다·사람마다 다르게, 같은 날에는 같게 고른다. */
export function startersFor(userId: string, day: string): FixedCard[] {
  const seed = [...`${userId}:${day}`].reduce((h, ch) => (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0, 7);
  return Array.from({ length: STARTERS_PER_DAY }, (_, i) => STARTER_CARDS[(seed + i) % STARTER_CARDS.length]!);
}

/** 「많이 맡긴 일」을 보이는 문턱: 서로 다른 사용자 수. */
export const POPULAR_MIN_USERS = 5;
/** 조건을 채운 분류가 이보다 적으면 정해 둔 카드를 보인다. */
export const POPULAR_MIN_CATEGORIES = 3;

/** 작업마다 처음 연 주소 → 문턱을 넘은 분류(정해 둔 표의 순서). 셀 수는 밖에 주지 않는다. */
export function popularCategories(firstOpens: ReadonlyArray<{ userId: string; url: string }>): SiteCategory[] {
  const users = new Map<SiteCategory, Set<string>>();
  for (const o of firstOpens) {
    const c = siteCategory(o.url);
    if (c) users.set(c, (users.get(c) ?? new Set()).add(o.userId));
  }
  return (Object.keys(SITES) as SiteCategory[]).filter((c) => (users.get(c)?.size ?? 0) >= POPULAR_MIN_USERS);
}
