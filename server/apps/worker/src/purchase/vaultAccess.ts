import { eq } from 'drizzle-orm';
import { vaultKeys, type Db } from '@pickle/db';
import { VaultError, type SecretVault } from '@pickle/vault';

/**
 * 위임 기한이 지난 계정의 값은 꺼내지 않는다(명세 09 §5). 재설정은 기한을 지금으로 당기지만 노드의 위임은
 * 폰의 서명 없이 끌 수 없어, worker 가 부르지 않는 것으로 막는다.
 */
export function withinAccess(vault: SecretVault, db: Db, now: () => Date = () => new Date()): SecretVault {
  return {
    nodes: () => vault.nodes(),
    challenge: (node) => vault.challenge(node),
    command: (node, o) => vault.command(node, o),
    listLog: (request) => vault.listLog(request),
    store: (o) => vault.store(o),
    discard: (o) => vault.discard(o),
    query: (o) => vault.query(o),
    release: async (o) => {
      const [key] = await db.select({ until: vaultKeys.accessUntil }).from(vaultKeys).where(eq(vaultKeys.userId, o.userId)).limit(1);
      if (key?.until && key.until <= now()) throw new VaultError('delegation_absent');
      return vault.release(o);
    },
  };
}
