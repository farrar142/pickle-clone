import { Client } from 'minio';
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { artifactKey, MemoryStore, MinioStore, minioConfigFromEnv, sanitizeFileName, stepOutputKey } from '../src/index.js';

describe('파일명 정리', () => {
  it('허용 문자(한글·영문·숫자·-_.)만 남긴다', () => {
    expect(sanitizeFileName('데이트 코스 (최종).md')).toBe('데이트_코스_최종_.md');
    expect(sanitizeFileName('a b/c.md')).toBe('c.md');
    expect(sanitizeFileName('plan-1_v2.md')).toBe('plan-1_v2.md');
  });
  it('일본어 이름을 남긴다', () => {
    for (const name of ['引っ越しの準備リスト.docx', 'コーヒー･ﾒﾓ.md', '時々_山﨑_𠮷野.pdf']) expect(sanitizeFileName(name)).toBe(name);
    expect(sanitizeFileName('데이트.md'.normalize('NFD'))).toBe('데이트.md');
  });
  it('경로 탈출·숨김·빈 이름을 막는다', () => {
    expect(sanitizeFileName('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFileName('..\\..\\x.md')).toBe('x.md');
    expect(sanitizeFileName('.hidden.md')).toBe('hidden.md');
    expect(sanitizeFileName('???')).toBe('file');
    expect(sanitizeFileName('')).toBe('file');
  });
  it('키 꼴', () => {
    expect(artifactKey('u1', 't1', '결과 .md')).toBe('users/u1/tasks/t1/결과_.md');
    expect(stepOutputKey('u1', 't1', 3, 'a11y')).toBe('users/u1/tasks/t1/steps/3.a11y');
  });
});

describe('MemoryStore', () => {
  it('넣고 꺼내고, 없으면 null', async () => {
    const s = new MemoryStore();
    await s.put('k', new TextEncoder().encode('hi'), 'text/markdown');
    expect(new TextDecoder().decode((await s.get('k'))!)).toBe('hi');
    expect(await s.get('nope')).toBeNull();
  });
  it('접두사 아래를 모두 지우고 남의 것은 둔다', async () => {
    const s = new MemoryStore();
    for (const k of ['users/a/uploads/1', 'users/a/tasks/t/x.md', 'users/ab/uploads/1']) await s.put(k, new Uint8Array(1), 'text/plain');
    await s.deletePrefix('users/a/');
    expect([...s.objects.keys()]).toEqual(['users/ab/uploads/1']);
  });
});

describe('설정', () => {
  it('MINIO_ENDPOINT 가 없으면 null', () => {
    expect(minioConfigFromEnv({})).toBeNull();
  });
  it('버킷 기본값은 pickle', () => {
    expect(minioConfigFromEnv({ MINIO_ENDPOINT: 'minio:9000', MINIO_ROOT_USER: 'u', MINIO_ROOT_PASSWORD: 'p' })?.bucket).toBe('pickle');
  });
});

// 실제 MinIO(로컬 compose·CI 서비스)에 대한 통합 시험. 엔드포인트가 없으면 건너뛴다.
describe.skipIf(!process.env.TEST_MINIO_ENDPOINT)('MinioStore (실제 MinIO)', () => {
  const store = () =>
    new MinioStore({
      endpoint: process.env.TEST_MINIO_ENDPOINT!,
      accessKey: process.env.MINIO_ROOT_USER ?? 'pickle',
      secretKey: process.env.MINIO_ROOT_PASSWORD ?? 'pickle-local-only',
      bucket: `pickle-test-${randomUUID().slice(0, 8)}`,
    });
  it('버킷을 만들고 넣고 꺼낸다, 없는 키는 null', async () => {
    const s = store();
    const body = new TextEncoder().encode('# 제목\n본문');
    await s.put('users/u/tasks/t/a.md', body, 'text/markdown; charset=utf-8');
    expect(new TextDecoder().decode((await s.get('users/u/tasks/t/a.md'))!)).toBe('# 제목\n본문');
    expect(await s.get('users/u/tasks/t/none.md')).toBeNull();
    await s.deletePrefix('users/u/');
    expect(await s.get('users/u/tasks/t/a.md')).toBeNull();
  });
  it('장부 저장소는 버킷을 만들지 않고, 버킷과 Object Lock 을 확인한다', async () => {
    const cfg = { endpoint: process.env.TEST_MINIO_ENDPOINT!, accessKey: process.env.MINIO_ROOT_USER ?? 'pickle', secretKey: process.env.MINIO_ROOT_PASSWORD ?? 'pickle-local-only' };
    const [host, port] = cfg.endpoint.split(':');
    const raw = new Client({ endPoint: host!, port: Number(port), useSSL: false, accessKey: cfg.accessKey, secretKey: cfg.secretKey });
    const name = () => `pickle-ledger-${randomUUID().slice(0, 8)}`;
    const ledger = (bucket: string) => new MinioStore({ ...cfg, bucket }, { createBucket: false });

    const missing = name();
    await expect(ledger(missing).assertObjectLock()).rejects.toThrow('버킷이 없다');
    await expect(ledger(missing).list('')).rejects.toThrow();
    expect(await raw.bucketExists(missing)).toBe(false);

    const open = name();
    await raw.makeBucket(open);
    await expect(ledger(open).assertObjectLock()).rejects.toThrow('Object Lock');

    const locked = name();
    await raw.makeBucket(locked, '', { ObjectLocking: true });
    await expect(ledger(locked).assertObjectLock()).rejects.toThrow('Object Lock');
    await raw.setObjectLockConfig(locked, { mode: 'COMPLIANCE', unit: 'Days', validity: 1 } as never);
    await ledger(locked).assertObjectLock();
    await ledger(locked).put('deletions/a.json', new Uint8Array(1), 'application/json');
    expect(await ledger(locked).list('deletions/')).toEqual(['deletions/a.json']);
  });
});
