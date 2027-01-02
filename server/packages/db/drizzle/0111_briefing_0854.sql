-- 아침 브리핑의 기본 시각을 08:54 로 한다(명세 22 §8, #1469). 시각을 바꾼 적 없다고 말할 근거가 있는 줄만 옮긴다.
--  · 시각이 전의 기본값(07:30·08:00)이고 만든 뒤 한 번도 고치지 않았다(version=0). 고친 줄은 무엇을 고쳤는지 남지 않아 둔다.
--  · 대화에서 켠 것은 뺀다(켜짐 알림의 5분 안 앞에 사용자의 말이 있다): 시각을 말로 정했을 수 있다.
--  · 제안 카드를 받은 사람의 07:30 은 뺀다: 카드의 기본값은 08:00 이었다.
-- 다음 때(`next_at`)는 시각의 차이만큼 뒤로 민다.
UPDATE "schedules" AS s SET
  "rule" = jsonb_set(s."rule", '{time}', '"08:54"'),
  "next_at" = s."next_at" + (time '08:54' - (s."rule"->>'time')::time)
WHERE s."kind" = 'briefing' AND s."deleted_at" IS NULL AND s."version" = 0 AND s."rule"->>'time' IN ('07:30', '08:00')
  AND NOT (s."made_by" = 'user' AND EXISTS (
    SELECT 1 FROM "messages" a JOIN "messages" u ON u."user_id" = a."user_id" AND u."role" = 'user' AND u."created_at" BETWEEN a."created_at" - interval '5 minutes' AND a."created_at"
    WHERE a."user_id" = s."user_id" AND a."client_id" = 'schedule:' || s."id"
  ))
  AND NOT (s."rule"->>'time' = '07:30' AND EXISTS (
    SELECT 1 FROM "pending_actions" p WHERE p."user_id" = s."user_id" AND p."kind" = 'automation_offer' AND p."state" = 'done'
  ));
