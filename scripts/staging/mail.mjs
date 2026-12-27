// 이메일 가입·로그인 한 번. 처음에는 가입하고 그 기기로 로그인한다. 계정이 있으면 새 기기로 로그인해 확인 코드를 넣는다.
// 확인 코드는 스테이징 메일함(mailpit)의 API 에서 읽는다.
import { randomUUID } from 'node:crypto';

export const MAIL_PASSWORD = 'staging-check-passphrase-not-real';

export async function emailCheck({ api, mail, email, invites, signal: outer }) {
  const signal = AbortSignal.any([outer, AbortSignal.timeout(10_000)]);
  async function request(base, path, body, expected = [200]) {
    const res = await fetch(`${base}${path}`, { method: body ? 'POST' : 'GET', signal, headers: body ? { 'content-type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    if (!expected.includes(res.status)) throw new Error(`${path.split('?')[0].replace(/message\/.*/, 'message/…')}: ${res.status}`);
    return { status: res.status, body: text ? JSON.parse(text) : {} };
  }
  const post = async (path, body, expected) => (await request(api, `/v1/auth/password/${path}`, body, expected)).body;
  const inbox = async () => (await request(mail, `/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).body.messages ?? [];

  /** 지금 있는 메일을 적어 두고, 그 뒤에 온 메일의 확인 코드를 기다린다. 메일은 api 가 답한 뒤에 나간다. */
  async function mailbox() {
    const seen = new Set((await inbox()).map((m) => m.ID));
    return async () => {
      for (;;) {
        for (const { ID } of await inbox()) {
          if (seen.has(ID)) continue;
          seen.add(ID);
          const code = /확인 코드: (\d{4}) (\d{4})/.exec((await request(mail, `/api/v1/message/${ID}`)).body.Text);
          if (code) return code[1] + code[2];
        }
        await new Promise((r) => setTimeout(r, 200));
      }
    };
  }

  const device = { id: randomUUID(), model: 'staging-check', appVersion: '0' };
  const login = (extra) => request(api, '/v1/auth/password/login', { email, password: MAIL_PASSWORD, device, ...extra }, [200, 401]);

  const next = await mailbox();
  const first = await login();
  if (first.status === 200) {
    if (first.body.status !== 'device_code_required') throw new Error('새 기기인데 확인 코드를 묻지 않았다');
    if (!first.body.mail) {
      // 같은 주소의 확인 코드 메일은 1분·1시간·하루 한도가 있다. 한도가 아니면 서버가 메일을 못 보내는 것이다.
      if (!first.body.retryAfterSeconds) throw new Error('서버가 확인 코드 메일을 보내지 못한다');
      return { note: '로그인만 확인: 확인 코드 메일 한도라 코드 확인은 건너뜀' };
    }
    const { accessToken } = await post('login/verify', { flowId: first.body.flowId, code: await next(), device });
    if (!accessToken) throw new Error('로그인 토큰이 없다');
    return { note: '로그인: 메일 코드 확인' };
  }

  let started = await request(api, '/v1/auth/password/signup/start', { email, device }, [200, 403]);
  while (started.status === 403) {
    const code = invites.shift();
    if (!code) throw new Error('이메일 가입에 쓸 초대 코드가 없다(STAGING_INVITES)');
    const { body } = await request(api, '/v1/invites/check', { code }, [200, 400, 404, 409, 410]);
    if (body.inviteToken) started = await request(api, '/v1/auth/password/signup/start', { email, device, inviteToken: body.inviteToken }, [200, 403]);
  }
  const { signupToken } = await post('signup/verify', { flowId: started.body.flowId, code: await next(), device });
  const { trustToken } = await post('signup/complete', { signupToken, password: MAIL_PASSWORD, device });
  const again = await login({ trustToken });
  if (!again.body.accessToken) throw new Error('가입한 계정으로 로그인하지 못했다');
  return { note: '가입: 메일 코드 확인 · 로그인' };
}
