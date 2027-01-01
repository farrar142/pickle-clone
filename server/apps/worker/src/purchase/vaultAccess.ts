import { eq } from 'drizzle-orm';
import { vaultKeys, type Db } from '@pickle/db';
import { VaultError, type ConnectedVault, type SecretVault } from '@pickle/vault';

/**
 * 위임 기한이 지난 계정의 값은 꺼내지 않는다(명세 09 §5). 재설정은 기한을 지금으로 당기지만 노드의 위임은
 * 폰의 서명 없이 끌 수 없어, worker 가 부르지 않는 것으로 막는다. 노드가 토큰을 들고 보내는 호출도 같다.
 */
export function withinAccess(vault: SecretVault, db: Db, now: () => Date = () => new Date()): SecretVault {
  const open = async (userId: string): Promise<void> => {
    const [key] = await db.select({ until: vaultKeys.accessUntil }).from(vaultKeys).where(eq(vaultKeys.userId, userId)).limit(1);
    if (key?.until && key.until <= now()) throw new VaultError('delegation_absent');
  };
  const node = vault.connected;
  const definedAuthorizeUrl = node?.definedAuthorizeUrl?.bind(node);
  // 회수(`revoke`)는 막지 않는다: 접근이 꺼진 뒤의 끊기·계정 삭제가 토큰을 거둔다.
  const connected: ConnectedVault | undefined = node && {
    ...(definedAuthorizeUrl ? { definedAuthorizeUrl } : {}),
    oauthBegin: (o) => node.oauthBegin(o),
    oauthComplete: async (o) => (await open(o.userId), node.oauthComplete(o)),
    refresh: async (o) => (await open(o.userId), node.refresh(o)),
    revoke: (o) => node.revoke(o),
    forward: async (o) => (await open(o.userId), node.forward(o)),
    mailVerify: async (o) => (await open(o.userId), node.mailVerify(o)),
    mailRead: async (o) => (await open(o.userId), node.mailRead(o)),
    mailSubmit: async (o) => (await open(o.userId), node.mailSubmit(o)),
  };
  return {
    ...(connected ? { connected } : {}),
    nodes: () => vault.nodes(),
    challenge: (node) => vault.challenge(node),
    command: (node, o) => vault.command(node, o),
    listLog: (request) => vault.listLog(request),
    store: (o) => vault.store(o),
    discard: (o) => vault.discard(o),
    query: (o) => vault.query(o),
    release: async (o) => {
      await open(o.userId);
      return vault.release(o);
    },
  };
}
