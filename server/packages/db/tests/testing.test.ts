import { describe, expect, it } from 'vitest';
import { createTestDb } from '../src/testing.js';

describe('시험 DB 지우기', () => {
  it('연결이 늦게 닫혀도 FORCE 가 끊지 않는다', async () => {
    const t = await createTestDb({ migrate: false });
    const errors: Error[] = [];
    t.pool.on('error', (e) => errors.push(e));
    // 바쁜 CI 처럼 소켓이 풀을 닫은 뒤에도 잠시 열려 있게 한다.
    t.pool.on('connect', (c) => {
      const { connection } = c as unknown as { connection: { end(): void } };
      const end = connection.end.bind(connection);
      connection.end = () => void setTimeout(end, 300);
    });
    await t.pool.query('select 1');
    await t.drop();
    expect(errors).toEqual([]);
  });
});

describe('시험 DB 의 커밋', () => {
  it('디스크에 닿기를 기다리지 않는다', async () => {
    // 동기 커밋이면 같은 디스크를 쓰는 다른 실행의 체크포인트 동안 쓰기마다 밀려 시험이 시간 한도를 넘는다.
    const t = await createTestDb({ migrate: false });
    try {
      expect((await t.pool.query('show synchronous_commit')).rows).toEqual([{ synchronous_commit: 'off' }]);
    } finally {
      await t.drop();
    }
  });
});
