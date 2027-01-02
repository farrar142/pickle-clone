/** 문제 신고(명세 16 §10). */
export const REPORT_KINDS = ['chat', 'voice', 'apps', 'friends', 'privacy', 'account', 'profile', 'other'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];
export const REPORT_BODY_MIN = 10;
export const REPORT_BODY_MAX = 2000;
/** 사용자 시간대의 하루에 받는 건수. */
export const REPORTS_PER_DAY = 5;
/** 신고 하나에 붙이는 스크린샷·녹화. */
export const REPORT_ATTACHMENTS_MAX = 5;

export interface ReportRequest {
  kind: ReportKind;
  body: string;
  /** 말풍선에서 열고 체크한 때만. */
  messageText?: string;
  /** 올려 둔 그림·동영상의 첨부 id. */
  attachments?: string[];
  appVersion?: string;
  os?: string;
  model?: string;
}
