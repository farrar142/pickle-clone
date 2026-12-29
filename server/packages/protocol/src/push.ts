/** 작업 끝과 따로 두는 알림(명세 06 §10). 값은 모두 글이고, 본문은 고정 문구다. 모르는 앱은 버린다. */
export type NoticePushData =
  // 새 기기가 보관함 키를 가져갔다(명세 13). 본문은 고정 문구다.
  | { type: 'vault_transfer'; title: string }
  | { type: 'briefing'; title: string }
  | { type: 'schedule'; scheduleId: string; title: string }
  | { type: 'connection'; connectionId: string; title: string }
  // 연습 전화(명세 07): 거는 중·주인 질문·결과.
  // 본문은 고정 문구와 카드의 상대 이름뿐이다. 상대의 말·질문은 싣지 않는다.
  // `ringing` 은 걸려 옴에만 있다. 앱은 이 알림을 울리는 시간만 띄운다.
  | { type: 'phone'; phoneCallId: string; title: string; body?: string; ringing?: '1' }
  // 실제 전화를 거는 중·통화 중(명세 14 §17). 앱은 진행 중 알림 하나를 두고 `ended` 면 지운다.
  | { type: 'phone_live'; phoneCallId: string; title: string; body?: string; cardId?: string; ended?: '1' };
