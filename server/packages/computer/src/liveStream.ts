import type { LiveConnection } from '@pickle/protocol';
import type { ComputerEndpoint } from './launcher.js';

/** 작업 컴퓨터의 원격 화면(worker). 지금 구현은 컨테이너의 neko(넷째 조각 명세 §10). */
export interface LiveStream {
  /** 켜고 접속 정보를 준다. 이미 켜져 있으면 같은 정보. */
  start(ep: ComputerEndpoint): Promise<LiveConnection>;
  /** 끄고, 꺼진 것을 확인해야 돌아온다. 확인하지 못하면 던진다(부르는 쪽은 컨테이너를 지운다). */
  stop(ep: ComputerEndpoint): Promise<void>;
}
