// 초대 링크 API 의 타입(명세 05 §12).

export type InviteLinkStatus = 'active' | 'used' | 'expired' | 'revoked';

export interface InviteLinkDto {
  id: string;
  status: InviteLinkStatus;
  createdAt: string;
  expiresAt: string;
}

export interface InviteLinksResponse {
  items: InviteLinkDto[];
  /** 더 만들 수 있는 수. 링크로 가입한 지 30일이 안 되면 0. */
  remaining: number;
}

/** 코드 평문과 링크는 만들 때 한 번만 내려간다. */
export interface CreatedInviteLink {
  id: string;
  code: string;
  url: string;
  expiresAt: string;
}
