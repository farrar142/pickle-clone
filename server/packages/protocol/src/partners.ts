// 파트너 서비스와 등록 신청(명세 21 §16.11).

export const PARTNER_KINDS = ['travel', 'gift', 'business', 'proxy', 'consult', 'signature'] as const;
export type PartnerKind = (typeof PARTNER_KINDS)[number];
export const isPartnerKind = (v: unknown): v is PartnerKind => (PARTNER_KINDS as readonly unknown[]).includes(v);

/** 등록 신청의 방식: 브라우저로 쓰는 서비스, 또는 OAuth 로 연결하는 MCP 서버. */
export type PartnerMethod = 'browser' | 'mcp';

export interface PartnerView {
  id: string;
  /** 계약 설정으로 켠 서비스에는 없다(앱이 종류 이름을 쓴다). */
  name: string | null;
  kind: PartnerKind;
  /** `adapter` 는 서버의 계약·주소 설정으로 켠 서비스다. */
  method: 'adapter' | PartnerMethod;
  url: string | null;
  description: string | null;
}

/** `GET /v1/partners` */
export interface PartnersResponse {
  partners: PartnerView[];
}
