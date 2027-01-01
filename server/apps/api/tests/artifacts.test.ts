import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { artifacts, tasks } from '@pickle/db';
import { recordArtifact, STUB_FLAG_MARK } from '@pickle/events';
import { artifactKey } from '@pickle/storage';
import { renderPage } from '../src/render.js';
import { bearer, createHarness, newSession, type Harness } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h.close();
});

/** 보관함에 파일 하나를 넣는다(MinIO 객체 + 행). `at` 으로 생성 시각을 고정한다. */
async function addArtifact(userId: string, name: string, md: string, at: Date) {
  const [t] = await h.t.db.insert(tasks).values({ userId, title: '조사' }).returning({ id: tasks.id });
  const objectKey = artifactKey(userId, t!.id, name);
  const data = new TextEncoder().encode(md);
  await h.store.put(objectKey, data, 'text/markdown');
  const [row] = await h.t.db.insert(artifacts).values({ userId, taskId: t!.id, name, mime: 'text/markdown', size: data.byteLength, objectKey, createdAt: at }).returning();
  return row!;
}

describe('GET /v1/artifacts', () => {
  it('최신 순으로 주고 커서로 다음 쪽을 이어 받는다', async () => {
    const s = await newSession(h);
    const base = Date.parse('2026-12-01T00:00:00Z');
    for (let i = 0; i < 5; i++) await addArtifact(s.user.id, `문서${i}.md`, `# ${i}`, new Date(base + i * 1000));
    const p1 = (await h.app.inject({ method: 'GET', url: '/v1/artifacts?limit=2', headers: bearer(s) })).json() as { items: Array<{ name: string }>; next: string | null };
    expect(p1.items.map((i) => i.name)).toEqual(['문서4.md', '문서3.md']);
    expect(p1.next).toBeTruthy();
    const p2 = (await h.app.inject({ method: 'GET', url: `/v1/artifacts?limit=2&cursor=${p1.next}`, headers: bearer(s) })).json() as typeof p1;
    expect(p2.items.map((i) => i.name)).toEqual(['문서2.md', '문서1.md']);
    const p3 = (await h.app.inject({ method: 'GET', url: `/v1/artifacts?limit=2&cursor=${p2.next}`, headers: bearer(s) })).json() as typeof p1;
    expect(p3.items.map((i) => i.name)).toEqual(['문서0.md']);
    expect(p3.next).toBeNull();
  });

  it('같은 시각이어도 건너뛰거나 겹치지 않는다', async () => {
    const s = await newSession(h);
    const at = new Date('2026-12-02T00:00:00Z');
    for (let i = 0; i < 4; i++) await addArtifact(s.user.id, `같은시각${i}.md`, 'x', at);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const r = (await h.app.inject({ method: 'GET', url: `/v1/artifacts?limit=1${cursor ? `&cursor=${cursor}` : ''}`, headers: bearer(s) })).json() as { items: Array<{ id: string }>; next: string | null };
      seen.push(...r.items.map((i) => i.id));
      cursor = r.next;
    } while (cursor);
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
  });

  it('남의 것은 섞이지 않고, 잘못된 커서·limit 은 400, 인증 없으면 401', async () => {
    const a = await newSession(h);
    const b = await newSession(h);
    await addArtifact(a.user.id, 'a.md', 'x', new Date());
    const rb = (await h.app.inject({ method: 'GET', url: '/v1/artifacts', headers: bearer(b) })).json() as { items: unknown[] };
    expect(rb.items).toEqual([]);
    expect((await h.app.inject({ method: 'GET', url: '/v1/artifacts?cursor=zzz', headers: bearer(a) })).statusCode).toBe(400);
    expect((await h.app.inject({ method: 'GET', url: '/v1/artifacts?limit=0', headers: bearer(a) })).statusCode).toBe(400);
    expect((await h.app.inject({ method: 'GET', url: '/v1/artifacts' })).statusCode).toBe(401);
  });
});

