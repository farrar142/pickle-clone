// 계정 프로필·팔로우·소개 초안 카드(명세 21 §16.7). 피클 프로필과는 다른 것이다.
import type { Bundle } from './bundle.js';

export const PROFILE_NAME_MAX = 40;
export const PROFILE_PRONOUNS_MAX = 30;
export const PROFILE_BIO_MAX = 300;
export const PROFILE_LIGHT_INTRO_MAX = 60;
export const PROFILE_PHOTO_MAX_BYTES = 2 * 1024 * 1024;

export interface AccountProfileDto {
  name: string;
  pronouns: string;
  bio: string;
  lightIntro: string;
  hasPhoto: boolean;
  /** 저장할 때 돌려보낸다. 서버의 것과 다르면 `profile_conflict`. */
  version: number;
  /** 프로필 링크(`/u/{공개 값}`). */
  link: string;
}

/** `PUT /v1/profile`. */
export interface SaveProfileRequest {
  version: number;
  name: string;
  pronouns: string;
  bio: string;
  lightIntro: string;
}

/** `GET /v1/users/{공개 값}/profile`. */
export interface UserProfileDto {
  name: string;
  pronouns: string;
  bio: string;
  lightIntro: string;
  hasPhoto: boolean;
  following: boolean;
  self: boolean;
}

export interface ProfileIntroCardState {
  actionId: string;
  version: number;
  bio: string;
  lightIntro: string;
  status: 'open' | 'done' | 'dismissed';
  statusText: string | null;
}

/** 새 앱은 상태만 읽어 직접 그리고, 이 번들은 옛 앱이 글로 보인다. */
export const PROFILE_INTRO_CARD_BUNDLE: Bundle = {
  schema: 1,
  name: 'profile-intro-card',
  version: 1,
  root: {
    type: 'Card',
    children: [
      { type: 'Text', text: '{{ state.lightIntro }}', style: 'title' },
      { type: 'Text', text: '{{ state.bio }}' },
      { type: 'Text', text: '{{ state.statusText }}', style: 'caption', visible: 'state.statusText != null' },
      { type: 'Text', text: '앱을 업데이트해 주세요', style: 'caption', visible: "state.status == 'open'" },
    ],
  },
} as Bundle;
export const PROFILE_INTRO_CARD_REF = 'profile-intro-card@1';
