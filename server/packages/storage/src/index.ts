import { PassThrough, pipeline, Readable } from 'node:stream';
import { FILE_NAME_CHARS } from '@pickle/protocol';
import { Client } from 'minio';

/** 보관함 객체 저장소(MinIO). 시험에서는 메모리 구현을 끼운다. */
export interface ObjectStore {
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
  /** 없으면 `null`. */
  get(key: string): Promise<Uint8Array | null>;
  /** 없는 것을 지워도 성공이다. */
  delete(key: string): Promise<void>;
  /** `size` 바이트를 흘려 넣는다(큰 파일을 메모리에 모으지 않는다). `body` 가 끊기면 거절하고 조각을 남기지 않는다. */
  putStream(key: string, body: Readable, size: number, contentType: string): Promise<void>;
  /** 없으면 `null`. */
  getStream(key: string): Promise<Readable | null>;
  /** 끝나지 않은 올리기의 조각을 지운다. */
  abort(key: string): Promise<void>;
  /** 접두사로 시작하는 객체 키. */
  list(prefix: string): Promise<string[]>;
  /** 접두사 아래 객체와 끝나지 않은 올리기를 모두 지운다. */
  deletePrefix(prefix: string): Promise<void>;
}

/** 나눠 올릴 때의 조각 크기. minio 는 이만큼까지 메모리에 든다. */
const PART_SIZE = 8 * 1024 * 1024;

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
  /** `createBucket: false` 는 버킷을 만들지 않는다: 잠금을 걸어 미리 만든 버킷(삭제 장부)만 쓴다. */
  constructor(private readonly cfg: MinioConfig, private readonly options: { createBucket?: boolean } = {}) {
    const e = parseEndpoint(cfg.endpoint);
    this.client = new Client({ endPoint: e.endPoint, ...(e.port ? { port: e.port } : {}), useSSL: e.useSSL, partSize: PART_SIZE, accessKey: cfg.accessKey, secretKey: cfg.secretKey });
  }

  /** 버킷이 없으면 만든다(처음 한 번). 동시에 만들어도 이미 있다는 오류는 넘긴다. */
  private ensureBucket(): Promise<void> {
    if (this.options.createBucket === false) return Promise.resolve();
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

  /** 버킷이 있고 Object Lock 기본 보존이 COMPLIANCE 가 아니면 던진다. */
  async assertObjectLock(): Promise<void> {
    if (!(await this.client.bucketExists(this.cfg.bucket))) throw new Error('삭제 장부 버킷이 없다');
    let lock: { objectLockEnabled?: string; mode?: string } | undefined;
    try {
      // 타입은 콜백 꼴만 적혀 있다.
      lock = (await (this.client.getObjectLockConfig(this.cfg.bucket) as unknown)) as typeof lock;
    } catch (e) {
      if ((e as { code?: string }).code !== 'ObjectLockConfigurationNotFoundError') throw e;
    }
    if (lock?.objectLockEnabled !== 'Enabled' || lock.mode !== 'COMPLIANCE') throw new Error('삭제 장부 버킷에 Object Lock 기본 보존(COMPLIANCE)이 없다');
  }

  async put(key: string, data: Uint8Array, contentType: string): Promise<void> {
    await this.ensureBucket();
    await this.client.putObject(this.cfg.bucket, key, Buffer.from(data), data.byteLength, { 'Content-Type': contentType });
  }

  async getStream(key: string): Promise<Readable | null> {
    await this.ensureBucket();
    try {
      return (await this.client.getObject(this.cfg.bucket, key)) as Readable;
    } catch (e) {
      if ((e as { code?: string }).code === 'NoSuchKey') return null;
      throw e;
    }
  }

  async putStream(key: string, body: Readable, size: number, contentType: string): Promise<void> {
    await this.ensureBucket();
    // `pipe` 는 원본의 오류를 넘기지 않아, 끊긴 올리기가 끝나지 않는다. 오류를 같이 기다린다.
    const source = new PassThrough();
    const failed = new Promise<never>((_, reject) => pipeline(body, source, (e) => e && reject(e)));
    try {
      await Promise.race([this.client.putObject(this.cfg.bucket, key, source, size, { 'Content-Type': contentType }), failed]);
    } catch (e) {
      source.destroy();
      await this.abort(key).catch(() => undefined);
      throw e;
    }
  }

  async abort(key: string): Promise<void> {
    await this.ensureBucket();
    await this.client.removeIncompleteUpload(this.cfg.bucket, key);
  }

  async get(key: string): Promise<Uint8Array | null> {
    const stream = await this.getStream(key);
    if (!stream) return null;
    const chunks: Buffer[] = [];
    for await (const c of stream) chunks.push(c as Buffer);
    return new Uint8Array(Buffer.concat(chunks));
  }

  async delete(key: string): Promise<void> {
    await this.ensureBucket();
    await this.client.removeObject(this.cfg.bucket, key);
  }

  async list(prefix: string): Promise<string[]> {
    await this.ensureBucket();
    const keys: string[] = [];
    for await (const o of this.client.listObjectsV2(this.cfg.bucket, prefix, true)) keys.push((o as { name: string }).name);
    return keys;
  }

  async deletePrefix(prefix: string): Promise<void> {
    const keys = await this.list(prefix);
    for (let i = 0; i < keys.length; i += 1000) {
      const failed = (await this.client.removeObjects(this.cfg.bucket, keys.slice(i, i + 1000))).filter(Boolean);
      if (failed.length > 0) throw new Error(`객체 ${failed.length}개를 지우지 못했다`);
    }
    const pending: string[] = [];
    for await (const u of this.client.listIncompleteUploads(this.cfg.bucket, prefix, true)) pending.push((u as { key: string }).key);
    for (const key of pending) await this.client.removeIncompleteUpload(this.cfg.bucket, key);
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
  async putStream(key: string, body: Readable, size: number, contentType: string): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of body) chunks.push(c as Buffer);
    const data = Buffer.concat(chunks);
    if (data.byteLength !== size) throw new Error('크기가 다르다');
    await this.put(key, data, contentType);
  }
  async getStream(key: string): Promise<Readable | null> {
    const data = await this.get(key);
    return data ? Readable.from([Buffer.from(data)]) : null;
  }
  async abort(): Promise<void> {}
  async list(prefix: string): Promise<string[]> {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix));
  }
  async deletePrefix(prefix: string): Promise<void> {
    for (const key of this.objects.keys()) if (key.startsWith(prefix)) this.objects.delete(key);
  }
}

