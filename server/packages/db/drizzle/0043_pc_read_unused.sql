-- messages·permission_rules·schedules 의 pc_read 를 schema.ts 에서 뺀다. 앞 이미지의 조회·삽입에 아직 이 열이 들어가 열은 남긴다.
-- 열은 이 판이 production 에 나간 뒤에 `drizzle-kit generate --custom` 으로 지운다(#882).
SELECT 1;
