import { Readable } from 'node:stream';
import { Client } from 'minio';

/** 보관함 객체 저장소(MinIO). 시험에서는 메모리 구현을 끼운다. */
export interface ObjectStore {
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
  /** 없으면 `null`. */
  get(key: string): Promise<Uint8Array | null>;
  /** 없는 것을 지워도 성공이다. */
  delete(key: string): Promise<void>;
}

export interface MinioConfig {
  /** `host:port` 또는 `http(s)://host:port`. */
  endpoint: string;
  accessKey: string;
  secretKey: string;
  bucket: string;
}

/** 환경 변수에서 MinIO 설정을 읽는다. `MINIO_ENDPOINT` 가 없으면 `null`(보관 없이 도는 배포·시험). */
export function minioConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MinioConfig | null {
  if (!env.MINIO_ENDPOINT) return null;
  const need = (k: string): string => {
    const v = env[k];
    if (!v) throw new Error(`환경 변수 ${k} 가 비어 있다 — .env 에 채운다`);
    return v;
  };
  return { endpoint: env.MINIO_ENDPOINT, accessKey: need('MINIO_ROOT_USER'), secretKey: need('MINIO_ROOT_PASSWORD'), bucket: env.MINIO_BUCKET || 'pickle' };
}

function parseEndpoint(raw: string): { endPoint: string; port: number | undefined; useSSL: boolean } {
  const u = new URL(raw.includes('://') ? raw : `http://${raw}`);
  return { endPoint: u.hostname, port: u.port ? Number(u.port) : undefined, useSSL: u.protocol === 'https:' };
}

export class MinioStore implements ObjectStore {
  private readonly client: Client;
  private ensured: Promise<void> | null = null;
  constructor(private readonly cfg: MinioConfig) {
    const e = parseEndpoint(cfg.endpoint);
    this.client = new Client({ endPoint: e.endPoint, ...(e.port ? { port: e.port } : {}), useSSL: e.useSSL, accessKey: cfg.accessKey, secretKey: cfg.secretKey });
  }

  /** 버킷이 없으면 만든다(처음 한 번). 동시에 만들어도 이미 있다는 오류는 넘긴다. */
  private ensureBucket(): Promise<void> {
    this.ensured ??= (async () => {
      if (await this.client.bucketExists(this.cfg.bucket)) return;
      try {
        await this.client.makeBucket(this.cfg.bucket);
      } catch (e) {
        if (!(await this.client.bucketExists(this.cfg.bucket))) throw e;
      }
    })().catch((e) => {
      this.ensured = null;
      throw e;
    });
    return this.ensured;
  }

  async put(key: string, data: Uint8Array, contentType: string): Promise<void> {
    await this.ensureBucket();
    await this.client.putObject(this.cfg.bucket, key, Buffer.from(data), data.byteLength, { 'Content-Type': contentType });
  }

  async get(key: string): Promise<Uint8Array | null> {
    await this.ensureBucket();
    let stream: Readable;
    try {
      stream = (await this.client.getObject(this.cfg.bucket, key)) as Readable;
    } catch (e) {
      if ((e as { code?: string }).code === 'NoSuchKey') return null;
      throw e;
    }
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    return new Uint8Array(Buffer.concat(chunks));
  }

  async delete(key: string): Promise<void> {
    await this.ensureBucket();
    await this.client.removeObject(this.cfg.bucket, key);
  }
}

/** 시험·로컬용 메모리 저장소. */
export class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, { data: Uint8Array; contentType: string }>();
  async put(key: string, data: Uint8Array, contentType: string): Promise<void> {
    this.objects.set(key, { data: new Uint8Array(data), contentType });
  }
  async get(key: string): Promise<Uint8Array | null> {
    return this.objects.get(key)?.data ?? null;
  }
  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

const ALLOWED = /[^\p{Script=Hangul}A-Za-z0-9._-]+/gu;

/** 파일명에서 허용 문자(한글·영문·숫자·`-_.`)만 남긴다. 다 지워지면 `file`, 맨 앞 점은 지운다(숨김 파일·`..` 방지). */
export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(ALLOWED, '_').replace(/^[.]+/, '').replace(/_+/g, '_');
  return cleaned.replace(/^_+|_+$/g, '').slice(0, 120) || 'file';
}

/** 객체 키 `users/{userId}/tasks/{taskId}/{정리한 파일명}`(명세 §7). */
export function artifactKey(userId: string, taskId: string, fileName: string): string {
  return `users/${userId}/tasks/${taskId}/${sanitizeFileName(fileName)}`;
}

/** 단계 원문(스크린샷·접근성 트리) 키. 결과 파일과 겹치지 않게 `steps/` 아래에 둔다. */
export function stepOutputKey(userId: string, taskId: string, seq: number, kind: string): string {
  return `users/${userId}/tasks/${taskId}/steps/${seq}.${kind}`;
}