describe('소유자 아닌 접근', () => {
  it('메타·render·download 모두 404, 없는 id·꼴 틀린 id 도 404', async () => {
    const a = await newSession(h);
    const b = await newSession(h);
    const row = await addArtifact(a.user.id, 'secret.md', '# 비밀', new Date());
    for (const path of ['', '/render', '/download']) {
      expect((await h.app.inject({ method: 'GET', url: `/v1/artifacts/${row.id}${path}`, headers: bearer(a) })).statusCode).toBe(200);
      expect((await h.app.inject({ method: 'GET', url: `/v1/artifacts/${row.id}${path}`, headers: bearer(b) })).statusCode).toBe(404);
      expect((await h.app.inject({ method: 'GET', url: `/v1/artifacts/${randomUUID()}${path}`, headers: bearer(a) })).statusCode).toBe(404);
      expect((await h.app.inject({ method: 'GET', url: `/v1/artifacts/nope${path}`, headers: bearer(a) })).statusCode).toBe(404);
    }
  });
});

describe('render·download', () => {
  it('/render 는 정화한 HTML 에 CSP 를 붙인다', async () => {
    const s = await newSession(h);
    const row = await addArtifact(s.user.id, 'r.md', '# 제목\n\n<script>alert(1)</script>\n\n![x](https://evil.test/a.png)', new Date());
    const r = await h.app.inject({ method: 'GET', url: `/v1/artifacts/${row.id}/render`, headers: bearer(s) });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('text/html');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.body).toContain('<h1>제목</h1>');
    expect(r.body).not.toMatch(/<script|<img/i);
  });

  it('/download 는 원본 md 를 첨부로 준다', async () => {
    const s = await newSession(h);
    const md = '# 원본\n\n<script>그대로</script>\n';
    const row = await addArtifact(s.user.id, '데이트_코스.md', md, new Date());
    const r = await h.app.inject({ method: 'GET', url: `/v1/artifacts/${row.id}/download`, headers: bearer(s) });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-disposition']).toMatch(/^attachment; filename=".*\.md"; filename\*=UTF-8''%EB%8D%B0/);
    expect(r.headers['content-type']).toContain('text/markdown');
    expect(r.body).toBe(md);
  });

  it('행은 있는데 객체가 없으면 404', async () => {
    const s = await newSession(h);
    const row = await addArtifact(s.user.id, 'gone.md', 'x', new Date());
    h.store.objects.delete(row.objectKey);
    expect((await h.app.inject({ method: 'GET', url: `/v1/artifacts/${row.id}/render`, headers: bearer(s) })).statusCode).toBe(404);
  });
});

describe('웹 페이지와 파일 검사', () => {
  it('웹 페이지는 모양을 살리고 실행되는 것과 바깥 요청은 남기지 않는다', () => {
    const html = renderPage('<html><head><title>제목</title><style>h1{color:red}</style><script>alert(1)</script></head><body><h1 onclick="x()">안녕</h1><img src="https://a.test/p.png"><iframe src="https://a.test"></iframe><form action="https://a.test"><input></form></body></html>');
    expect(html).toContain('<style>h1{color:red}</style>');
    expect(html).toContain('<h1>안녕</h1>');
    expect(html).toContain("default-src 'none'");
    for (const gone of ['script', 'alert', 'onclick', 'https://a.test', '<iframe', '<form', '제목']) expect(html, gone).not.toContain(gone);
  });

  it('검사기가 없으면 표시가 없고, 켜면 결과를 남기며 위험한 파일은 내주지 않는다', async () => {
    const s = await newSession(h);
    const record = async (name: string, text: string) => {
      const data = new TextEncoder().encode(text);
      const objectKey = artifactKey(s.user.id, 'scan', name);
      await h.store.put(objectKey, data, 'text/markdown');
      return recordArtifact(h.t.db, h.redis, { userId: s.user.id, taskId: null, name, mime: 'text/markdown', size: data.byteLength, objectKey, data });
    };
    expect((await record('a.md', STUB_FLAG_MARK)).scan).toBeUndefined();
    vi.stubEnv('FILE_SCANNER_PROVIDER', 'stub');
    try {
      expect((await record('b.md', '괜찮은 글')).scan).toBe('clean');
      const bad = await record('c.md', STUB_FLAG_MARK);
      expect(bad.scan).toBe('flagged');
      for (const tail of ['download', 'render']) {
        const r = await h.app.inject({ method: 'GET', url: `/v1/artifacts/${bad.id}/${tail}`, headers: bearer(s) });
        expect(r.statusCode, tail).toBe(403);
      }
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
