-- 생년월일이 있고 사용 국가가 빈 계정은 저장한 시간대로 채운다(apps/api 의 countryOf 와 같은 규칙).
UPDATE "users" SET "country" = CASE "timezone" WHEN 'Asia/Seoul' THEN 'KR' WHEN 'Asia/Tokyo' THEN 'JP' END
WHERE "birth_date" IS NOT NULL AND "country" IS NULL AND "timezone" IN ('Asia/Seoul', 'Asia/Tokyo');
