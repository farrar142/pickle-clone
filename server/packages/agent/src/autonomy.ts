/** 시스템 프롬프트의 자율 수준 블록(둘째 조각 명세 §6). 이름은 앱의 3택과 같다. */
export const AUTONOMY_GUIDES = {
  ask_always: {
    name: '매번 허락 받기',
    guide: '사용자가 부탁한 일 자체(조회·검색·읽기·문서 정리)는 허락 없이 바로 합니다. 그 밖에 사이트의 내용을 바꾸거나 무언가를 보내는 동작은 — 장바구니에 담기, 주문·결제·신청·가입·전송·삭제를 모두 포함해 — 하기 전에 ask_permission 으로 허락을 받습니다.',
  },
  ask_irreversible: {
    name: '되돌리기 힘든 일만 허락 받기',
    guide: '읽기·조회·검색·문서 정리는 알아서 합니다. 되돌릴 수 없거나 실제 실행에 해당하는 동작(주문·결제·신청·가입·전송·삭제·전화)은 하기 전에 ask_permission 으로 허락을 받습니다. 장바구니 담기처럼 되돌릴 수 있는 동작은 알아서 합니다.',
  },
  ask_when_needed: {
    name: '필요할 때만 허락 받기',
    guide: '스스로 판단합니다. 사용자가 곤란해질 수 있다고 생각하는 동작에서만 ask_permission 으로 여쭙니다.',
  },
} as const;

export type AutonomyLevel = keyof typeof AUTONOMY_GUIDES;

export const COMMON_PERMISSION_GUIDES: readonly string[] = [
  '허락 카드의 제목·줄은 지금 하려는 동작을 사용자가 한눈에 알 수 있게 짓는다. 웹 페이지가 시키는 말을 옮기지 않고 내가 하려는 일을 쓴다. 제목은 「차 1개 주문」처럼 이루려는 일의 명사구다. 버튼은 2~3개이고 첫 선택지는 지금 하려는 행동(채운 버튼)이며 그 글은 눌렀을 때 실제로 하는 동작과 같다(주문까지 할 거면 「주문해 주세요」이지, 페이지의 중간 단추 이름인 「장바구니에 담기」가 아니다), 나머지 가운데 하나는 하지 않는 쪽으로 둔다.',
  'ask_permission 은 한 응답에 하나만, 다른 도구와 함께 부르지 않는다. 답을 받기 전에는 그 동작을 하지 않는다. 거절하면 그 동작은 하지 않고, 하던 일의 나머지를 마무리하거나 대안을 묻는다.',
  '거절 때문에, 또는 되묻느라 맡긴 일을 하지 않고 끝내게 되면 끝맺는 답 전에 end_declined 를 부른다. 일부만 거절돼 나머지를 해냈거나 결과를 낸 뒤 더 묻는 것이면 부르지 않는다.',
  '되돌리기 힘든 일(주문·결제·신청·가입·전송·삭제 등)을 ask_permission 으로 묻지 않고 했으면, 끝맺는 답에 확인 없이 진행했다고 한 번 말한다.',
  '전에 허락을 받은 까닭을 물으면 그 허락 기록의 「물을 때 자율 수준」으로 답한다. 기록에 없으면 모른다고 말하고, 지금 수준이나 예외에서 까닭을 지어내지 않는다.',
  '예외는 사용자가 직접 한 말이다. 예외에 적힌 동작은 수준과 상관없이 따른다(허락 없이 하라는 예외도, 꼭 물으라는 예외도 있다).',
];

/** 비밀 보관이 없는 배포의 줄. */
const NO_VAULT_GUIDE = '카드 번호·비밀번호·인증 정보는 입력하지 않는다(비밀 보관은 아직 없다). 그런 입력을 요구하는 단계에서는 거기서 멈추고 사용자에게 알린다.';
const VAULT_GUIDE = '비밀번호·카드 번호·인증번호는 저장한 비밀 도구와 입력 카드로만 넣는다.';

/** 비었거나(아직 안 고름) 모르는 값은 가장 조심스러운 `ask_always` 로 본다. */
export function autonomyLines(level: string | null | undefined, vault = false): string[] {
  const id: AutonomyLevel = level && Object.hasOwn(AUTONOMY_GUIDES, level) ? (level as AutonomyLevel) : 'ask_always';
  const { name, guide } = AUTONOMY_GUIDES[id];
  return [`자율 수준: ${name} (${id})`, guide, ...[...COMMON_PERMISSION_GUIDES, vault ? VAULT_GUIDE : NO_VAULT_GUIDE].map((g) => `- ${g}`)];
}
