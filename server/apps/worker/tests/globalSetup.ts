/** 템플릿 DB 를 만든다. `TEST_TASK_ENGINE=graph` 면 시험이 만드는 작업(`tasks.engine`)이 graph 엔진의 것이 된다. */
import pg from 'pg';
import { adminUrl, setup as createTemplate, templateName, teardown, withDatabase } from '@pickle/db/testing';

export async function setup(): Promise<void> {
  await createTemplate();
  if (process.env.TEST_TASK_ENGINE !== 'graph') return;
  const client = new pg.Client({ connectionString: withDatabase(adminUrl(), templateName()) });
  await client.connect();
  await client.query("ALTER TABLE tasks ALTER COLUMN engine SET DEFAULT 'graph'");
  await client.end();
}

export { teardown };
