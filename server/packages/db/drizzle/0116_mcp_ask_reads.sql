-- 「읽기는 묻지 않기」를 스위치 값으로 둔다(명세 19 §4, #1476). 허락해 둔 도구가 없는 서버는 거절과 아직 답하지 않음을 가를 수 없어 지금처럼 묻는다.
ALTER TABLE "mcp_user_servers" ADD COLUMN "ask_reads" boolean DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE "mcp_user_servers" SET "ask_reads" = true WHERE "allowed" = '{}'::jsonb;
