// 계정 삭제 한 번(명세 16 §7). 이번 실행에서 만든 계정 하나만 지운다.
// 상대 계정이 낸 초대 링크로 가입해, 용건을 한 번 주고받고, 지운 뒤 같은 이메일로 다시 가입한다.
import { setTimeout as sleep } from 'node:timers/promises';
import { DELETED_USER_NAME } from '../../server/packages/protocol/dist/index.js';
import { createClient } from './client.mjs';
import { signIn } from './signIn.mjs';

/** worker 가 지우기를 끝낼 때까지의 한도. worker 는 10초마다 집는다. */
const DONE_SECONDS = 90;

const check = (ok, message) => {
  if (!ok) throw new Error(message);
};

/**
 * @param {{ api: string, sub: string, peer: object, signal: AbortSignal,
 *   befriend: (owner: object, peer: object, alias: string) => Promise<string>,
 *   talk: (from: object, alias: string) => Promise<string> }} o
 * `connect` 는 지울 계정의 기기를 만든다(시험이 바꿔 넣는다).
 * `peer` 는 남는 계정, `sub` 는 지울 계정(이번 실행에만 쓰는 이름). `talk` 는 끝난 용건의 id 를 낸다.
 */
export async function deletionCheck({ api, sub, peer, signal, befriend, talk, connect = createClient }) {
  const opened = [];
  /** 지울 계정의 이메일로 가입한다. 초대는 남는 계정의 링크라 초대 코드가 더 들지 않는다. */
  const join = async (onDrop) => {
    const { code } = await peer.call('POST', '/v1/invite-links');
    // 지울 계정은 늘 처음 보는 사용자다(가입할 때도, 지운 뒤에도).
    const c = await connect({ api, sub, invites: [code], fresh: true, signal, onDrop });
    opened.push(c);
    return c;
  };
  /** 거절돼야 하는 요청의 오류 글. */
  const refused = (c, ...request) =>
    c.call(...request).then(
      () => {
        throw new Error(`${request[0]} ${request[1]} 가 거절되지 않았다`);
      },
      (e) => e.message,
    );

  try {
    let cut;
    const dropped = new Promise((resolve, reject) => {
      cut = resolve;
      signal.addEventListener('abort', () => reject(new Error('삭제한 세션의 연결이 끊기지 않았다')), { once: true });
    });
    dropped.catch(() => {});
    const a = await join(() => cut());
    const contactId = await befriend(peer, a, '지은');
    await befriend(a, peer, '서연');
    const errandId = await talk(peer, '지은');
    const errand = () => peer.call('GET', `/v1/peer/errands/${errandId}`);
    const said = (await errand()).messages;
    check(said.some((m) => m.mine) && said.some((m) => !m.mine), '용건에 양쪽의 말이 없다');

    const mine = async () => JSON.stringify([(await a.call('GET', '/v1/contacts')).contacts, (await a.call('GET', '/v1/messages?limit=100')).messages.map((m) => m.id)]);
    const before = await mine();
    const wrong = await refused(a, 'DELETE', '/v1/me', { pickleName: '다른 이름' });
    check(wrong.includes('pickle_name_mismatch'), `틀린 피클 이름의 답이 다르다: ${wrong}`);
    check((await mine()) === before, '틀린 피클 이름인데 무언가 지워졌다');

    await a.call('DELETE', '/v1/me', { pickleName: '피클' });
    await dropped;
    for (const path of ['/v1/me', '/v1/messages?limit=1', '/v1/contacts']) {
      check((await refused(a, 'GET', path)).includes(': 401 '), `지운 세션으로 ${path} 를 읽는다`);
    }
    check((await refused(a, 'POST', '/v1/auth/refresh', { refreshToken: a.session.refreshToken })).includes('account_deleted'), '갱신이 지운 계정이라고 답하지 않는다');

    // 로그인 시작은 IP 당 10분에 60번이라 3초마다 묻는다.
    // 끝난 신호: 신원이 지워지면 같은 이메일의 로그인이 처음 보는 사람(초대 필요)이 된다.
    const limit = AbortSignal.any([signal, AbortSignal.timeout(DONE_SECONDS * 1000)]);
    try {
      while ((await signIn({ api, sub, signal: limit })).error !== 'invite_required') await sleep(3000, undefined, { signal: limit });
    } catch (e) {
      throw limit.aborted ? new Error('worker 가 삭제를 끝내지 않았다') : e;
    }

    const again = await join();
    check(again.session.user.id !== a.session.user.id && again.session.user.onboardingStep === 'terms', '같은 이메일의 가입이 새 계정이 아니다');
    check((await again.call('GET', '/v1/contacts')).contacts.length === 0, '새 계정에 옛 연락처가 있다');
    const old = new Set(JSON.parse(before)[1]);
    check((await again.call('GET', '/v1/messages?limit=100')).messages.every((m) => !old.has(m.id)), '새 계정에 옛 대화가 있다');

    // 상대의 연락처는 남고, 정한 별명이 있어도 「탈퇴한 사용자」로 보인다(명세 16 §7).
    const kept = (await peer.call('GET', '/v1/contacts')).contacts.find((c) => c.id === contactId);
    check(kept, '상대의 연락처가 사라졌다');
    check(kept.alias === DELETED_USER_NAME, `상대의 연락처에 지운 계정이 「${kept.alias}」 로 보인다`);
    check(JSON.stringify((await errand()).messages) === JSON.stringify(said), '상대의 용건 대화가 달라졌다');
    // 연락처를 지워도 용건의 이름 자리는 같다.
    await peer.call('DELETE', `/v1/contacts/${contactId}`);
    const { contactName } = await errand();
    check(contactName === DELETED_USER_NAME, `지운 계정의 이름 자리가 「${contactName}」 이다`);
  } finally {
    for (const c of opened) c.close();
  }
}
