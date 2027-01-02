// 초대 링크 API 의 타입(명세 05 §12).

export type InviteLinkStatus = 'active' | 'used' | 'expired' | 'revoked';

export interface InviteLinkDto {
  id: string;
  status: InviteLinkStatus;
  createdAt: string;
  /** 만료가 없으면 빈 글. */
  expiresAt: string;
}

export interface InviteLinksResponse {
  items: InviteLinkDto[];
  /** 더 만들 수 있는 수. */
  remaining: number;
  /** 지금 만들 수 없으면 그 까닭(POST 의 오류 코드와 같다). */
  blockedReason: 'invite_limit' | null;
}

/** 코드 평문과 링크는 만들 때 한 번만 내려간다. */
export interface CreatedInviteLink {
  id: string;
  code: string;
  url: string;
  /** 만료가 없으면 빈 글. */
  expiresAt: string;
}
