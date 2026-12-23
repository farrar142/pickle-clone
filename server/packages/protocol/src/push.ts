/** 작업 끝과 따로 두는 알림(명세 06 §10). 값은 모두 글이고, 본문은 고정 문구다. 모르는 앱은 버린다. */
export type NoticePushData =
  | { type: 'briefing'; title: string }
  | { type: 'schedule'; scheduleId: string; title: string }
  | { type: 'connection'; connectionId: string; title: string };
