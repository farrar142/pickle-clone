import { triggerOf } from '@pickle/events';
import type { Marks } from './marks.js';
import type { AutomationRow } from './automationContract.js';

/** 바깥 신호(메일·일정·웹)가 시작시키는가. 그 일은 오염이고 PC 로 옮기지 않는다. */
export const isOutsideTriggered = (a: AutomationRow): boolean => triggerOf(a).type !== 'cycle';

export const automationMarks = (a: AutomationRow): Marks => (isOutsideTriggered(a) ? { tainted: true, outsideAt: null } : { tainted: a.tainted, outsideAt: a.outsideAt });
