// `LoginStateStore` 의 지금 구현(명세 §9): 저장마다 새 데이터 키를 노드 `store` 로 남기고,
// 상태 JSON 은 그 키로 암호화해 객체 저장소에 둔다. 서버에 따로 두는 키는 없다.
import { createCipheriv, createDecipheriv, randomBytes, randomInt, randomUUID } from 'node:crypto';
import type { ObjectStore } from '@pickle/storage';
import { VaultError } from './errors.js';
import type { LoginStateRows } from './loginStateRows.js';
import type { LoginState, LoginStateStore, SecretVault } from './vault.js';

const NAME_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const stateName = (): string => `STATE_${Array.from({ length: 8 }, () => NAME_CHARS[randomInt(NAME_CHARS.length)]).join('')}`;

// 다른 사용자·도메인의 암호문을 바꿔 끼우면 열리지 않는다.
const aadOf = (userId: string, domain: string): Buffer => Buffer.from(`${userId}\n${domain}`);

export class NodeLoginStateStore implements LoginStateStore {
  constructor(
    private readonly deps: {
      rows: LoginStateRows;
      objects: ObjectStore;
      vault: Pick<SecretVault, 'store' | 'release'>;
    },
  ) {}

  async save(o: Parameters<LoginStateStore['save']>[0]): Promise<void> {
    o.signal?.throwIfAborted();
    o.onStep?.('vault_store');
    const dataKey = randomBytes(32);
    const { record } = await this.deps.vault.store({
      userId: o.userId,
      keyId: o.keyId,
      name: stateName(),
      sites: [o.domain],
      value: dataKey.toString('base64url'),
      context: o.context,
    });
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', dataKey, iv);
    cipher.setAAD(aadOf(o.userId, o.domain));
    const sealed = Buffer.concat([iv, cipher.update(JSON.stringify(o.state), 'utf8'), cipher.final(), cipher.getAuthTag()]);
    // 객체 이름을 저장마다 새로 지어, 겹쳐 저장해도 행의 키 기록과 암호문이 어긋나지 않게 한다.
    const objectKey = `users/${o.userId}/vault/login-state/${randomUUID()}`;
    o.signal?.throwIfAborted();
    o.onStep?.('object_put');
    await this.deps.objects.put(objectKey, sealed, 'application/octet-stream');
    // 늦게 끝난 저장이 그 뒤의 작업이 남긴 것을 덮지 않게, 새 객체는 거두고 그만둔다.
    if (o.signal?.aborted) await this.drop([objectKey]);
    o.signal?.throwIfAborted();
    o.onStep?.('row_put');
    const replaced = await this.deps.rows.put({ userId: o.userId, domain: o.domain, keyRecord: record, objectKey });
    if (replaced) await this.drop([replaced]);
  }

  async load(o: { userId: string; domain: string; context: string }): Promise<LoginState | null> {
    const row = await this.deps.rows.get(o.userId, o.domain);
    if (!row) return null;
    const sealed = await this.deps.objects.get(row.objectKey);
    if (!sealed) return null;
    const { value } = await this.deps.vault.release({
      userId: o.userId,
      source: { record: row.keyRecord },
      field: 'value',
      origin: `https://${o.domain}`,
      context: o.context,
    });
    try {
      const bytes = Buffer.from(sealed);
      const decipher = createDecipheriv('aes-256-gcm', Buffer.from(value, 'base64url'), bytes.subarray(0, 12), { authTagLength: 16 });
      decipher.setAAD(aadOf(o.userId, o.domain));
      decipher.setAuthTag(bytes.subarray(-16));
      return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString('utf8')) as LoginState;
    } catch {
      throw new VaultError('record_invalid', true);
    }
  }

  async domains(userId: string): Promise<string[]> {
    return this.deps.rows.domains(userId);
  }

  async users(): Promise<string[]> {
    return this.deps.rows.users();
  }

  async delete(o: { userId: string; domain?: string }): Promise<void> {
    await this.drop(await this.deps.rows.remove(o.userId, o.domain));
  }

  // 행(데이터 키 기록)이 이미 없어 남은 암호문은 아무도 열지 못한다. 지우기가 실패해도 넘어간다.
  private async drop(objectKeys: string[]): Promise<void> {
    await Promise.allSettled(objectKeys.map((key) => this.deps.objects.delete(key)));
  }
}
