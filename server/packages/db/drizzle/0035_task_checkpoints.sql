-- 작업 엔진 graph 의 체크포인트 표(docs/spec/12-task-engine.md §7). `@langchain/langgraph-checkpoint-postgres` 1.2.0 의 마이그레이션을 옮긴 것이고,
-- 실행 중에 `setup()` 을 부르지 않는다. 라이브러리를 올려 표가 달라지면 새 마이그레이션을 더한다.
CREATE TABLE "checkpoint_migrations" ("v" integer PRIMARY KEY);
--> statement-breakpoint
CREATE TABLE "checkpoints" (
  "thread_id" text NOT NULL,
  "checkpoint_ns" text NOT NULL DEFAULT '',
  "checkpoint_id" text NOT NULL,
  "parent_checkpoint_id" text,
  "type" text,
  "checkpoint" jsonb NOT NULL,
  "metadata" jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY ("thread_id", "checkpoint_ns", "checkpoint_id")
);
--> statement-breakpoint
CREATE TABLE "checkpoint_blobs" (
  "thread_id" text NOT NULL,
  "checkpoint_ns" text NOT NULL DEFAULT '',
  "channel" text NOT NULL,
  "version" text NOT NULL,
  "type" text NOT NULL,
  "blob" bytea,
  PRIMARY KEY ("thread_id", "checkpoint_ns", "channel", "version")
);
--> statement-breakpoint
CREATE TABLE "checkpoint_writes" (
  "thread_id" text NOT NULL,
  "checkpoint_ns" text NOT NULL DEFAULT '',
  "checkpoint_id" text NOT NULL,
  "task_id" text NOT NULL,
  "idx" integer NOT NULL,
  "channel" text NOT NULL,
  "type" text,
  "blob" bytea NOT NULL,
  "task_path" text NOT NULL DEFAULT '',
  PRIMARY KEY ("thread_id", "checkpoint_ns", "checkpoint_id", "task_id", "idx")
);
--> statement-breakpoint
INSERT INTO "checkpoint_migrations" ("v") VALUES (0), (1), (2), (3), (4), (5);
--> statement-breakpoint
-- 작업이 끝나거나 지워지면 체크포인트도 지운다(`thread_id` 는 작업 id).
CREATE FUNCTION drop_task_checkpoints() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM checkpoint_writes WHERE thread_id = OLD.id::text;
  DELETE FROM checkpoint_blobs WHERE thread_id = OLD.id::text;
  DELETE FROM checkpoints WHERE thread_id = OLD.id::text;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER tasks_done_drop_checkpoints AFTER UPDATE OF status ON tasks
  FOR EACH ROW WHEN (NEW.status IN ('succeeded', 'failed')) EXECUTE FUNCTION drop_task_checkpoints();
--> statement-breakpoint
CREATE TRIGGER tasks_delete_drop_checkpoints AFTER DELETE ON tasks
  FOR EACH ROW EXECUTE FUNCTION drop_task_checkpoints();
