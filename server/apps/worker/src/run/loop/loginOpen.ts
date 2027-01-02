/** 연결 작업의 로그인 흐름을 연다. 작업을 시작할 때, 흐름이 만료했을 때, 「허락」 뒤에 새 `state` 가 필요할 때 부른다. */
import { logFailure } from '@pickle/agent';
import { requestedScopes } from '@pickle/core/task/consent.js';
import { StalledError, withStall } from './base.js';
import type { Desk } from './desk.js';

/** 새 흐름을 만들어 인가 주소를 연다. 열지 못하면 `outcome` 에 까닭을 남긴다. */
export async function openLogin(d: Desk): Promise<void> {
  const run = d.login!;
  try {
    const { url, state, supported } = await run.task.start();
    Object.assign(run, { state, got: null, refused: false, requested: requestedScopes(url), supported: supported ?? [] });
    const session = d.session!;
    if (!session.navigate) throw new Error('이 컴퓨터는 인가 주소를 열 수 없다');
    await withStall(d.stallMs, 'login_open', () => session.navigate!(url)).catch((e: unknown) => {
      if (e instanceof StalledError) throw e;
      // 바로 돌려보내면 204 로 끊겨 이동이 실패로 보인다.
      if (run.got || run.refused) return;
      // 이 오류 글에는 인가 주소가 들어 있어 원인을 달지 않는다.
      throw new Error('로그인 화면을 열지 못했다');
    });
  } catch (e) {
    if (e instanceof StalledError) throw e;
    logFailure('login_not_opened', { taskId: d.taskId }, e);
    run.outcome = { error: e };
  }
}
