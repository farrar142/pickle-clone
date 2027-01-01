/** 작업 끝과 따로 두는 알림(명세 06 §10). 값은 모두 글이고, 본문은 고정 문구다. 모르는 앱은 버린다. */
export type NoticePushData =
  // 새 기기가 보관함 키를 가져갔다(명세 13). 본문은 고정 문구다.
  | { type: 'vault_transfer'; title: string }
  // 새 기기의 로그인 요청(명세 21 §16.25). 누르면 보안 화면이다. 지난 앱은 버린다.
  | { type: 'login_request'; title: string }
  | { type: 'new_login'; title: string }
  // 새 친구 요청·요청 수락(명세 21 §6). 누르면 연락처 화면이다. 지난 앱은 버린다.
  | { type: 'friend_request'; title: string }
  | { type: 'friend_accept'; title: string }
  | { type: 'friend_birthday'; title: string }
  | { type: 'briefing'; title: string }
  // 먼저 말하기의 제안(명세 22 §9). 제목은 고정 문구이고 메일·일정 글이 없다. 누르면 채팅이다. [refs] 는 밤에 건수를 세는 제안 id 들.
  | { type: 'suggestion'; title: string; refs?: string }
  | { type: 'nearby'; title: string }
  | { type: 'schedule'; scheduleId: string; title: string }
  | { type: 'connection'; connectionId: string; title: string }
  // 연습 전화(명세 07): 거는 중·주인 질문·결과.
  // 본문은 고정 문구와 카드의 상대 이름뿐이다. 상대의 말·질문은 싣지 않는다.
  // `ringing` 은 걸려 옴에만 있다. 앱은 이 알림을 울리는 시간만 띄운다.
  | { type: 'phone'; phoneCallId: string; title: string; body?: string; ringing?: '1' }
  // 실제 전화를 거는 중·통화 중(명세 14 §17). 앱은 진행 중 알림 하나를 두고 `ended` 면 지운다.
  | { type: 'phone_live'; phoneCallId: string; title: string; body?: string; cardId?: string; ended?: '1' };

export type TaskProgressState = 'running' | 'input' | 'approval' | 'done' | 'failed' | 'removed';

/** 작업 진행 알림(명세 20 §3). 값은 모두 글이다. */
export type TaskProgressPushData = {
  type: 'task_progress';
  /** 지금 로그인한 계정과 다르면 앱이 버린다. */
  userId: string;
  taskId: string;
  /** 작업 카드. */
  cardId: string;
  /** 앱이 받은 것보다 작거나 같으면 버린다. */
  seq: string;
  state: TaskProgressState;
  /** `input`·`approval` 이 기다리는 요청. */
  requestId?: string;
  title: string;
  body: string;
  /** 구간 길이(「33,33,34」). 없으면 끝없는 막대다. */
  segments?: string;
  /** 채운 구간 수. */
  done?: string;
  ended?: '1';
  /** done·failed 만. ISO 시각이 아니라 epoch ms. */
  dismissAt?: string;
};
