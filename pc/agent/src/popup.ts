// 확장 팝업의 단추를 PC 쪽 실행에 잇는다(명세 08 §8·§13).
import { effectiveLevel, lowestLevel, type PcLevel } from '@pickle/pc-protocol';
import type { PcRuntime } from '@pickle/pc-protocol/agent';
import type { Bridge, PopupStatus } from './bridge.js';

export function bindPopup(
  bridge: Pick<Bridge, 'setStatus' | 'onCommand'>,
  runtime: Pick<PcRuntime, 'cap' | 'fixed' | 'cancelAll' | 'stopAll'>,
  o: {
    status: () => Omit<PopupStatus, 'level'>;
    /** 낮춘 PC 고정 상한을 저장한다. */
    saveFixed: (level: PcLevel) => void;
    /** 서버 말 없이 열쇠를 지운다. */
    disconnect: () => void;
    now?: () => number;
    /** 창을 다루는 중이면 그 작업도 멈춘다. */
    stopScreen?: () => void;
    screen?: { setOn(on: boolean): void; clearGrants(): void };
  },
): () => void {
  const update = (): void => bridge.setStatus({ ...o.status(), level: effectiveLevel({ cap: runtime.cap, fixed: runtime.fixed, server: 'ask_when_needed', now: (o.now ?? Date.now)() }) });
  bridge.onCommand((c) => {
    if (c.command === 'stop') {
      o.stopScreen?.();
      runtime.stopAll();
    }
    else if (c.command === 'disconnect') {
      runtime.cancelAll();
      o.disconnect();
    } else if (c.command === 'lower') {
      // 낮추기만 된다. 올리는 것은 폰의 서명뿐이다.
      runtime.fixed = lowestLevel(runtime.fixed ?? c.level, c.level);
      o.saveFixed(runtime.fixed);
    } else if (c.command === 'screen') o.screen?.setOn(c.value === true);
    else if (c.command === 'screenClear') o.screen?.clearGrants();
    update();
  });
  update();
  return update;
}