const DISALLOWED = new RegExp(`[^${FILE_NAME_CHARS}]+`, 'gu');

/** 파일명에서 허용 문자([FILE_NAME_CHARS])만 남긴다. 다 지워지면 `file`, 맨 앞 점은 지운다(숨김 파일·`..` 방지). */
export function sanitizeFileName(name: string): string {
  // 맥에서 온 이름은 자모가 풀린 꼴(NFD)이라 먼저 모은다.
  const base = name.normalize('NFC').split(/[\\/]/).pop() ?? '';
  const cleaned = base.replace(DISALLOWED, '_').replace(/^[.]+/, '').replace(/_+/g, '_');
  return [...cleaned.replace(/^_+|_+$/g, '')].slice(0, 120).join('') || 'file';
}

/** 객체 키 `users/{userId}/tasks/{taskId}/{정리한 파일명}`(명세 §7). */
export function artifactKey(userId: string, taskId: string, fileName: string): string {
  return `users/${userId}/tasks/${taskId}/${sanitizeFileName(fileName)}`;
}

/** 단계 원문(스크린샷·접근성 트리) 키. 결과 파일과 겹치지 않게 `steps/` 아래에 둔다. */
export function stepOutputKey(userId: string, taskId: string, seq: number, kind: string): string {
  return `users/${userId}/tasks/${taskId}/steps/${seq}.${kind}`;
}
export * from './sniff.js';
