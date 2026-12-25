-- 「결제 관련 메일 메일」처럼 낱말이 겹쳐 지어진 자동화 제목을 바로잡는다.
UPDATE "automations" SET "title" = regexp_replace("title", '(메일|일정) \1', '\1') WHERE "trigger"->>'type' IN ('mail', 'calendar');
