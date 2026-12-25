/** 템플릿 DB 를 만든다. 시험이 만드는 작업(`tasks.engine`)은 loop 엔진의 것이고, `TEST_TASK_ENGINE=graph` 면 graph 의 것이다. */
import pg from 'pg';
import { adminUrl, setup as createTemplate, templateName, teardown, withDatabase } from '@pickle/db/testing';

export async function setup(): Promise<void> {
  await createTemplate();
  const engine = process.env.TEST_TASK_ENGINE === 'graph' ? 'graph' : 'loop';
  const client = new pg.Client({ connectionString: withDatabase(adminUrl(), templateName()) });
  await client.connect();
  await client.query(`ALTER TABLE tasks ALTER COLUMN engine SET DEFAULT '${engine}'`);
  await client.end();
}

export { teardown };
