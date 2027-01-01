// 노드를 거치는 큰 메일: 시간 제한을 늘리고, 나가기 전에 거절된 것이 확실하면 보내지 않았다고 한다.
import { describe, expect, it } from 'vitest';
import { VaultError, type ConnectedVault, type VaultErrorCode } from '@pickle/vault';
import { nodeFetch } from '@pickle/core/connect/node.js';
import { gmailSink } from '../../src/connect/gmail.js';
import { MailNotSent, type OutgoingMail } from '../../src/connect/mail.js';
import { nodeSubmit } from '../../src/connect/naver.js';
import { outlookSink } from '../../src/connect/outlook.js';

const seen: number[] = [];
function fetchOf(fail: () => VaultError | null) {
  const connected = {
    forward: async (o: { timeoutMs: number }) => {
      seen.push(o.timeoutMs);
      const error = fail();
      if (error) throw error;
      return { status: 202, headers: [] as Array<[string, string]>, body: Buffer.from('{}') };
    },
  } as unknown as ConnectedVault;
  const node = { connected, definitions: { bytes: Buffer.alloc(0), sha256: 'x' }, client: { clientId: 'c', clientSecret: 's', redirectUri: 'r' } };
  return nodeFetch({} as never, node, { userId: 'u', connectionId: 'c', context: '시험', record: {} as never });
}

const mail = (bytes: number): OutgoingMail => ({ from: 'a@example.com', to: ['b@example.com'], cc: [], bcc: [], subject: 's', body: 'b', attachments: [{ name: 'a.bin', mime: 'application/octet-stream', data: new Uint8Array(bytes) }] });

const SINKS = {
  gmail: (call: ReturnType<typeof fetchOf>) => gmailSink('https://gmail.test', call),
  outlook: (call: ReturnType<typeof fetchOf>) => outlookSink('https://graph.test/v1.0', call),
};

describe.each(Object.entries(SINKS))('%s', (_, sink) => {
  it.each<VaultErrorCode>(['too_large', 'capacity_unavailable', 'account_limit', 'log_store_unavailable', 'provider_unreachable'])('노드가 보내기 전에 %s 로 거절하면 보내지 않은 것이다', async (code) => {
    await expect(sink(fetchOf(() => new VaultError(code))).send(mail(10))).rejects.toBeInstanceOf(MailNotSent);
  });

  it.each([new VaultError('unreachable'), new VaultError('internal'), new VaultError('timeout', true), new VaultError('too_large', true)])('나갔을 수 있으면 모른다: %s %#', async (error) => {
    await expect(sink(fetchOf(() => error)).send(mail(10))).rejects.not.toBeInstanceOf(MailNotSent);
  });
});

it('큰 본문은 노드의 시간 제한을 늘린다', async () => {
  seen.length = 0;
  const call = fetchOf(() => null);
  await call('https://graph.test/v1.0/me/x', { method: 'POST', body: 'x' });
  await call('https://graph.test/v1.0/me/x', { method: 'POST', body: new Uint8Array(2 * 1024 * 1024) });
  expect(seen).toEqual([20_000, 120_000]);
});

it('네이버: 나가기 전의 거절은 보내지 않은 것이고, 끊긴 것은 모른다', async () => {
  const submit = (error: VaultError) => nodeSubmit({ submit: () => Promise.reject(error) })(['b@example.com'], Buffer.from('x'));
  await expect(submit(new VaultError('capacity_unavailable'))).rejects.toBeInstanceOf(MailNotSent);
  await expect(submit(new VaultError('outcome_unknown', true))).rejects.not.toBeInstanceOf(MailNotSent);
});
