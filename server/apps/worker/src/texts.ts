import type { WireMessage } from '@pickle/protocol';

/** 자기소개 말풍선(명세 §2, 관찰 캡처 04에서 첫 조각에 있는 기능만 남김). */
export const introTexts = (userName: string): string[] => [
  `안녕하세요! 저는 단순한 어시스턴트가 아니라, 직접 일을 처리하는 ${userName}님의 에이전트예요.`,
  '저는 저만의 컴퓨터가 있어서, 웹에서 조사하고 문서로 정리하는 일을 할 수 있어요.',
  '본격적으로 일을 맡기시기 전에, 제가 어디까지 알아서 해도 될까요?',
];

export const CHOICE_PROMPT = '제가 어디까지 알아서 해도 될까요?';

/** 3택을 고른 뒤의 확인 말풍선(관찰 캡처 10의 「좋아요! 앞으로 …」 꼴). */
export const confirmText = (choiceId: string): string | null => {
  const tail = ' 바꾸고 싶으실 때는 언제든 말씀만 해주세요.';
  switch (choiceId) {
    case 'ask_always':
      return `좋아요! 앞으로 부탁하신 일만 하고, 모든 작업은 시작하기 전에 꼭 먼저 여쭤볼게요.${tail}`;
    case 'ask_irreversible':
      return `좋아요! 앞으로 메일·일정 확인이나 조사 같은 가벼운 일은 제가 알아서 챙기고, 결제나 전화, 메시지 발송처럼 되돌리기 힘든 일은 꼭 먼저 여쭤볼게요.${tail}`;
    case 'ask_when_needed':
      return `좋아요! 앞으로 스스로 판단해서 일을 처리하고, 허락이 필요하다고 생각할 때만 여쭤볼게요.${tail}`;
    default:
      return null;
  }
};

export type MessageKind = WireMessage['kind'];
