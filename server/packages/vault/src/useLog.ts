// `UseLogReader` 의 지금 구현: MinIO Object Lock 해시 버킷을 읽기 전용 계정으로 읽는다.
// AWS S3 로 바꿀 때는 끝점·자격 증명만 다르다(명세 §13).
import { Client } from 'minio';
import { logBuckets, logPrefix } from './logNames.js';
import type { LogFamily, UseLogReader } from './vault.js';

export interface MinioUseLogReaderConfig {
  /** `host:port` 또는 `http(s)://host:port` */
  endpoint: string;
  accessKey: string;
  secretKey: string;
  /** `VAULT_LOG_NAME` */
  logName: string;
  region?: string;
}

// `log/list` 가 주는 이름 꼬리의 글자만 받는다. `/` 가 있으면 다른 계정의 접두어로 나갈 수 있다.
const TAIL = /^[A-Za-z0-9_~.-]{1,900}$/;
const isTail = (name: string): boolean => TAIL.test(name) && name !== '.' && name !== '..';
const PARALLEL = 8;
/** 노드가 쓰는 기록 본문의 상한 */
const MAX_BODY_BYTES = 1024 * 1024 + 64;

export class MinioUseLogReader implements UseLogReader {
  private readonly client: Client;
  private readonly bucket: string;

  constructor(config: MinioUseLogReaderConfig) {
    const url = new URL(config.endpoint.includes('://') ? config.endpoint : `http://${config.endpoint}`);
    this.client = new Client({
      endPoint: url.hostname,
      ...(url.port ? { port: Number(url.port) } : {}),
      useSSL: url.protocol === 'https:',
      accessKey: config.accessKey,
      secretKey: config.secretKey,
      // 정해 두지 않으면 버킷 위치를 묻는데, 읽기 계정에는 그 권한이 없다.
      region: config.region ?? 'us-east-1',
    });
    this.bucket = logBuckets(config.logName).hashed;
  }

  async read(o: { keyId: string; family: LogFamily; names: string[] }): Promise<Array<{ name: string; body: Uint8Array | null }>> {
    const front = `${logPrefix(o.keyId)}/${o.family}/`;
    const found: Array<{ name: string; body: Uint8Array | null }> = [];
    for (let at = 0; at < o.names.length; at += PARALLEL) {
      const batch = o.names.slice(at, at + PARALLEL).map(async (name) => ({ name, body: isTail(name) ? await this.get(front + name) : null }));
      found.push(...(await Promise.all(batch)));
    }
    return found;
  }

  private async get(key: string): Promise<Uint8Array | null> {
    try {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of await this.client.getObject(this.bucket, key)) {
        size += (chunk as Buffer).length;
        if (size > MAX_BODY_BYTES) return null;
        chunks.push(chunk as Buffer);
      }
      return new Uint8Array(Buffer.concat(chunks));
    } catch (e) {
      if ((e as { code?: string }).code === 'NoSuchKey') return null;
      throw e;
    }
  }
}
