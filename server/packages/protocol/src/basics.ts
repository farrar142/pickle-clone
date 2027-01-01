/** 삭제한 계정(401)과 삭제 중인 계정(409)의 오류 코드(명세 16 §7). */
export const ACCOUNT_DELETED = 'account_deleted';
export const ACCOUNT_DELETING = 'account_deleting';
/** 정지한 계정의 요청(403). */
export const ACCOUNT_SUSPENDED = 'account_suspended';

/** 탈퇴한 상대의 이름 자리(명세 16 §7). */
export const DELETED_USER_NAME = '탈퇴한 사용자';

/** `GET /v1/me/deletion`: 삭제 화면이 보여 주는 지금 상태. */
export interface AccountDeletionPreview {
  /** 온보딩 중이라 피클이 없으면 null: 이름을 묻지 않는다. */
  pickleName: string | null;
  tasks: number;
  schedules: number;
  calls: number;
  /** 연결해 둔 서비스(`google`·`naver` …). */
  connections: string[];
}

/** 피클 이름이 다르다(400). */
export const PICKLE_NAME_MISMATCH = 'pickle_name_mismatch';
