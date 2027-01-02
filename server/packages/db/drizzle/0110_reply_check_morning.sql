-- 답장 확인의 시각을 09:00 으로 옮기고 따로 세는 갈래로 표시한다(명세 22 §6·§9). 09:00 이 이미 지난 것은 다음 날 09:00.
UPDATE "schedules" SET
  "rule" = jsonb_set("rule", '{time}', '"09:00"'),
  "next_at" = CASE WHEN "next_at" - interval '9 hours' > now() THEN "next_at" - interval '9 hours' ELSE "next_at" + interval '15 hours' END
WHERE "kind" = 'check_reply' AND "rule"->>'time' = '18:00';--> statement-breakpoint
UPDATE "schedules" SET "target" = COALESCE("target", '{}'::jsonb) || '{"origin":"reply_check"}'::jsonb WHERE "kind" = 'check_reply';
