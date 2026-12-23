import type { FeatureDeps, WorkerFeature } from '../feature.js';
import type { MailMessage } from './mail.js';

// add_event 도구와 승인한 일정 넣기(connect.calendar_add)(#474).
/** `look_up` 이 찾은 메일. `lines[n]` 은 `mails[n]` 을 가려 쓴 읽는 모델용 줄이다. */
export interface MailFound {
  mails: MailMessage[];
  lines: string[];
  timeZone: string;
}

/** `purpose=add_event` 인 look_up: 답 대신 일정 카드를 띄운다. 띄웠으면 true. null 이면 아직 없다. */
export const proposeFromMail = null as
  | ((deps: FeatureDeps, o: { userId: string; asked: string; clientId: string; taskId?: string }, found: MailFound) => Promise<boolean>)
  | null;

export const addEventFeature: WorkerFeature = { name: 'connect-add-event' };
